import test from 'node:test';
import assert from 'node:assert/strict';
import { routeTechnicalRequest, technicalSettings, departmentAvailable, deliveryDepartment } from '../modules/tasks/technicalRouting.js';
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

test('hotel local hours route deliveries and simple checks at shift boundaries', () => {
  const settings = { remote_batteries: 'Maintenance', departmentHours: {
    Maintenance: { enabled: true, start: '08:00', end: '17:00', days: [5] },
    Housekeeping: { enabled: true, start: '08:00', end: '18:00', days: [5] },
  } };
  for (const [utc, expected] of [['15:59', 'Maintenance'], ['16:00', 'Housekeeping'], ['17:00', 'Front Office']]) {
    const now = new Date(`2026-12-11T${utc}:00Z`);
    assert.equal(routeTechnicalRequest('remote battery dead', settings, 'Europe/Amsterdam', now).department, expected);
    assert.equal(routeTechnicalRequest('AC not working', settings, 'Europe/Amsterdam', now).department, 'Maintenance');
    assert.equal(routeTechnicalRequest('sparks from remote', settings, 'Europe/Amsterdam', now).urgent, true);
  }
  assert.equal(deliveryDepartment(settings, 'Europe/Amsterdam', new Date('2026-12-11T17:00:00Z')), 'Front Office');
  assert.equal(deliveryDepartment(settings, 'America/New_York', new Date('2026-12-11T17:00:00Z')), 'Housekeeping');
  assert.equal(deliveryDepartment(settings, 'Europe/Amsterdam', new Date('2026-12-12T10:00:00Z')), 'Front Office');
});

test('overnight shifts, DST and temporary overrides use the hotel calendar', () => {
  const settings = { departmentHours: { Housekeeping: { enabled: true, start: '22:00', end: '06:00', days: [6] } } };
  for (const utc of ['2026-10-24T20:00:00Z', '2026-10-25T00:30:00Z', '2026-10-25T01:30:00Z']) assert.equal(departmentAvailable('Housekeeping', settings, 'Europe/Amsterdam', new Date(utc)), true);
  const now = new Date('2026-10-25T05:00:00Z');
  assert.equal(departmentAvailable('Housekeeping', settings, 'Europe/Amsterdam', now), false);
  settings.availabilityOverrides = { Housekeeping: { available: true, until: '2026-10-25T06:00:00Z' } };
  assert.equal(departmentAvailable('Housekeeping', settings, 'Europe/Amsterdam', now), true);
  assert.equal(departmentAvailable('Housekeeping', settings, 'Europe/Amsterdam', new Date('2026-10-25T06:00:00Z')), false);
});

test('hours and expiring overrides preserve the other department and reject invalid settings', async () => {
  const f = fixture(), manager = { ...user, role: 'manager' }, desk = { ...user, role: 'front-office' };
  const hours = { enabled: true, start: '08:00', end: '17:00', days: [1, 2, 3, 4, 5] };
  await f.service.settings(manager, { departmentHours: { Housekeeping: hours } });
  await f.service.settings(manager, { departmentHours: { Maintenance: { ...hours, end: '18:00' } } });
  assert.deepEqual(f.hotel.technicalTaskRouting.departmentHours.Housekeeping, hours);
  const override = { available: false, until: new Date(Date.now() + 3600000).toISOString() };
  await f.service.settings(desk, { availabilityOverrides: { Maintenance: override } }, true);
  await f.service.settings(desk, { availabilityOverrides: { Housekeeping: override } }, true);
  await f.service.settings(desk, { availabilityOverrides: { Housekeeping: null } }, true);
  assert.deepEqual(f.hotel.technicalTaskRouting.availabilityOverrides.Maintenance, override);
  await assert.rejects(f.service.settings(desk, { departmentHours: { Housekeeping: hours } }, true), /Invalid/);
  for (const change of [{ end: '25:00' }, { days: [] }, { days: [7] }, { enabled: 'yes' }]) await assert.rejects(f.service.settings(manager, { departmentHours: { Housekeeping: { ...hours, ...change } } }), /valid/);
  await assert.rejects(f.service.settings(desk, { availabilityOverrides: { Maintenance: { ...override, until: new Date(Date.now() - 1).toISOString() } } }, true), /expire/);
});
