import test from 'node:test';
import assert from 'node:assert/strict';
import { routeTechnicalRequest, technicalSettings } from '../modules/tasks/technicalRouting.js';
import { createTechnicalOperations } from '../modules/tasks/technicalOperations.js';

test('simple checks follow hotel preferences and explicit Housekeeping availability', () => {
  for (const [text, category, department] of [['remote not working', 'remote_batteries', 'Housekeeping'], ['lamp not working', 'lamp_check', 'Housekeeping'], ['TV not working', 'tv_help', 'Front Office'], ['Wi-Fi not working', 'wifi_help', 'Front Office']]) {
    assert.equal(routeTechnicalRequest(text).category, category);
    assert.equal(routeTechnicalRequest(text).department, department);
    assert.equal(routeTechnicalRequest(text, { [category]: 'Front Office' }).department, 'Front Office');
    assert.equal(routeTechnicalRequest(text, { [category]: 'Housekeeping', housekeepingAvailable: false }).department, 'Front Office');
  }
  assert.equal(technicalSettings({ lamp_check: 'Guest' }).lamp_check, 'Housekeeping');
});

test('repairs and hazards override hotel preferences, including mixed requests', () => {
  for (const text of ['AC not working', 'remote broken and AC not working', 'water leaking', 'lamp socket broken', 'exposed wiring near lamp', 'burning smell from TV', 'smoke from lamp', 'gas leak']) {
    const result = routeTechnicalRequest(text);
    assert.equal(result.department, 'Maintenance', text);
    assert.notEqual(result.priority, 'Normal');
  }
  assert.equal(routeTechnicalRequest('sparks from lamp').urgent, true);
});

function fixture() {
  const task = { id: 't', hotelId: 'h', department: 'Housekeeping', technicalCategory: 'lamp_check', status: 'In Progress', version: 3, conversationId: 'c', detail: 'Guest report', assignee: 'Cleaner', assignedWorkerId: 'worker', trail: [] };
  const handoff = { id: 'handoff', hotelId: 'h', workKind: 'task', workId: 't', conversationId: 'c', cycle: 0, state: 'open' };
  const events = [], messages = [], broadcasts = [];
  const hotel = { technicalTaskRouting: { housekeepingAvailable: false } };
  const db = {
    $transaction: async fn => fn(db), $executeRaw: async () => {},
    hotel: { findUnique: async ({ where }) => where.id === 'h' ? hotel : null, update: async ({ data }) => Object.assign(hotel, data) },
    task: { findFirst: async ({ where }) => where.id === task.id && where.hotelId === task.hotelId ? { ...task } : null,
      update: async ({ data }) => { const { trail, version, ...fields } = data; Object.assign(task, fields); task.version += version.increment; task.trail.push(trail.create); return task; } },
    guestHandoff: { findUnique: async () => handoff },
    guestHandoffEvent: { create: async ({ data }) => events.push(data) },
    taskTrail: { create: async ({ data }) => task.trail.push(data) },
    conversation: { findFirst: async ({ where }) => where.guest.hotelId === 'h' ? { id: 'c' } : null },
    message: { create: async ({ data }) => messages.push(data) },
  };
  const service = createTechnicalOperations(db, (...args) => broadcasts.push(args));
  return { task, handoff, events, messages, broadcasts, service, hotel };
}
const user = { id: 'u', role: 'housekeeping', hotelId: 'h' };
test('transfer keeps the same task and guest follow-up with findings and history', async () => {
  const f = fixture();
  const result = await f.service.transfer(user, 't', { version: 3, note: 'Checked switch; lamp still does not work' });
  assert.equal(result.id, 't'); assert.equal(result.department, 'Maintenance'); assert.equal(result.version, 4);
  assert.equal(result.status, 'New'); assert.equal(result.assignedWorkerId, null); assert.equal(result.assignee, null);
  assert.match(result.detail, /Guest report\nNeeds Maintenance: Checked switch/);
  assert.equal(f.handoff.workId, 't'); assert.equal(f.handoff.state, 'open');
  assert.equal(f.events[0].handoffId, 'handoff'); assert.match(f.messages[0].body, /Transferred to Maintenance/);
  assert(f.broadcasts.some(([, name]) => name === 'maintenance:updated'));
  await assert.rejects(f.service.transfer(user, 't', { version: 3, note: 'Retry' }), /Access denied/);
});
test('transfer rejects cross-hotel, wrong-role, stale, completed, unrelated and blank requests', async () => {
  const cases = [
    { actor: { ...user, hotelId: 'other' } }, { actor: { ...user, role: 'maintenance' } },
    { input: { version: 2, note: 'Checked' } }, { input: { version: 3, note: ' ' } },
    { change: { status: 'Completed' } }, { change: { technicalCategory: null } }, { change: { department: 'Front Office' } },
  ];
  for (const c of cases) {
    const f = fixture(); Object.assign(f.task, c.change);
    await assert.rejects(f.service.transfer(c.actor || user, 't', c.input || { version: 3, note: 'Checked' }));
    assert.equal(f.task.version, 3); assert.equal(f.events.length, 0);
  }
});
test('managers configure routing; the desk can only change availability without losing preferences', async () => {
  const f = fixture(), manager = { ...user, role: 'manager' }, desk = { ...user, role: 'front-office' };
  await f.service.settings(manager, { lamp_check: 'Front Office' });
  assert.equal(f.hotel.technicalTaskRouting.housekeepingAvailable, false);
  await f.service.settings(desk, { housekeepingAvailable: true }, true);
  assert.equal(f.hotel.technicalTaskRouting.lamp_check, 'Front Office');
  await assert.rejects(f.service.settings(desk, { lamp_check: 'Housekeeping' }), /Access denied/);
  await assert.rejects(f.service.settings(desk, { lamp_check: 'Housekeeping' }, true), /Invalid/);
  await assert.rejects(f.service.settings(manager, { lamp_check: 'Invalid' }), /Invalid/);
});
