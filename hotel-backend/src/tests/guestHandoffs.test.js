import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createGuestHandoffService, guestReplyNeedsReview, isGuestDepartmentTask, ensureGuestHandoff, guestWorkStatusChanged } from '../modules/operations/guestHandoffs.js';

test('desk-owned deliveries and checks do not create a handoff, even with explicit guest tracking', async () => {
  const db = { guestHandoff: { findUnique: async () => null, upsert: () => assert.fail('No self-handoff') } };
  for (const technicalCategory of ['guest_delivery', 'remote_batteries', 'tv_help', 'wifi_help', 'lamp_check']) {
    const work = { id: 't', hotelId: 'h', department: 'Front Office', technicalCategory, conversationId: 'c', status: 'New' };
    assert.equal(await ensureGuestHandoff(db, 'task', work, 'ai', { force: true }), null);
    await guestWorkStatusChanged(db, 'task', work, 'Completed', 'desk');
  }
});

test('Front Office completion resolves shared deliveries and checks without claiming guest contact', async () => {
  for (const [department, technicalCategory] of [['Front Office', 'remote_batteries'], ['Housekeeping', 'guest_delivery'], ['Maintenance', 'remote_batteries']]) {
  let saved;
  const db = {
    guestHandoff: { findUnique: async () => ({ id: 'f', hotelId: 'h', workKind: 'task', workId: 't', cycle: 0 }), update: async ({ data }) => (saved = { id: 'f', workKind: 'task', workId: 't', ...data }) },
    guestHandoffEvent: { create: async () => {} }, taskTrail: { create: async () => {} },
  };
  await guestWorkStatusChanged(db, 'task', { id: 't', hotelId: 'h', department, technicalCategory, frontOfficeAssist: true, status: 'New' }, 'Completed', 'desk', { completedByFrontOffice: true });
  assert.equal(saved.state, 'resolved'); assert.equal(saved.resolvedBy, 'desk');
  assert.equal(saved.contactedAt, undefined); assert.equal(saved.foInformedAt, undefined);
  }
});

test('only Front Office and managers can confirm contact or resolve a guest issue', async () => {
  const service = createGuestHandoffService({ db: {} });
  for (const role of ['guest', 'housekeeping', 'maintenance', 'unknown']) {
    const user = { id: 'x', hotelId: 'a', role };
    await assert.rejects(service.act(user, 'id', { action: 'resolve', note: 'Done', version: 0 }), { status: 403 });
    await assert.rejects(service.enable(user, { workKind: 'task', workId: 'id' }), { status: 403 });
  }
  await assert.rejects(service.read({ role: 'manager' }), { status: 403 });
});
test('contact requires an actual channel and an outcome note; flags cannot bypass the sequence', async () => {
  const service = createGuestHandoffService({ db: {} }), user = { hotelId: 'a', role: 'front-office' };
  await assert.rejects(service.act(user, 'id', { action: 'contact', note: 'Called guest', channel: 'simulated' }), /channel/);
  await assert.rejects(service.act(user, 'id', { action: 'not_required', note: ' ' }), /record what happened/);
  assert.equal(isGuestDepartmentTask({ department: 'Maintenance', conversationId: 'c' }), true);
  assert.equal(isGuestDepartmentTask({ department: 'Maintenance' }), false);
  assert.equal(isGuestDepartmentTask({ department: 'Billing', conversationId: 'c' }), false);
  assert.equal(isGuestDepartmentTask({ department: 'Front Office', conversationId: 'c', technicalCategory: 'tv_help' }), true);
  assert.equal(isGuestDepartmentTask({ department: 'Front Office', conversationId: 'c' }), false);
});
test('guest replies during handoff require human review; recurrence never auto-resolves or chooses a repair', async () => {
  const queries = [], db = { guestHandoff: { findFirst: async ({ where }) => { queries.push(where); return where.state === 'resolved' ? { id: 'resolved' } : null; } } };
  assert.equal(await guestReplyNeedsReview(db, 'a', 'c', 'Thank you'), false);
  assert.equal(await guestReplyNeedsReview(db, 'a', 'c', 'The tap is still leaking'), true);
  assert(queries.every(q => q.hotelId === 'a' && q.conversationId === 'c'));
  assert.equal(await guestReplyNeedsReview({ guestHandoff: { findFirst: async () => ({ id: 'pending' }) } }, 'a', 'c', 'Thank you'), true);
});

function completedHandoff(overrides = {}, workStatus = 'Completed', blocked = false) {
  let row = { id: 'handoff', hotelId: 'hotel-a', workKind: 'task', workId: 'task', state: 'handoff', version: 0, cycle: 0, contactStatus: 'pending', ...overrides };
  const history = [], trails = [];
  const db = {
    $transaction: async fn => fn(db), $executeRaw: async () => {},
    guestHandoff: {
      findFirst: async ({ where }) => where.hotelId === row.hotelId ? row : null,
      update: async ({ data }) => { row = { ...row, ...data, version: row.version + data.version.increment }; return row; },
    },
    task: { findFirst: async () => ({ id: 'task', hotelId: 'hotel-a', status: workStatus }) },
    operationalBlocker: { findFirst: async () => blocked ? { id: 'blocker' } : null },
    guestHandoffEvent: { create: async ({ data }) => { history.push(data); } },
    taskTrail: { create: async ({ data }) => { trails.push(data); } },
  };
  return { service: createGuestHandoffService({ db }), history, trails, get row() { return row; } };
}
const desk = { id: 'desk', hotelId: 'hotel-a', role: 'front-office' };

test('one-click acknowledgment records its actor and history without a typed note', async () => {
  const f = completedHandoff();
  const row = await f.service.act(desk, 'handoff', { action: 'inform', version: 0 });
  assert.equal(row.foInformedBy, 'desk'); assert(row.foInformedAt);
  assert.equal(row.state, 'handoff');
  assert.equal(f.history[0].note, 'Front Office acknowledged department completion.');
  await assert.rejects(f.service.act(desk, 'handoff', { action: 'inform', version: 1 }), /already acknowledged/);
});

test('one reason records the contact exception and resolves the follow-up in a single action', async () => {
  const f = completedHandoff({ foInformedAt: new Date(), foInformedBy: 'desk' });
  const reason = 'Pillow delivered; no further guest contact needed.';
  const row = await f.service.act(desk, 'handoff', { action: 'resolve_no_contact', note: reason, version: 0 });
  assert.equal(row.state, 'resolved'); assert.equal(row.contactStatus, 'not_required');
  assert.equal(row.contactChannel, null); assert.equal(row.resolvedBy, 'desk');
  assert.equal(row.resolutionNote, reason); assert.equal(row.contactNote, reason);
  assert.equal(f.history.length, 1); assert.equal(f.trails.length, 1);
  assert.equal(f.history[0].data.channel, null);
  assert.match(f.history[0].action, /resolved; guest contact not required/);
});

test('combined review records acknowledgment and preserves completion, blocker and concurrency checks', async () => {
  const input = { action: 'resolve_no_contact', note: 'Delivery completed', version: 0 };
  const f = completedHandoff();
  const resolved = await f.service.act(desk, 'handoff', input);
  assert.equal(resolved.state, 'resolved'); assert.equal(resolved.foInformedBy, 'desk'); assert(resolved.foInformedAt);
  assert.equal(f.history.length, 2);
  await assert.rejects(completedHandoff({ foInformedAt: new Date() }, 'In Progress').service.act(desk, 'handoff', input), /completion/);
  await assert.rejects(completedHandoff({ foInformedAt: new Date() }, 'Completed', true).service.act(desk, 'handoff', input), /blocker/);
  await assert.rejects(completedHandoff({ version: 1 }).service.act(desk, 'handoff', input), /changed/);
  await assert.rejects(completedHandoff({ state: 'resolved' }).service.act(desk, 'handoff', input), /already resolved/);
  await assert.rejects(completedHandoff().service.act(desk, 'handoff', { ...input, note: ' ' }), /record what happened/);
  await assert.rejects(completedHandoff().service.act({ ...desk, role: 'housekeeping' }, 'handoff', input), { status: 403 });
  await assert.rejects(completedHandoff().service.act({ ...desk, hotelId: 'other' }, 'handoff', input), { status: 404 });
});

test('one-step contacted outcome records a real contact channel and reviewer', async () => {
  const f = completedHandoff();
  await assert.rejects(f.service.act(desk, 'handoff', { action: 'resolve_contacted', note: 'Guest confirmed delivery', version: 0 }), /channel/);
  const row = await f.service.act(desk, 'handoff', { action: 'resolve_contacted', note: 'Guest confirmed delivery', channel: 'in_person', version: 0 });
  assert.equal(row.state, 'resolved'); assert.equal(row.contactStatus, 'contacted'); assert.equal(row.contactChannel, 'in_person');
  assert.equal(row.foInformedBy, 'desk'); assert.equal(f.history.length, 2);
});
