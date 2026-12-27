import test from 'node:test';
import assert from 'node:assert/strict';
import { createReadinessService } from '../modules/rooms/readinessService.js';

function fixture() {
  let state = null;
  const events = [], notices = [], issues = [], tasks = [];
  const db = {
    hotel: { findUnique: async () => ({ timezone: 'Europe/Brussels' }) },
    room: { findMany: async () => [{ number: '101', status: 'Clean', guestStatus: 'Vacant' }] },
    roomReadiness: { findMany: async () => state ? [state] : [], upsert: async ({ create, update }) => { state = state ? { ...state, ...update, version: state.version + 1 } : create; } },
    roomReadinessEvent: { findMany: async () => [...events].reverse(), create: async ({ data }) => events.push({ ...data, id: String(events.length), at: new Date() }) },
    reportTask: { findMany: async () => [] }, task: { findMany: async () => tasks }, issue: { findMany: async () => issues },
    operationalBlocker: { findMany: async () => [] }, dailyReport: { findFirst: async () => null },
    $executeRaw: async () => {}, $transaction: async fn => fn(db),
  };
  const service = createReadinessService({ db, broadcast: (...args) => notices.push(args) });
  const hk = { hotelId: 'hotel-a', id: 'supervisor', role: 'housekeeping' };
  const fo = { ...hk, id: 'reception', role: 'front-office' };
  const read = async () => (await service.read(fo)).rooms[0];
  const update = async (action, user = hk) => service.update(user, '101', { action, token: (await read()).token, note: 'Checked room' });
  return { service, hk, fo, read, update, events, notices, issues, tasks };
}
test('cleaned remains not ready; passing inspection atomically releases and broadcasts', async () => {
  const f = fixture(); await f.update('cleaned');
  assert.equal((await f.read()).ready, false);
  await f.update('inspect'); const row = await f.read();
  assert.equal(row.ready, true); assert.equal(row.cleanliness, 'Inspected');
  assert.equal(row.inspectedBy, 'supervisor'); assert.equal(row.releasedBy, 'supervisor');
  assert.equal(+row.inspectedAt, +row.releasedAt);
  assert.ok(f.events.some(e => e.action === 'auto_release'));
  assert.ok(f.notices.some(e => e[1] === 'readiness:updated'));
  await f.update('revoke', f.fo); assert.equal((await f.read()).ready, false);
  await f.update('release', f.fo); assert.equal((await f.read()).ready, true);
});
test('inspection failure revokes readiness and exposes its reason', async () => {
  const f = fixture(); await f.update('inspect'); await f.update('inspection_failed');
  const row = await f.read(); assert.equal(row.ready, false); assert.equal(row.cleanliness, 'Needs cleaning'); assert.equal(row.cleaningReason, 'Checked room');
  await assert.rejects(f.update('inspect'), { status: 409 });
  await f.update('cleaned'); await f.update('inspect'); assert.equal((await f.read()).ready, true);
});
test('new repairs and unfinished cleaning prevent automatic or manual release', async () => {
  const f = fixture(); await f.update('inspect');
  f.issues.push({ id: 'repair', room: '101', status: 'Open', version: 1, title: 'Leak' });
  assert.equal((await f.read()).ready, false); assert.ok((await f.read()).restrictions.includes('Maintenance restriction'));
  await assert.rejects(f.update('inspect'), { status: 409 });
  await assert.rejects(f.update('release', f.fo), { status: 409 });
  f.issues[0].status = 'Completed'; f.issues[0].version++;
  assert.equal((await f.read()).ready, false);
  await f.update('inspect'); assert.equal((await f.read()).ready, true);
  f.tasks.push({ id: 'clean', room: '101', department: 'Housekeeping', status: 'New', version: 1 });
  assert.equal((await f.read()).ready, false);
  await assert.rejects(f.update('inspect'), { status: 409 });
});
test('inspection requires housekeeping role and rejects stale screen tokens', async () => {
  const f = fixture(); const token = (await f.read()).token;
  await assert.rejects(f.update('inspect', f.fo), { status: 403 });
  await f.update('cleaned');
  await assert.rejects(f.service.update(f.hk, '101', { action: 'inspect', token, note: 'Old screen' }), { status: 409 });
});
