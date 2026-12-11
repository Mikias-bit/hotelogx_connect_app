import { test } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import { createMaintenanceOperations } from '../modules/maintenance/maintenanceOperations.js';
import { createMaintenanceRouter } from '../modules/maintenance/maintenanceRoutes.js';

test('maintenance action signatures bind hotel, worker, phone, assignment and expiry', () => {
  let date = new Date('2026-10-30T10:00:00Z');
  const service = createMaintenanceOperations({ db: {}, send: () => {}, env: { PMS_MCP_CONTEXT_KEY: 'x'.repeat(40) }, now: () => date });
  const worker = { id: 'worker-a', hotelId: 'hotel-a', phone: '+31612345678' };
  const button = service.button(worker, 'batch', 'issue:ticket.with.dots', 'start', 'Start');
  assert.equal(service.parse(worker, button.id).workRef, 'issue:ticket.with.dots');
  for (const other of [{ ...worker, id: 'worker-b' }, { ...worker, hotelId: 'hotel-b' }, { ...worker, phone: '+31699999999' }]) assert.equal(service.parse(other, button.id), null);
  assert.equal(service.parse(worker, button.id.replace('.start.', '.done.')), null);
  date = new Date('2026-11-01T10:00:00Z'); assert.equal(service.parse(worker, button.id), null);
});

test('assignment inputs and API access fail closed before database or provider use', async () => {
  const service = createMaintenanceOperations({ db: {}, send: () => { throw new Error('Must not send'); } });
  await assert.rejects(service.assign({ hotelId: 'a', role: 'front-office' }, {}), /access required/);
  await assert.rejects(service.assign({ hotelId: 'a', role: 'maintenance' }, { work: [], requestKey: 'x' }), /Choose a technician/);
  await assert.rejects(service.assign({ hotelId: 'a', role: 'maintenance' }, { work: [{ kind: 'issue', id: 'ticket', version: 0 }], requestKey: '1234567890123456' }), /Choose a technician/);
  let actor = { id: 'staff', hotelId: 'hotel-a', role: 'front-office' }, called = 0;
  const app = express(); app.use(createMaintenanceRouter({ service: { read: async user => { called++; assert.equal(user.hotelId, 'hotel-a'); return { work: [], workers: [] }; } }, auth: (req, res, next) => { req.user = actor; next(); } }));
  const server = app.listen(0); await new Promise(resolve => server.once('listening', resolve));
  try {
    const url = `http://localhost:${server.address().port}/?hotelId=hotel-b`;
    assert.equal((await fetch(url)).status, 403);
    actor = { ...actor, role: 'maintenance' }; assert.equal((await fetch(url)).status, 200);
    actor = { ...actor, hotelId: null }; assert.equal((await fetch(url)).status, 403);
    assert.equal(called, 1);
  } finally { await new Promise(resolve => server.close(resolve)); }
});

function sharedTaskFixture(overrides = {}) {
  const row = { id: 'shared', hotelId: 'hotel-a', department: 'Maintenance', technicalCategory: 'remote_batteries', frontOfficeAssist: true, status: 'New', version: 0, ...overrides };
  const handoff = { id: 'follow-up', hotelId: 'hotel-a', workKind: 'task', workId: row.id, cycle: 0, state: 'open' };
  const broadcasts = [];
  const db = {
    $executeRaw: async () => {},
    task: {
      findFirst: async ({ where }) => where.id === row.id && where.hotelId === row.hotelId ? { ...row } : null,
      updateMany: async ({ where, data }) => { assert.equal(where.version, row.version); const { version, ...fields } = data; Object.assign(row, fields); row.version += version.increment; return { count: 1 }; },
    },
    operationalBlocker: { findFirst: async () => null },
    guestHandoff: { findUnique: async () => handoff, update: async ({ data }) => Object.assign(handoff, data) },
    guestHandoffEvent: { create: async () => {} }, taskTrail: { create: async () => {} },
  };
  db.$transaction = async fn => fn(db);
  return { row, handoff, db, broadcasts, service: createMaintenanceOperations({ db, send: () => assert.fail('No dispatch'), broadcast: (...args) => broadcasts.push(args) }) };
}
const desk = { id: 'desk', role: 'front-office', hotelId: 'hotel-a' };
test('Front Office completes the same department-owned simple task and resolves its follow-up', async () => {
  const f = sharedTaskFixture();
  assert.equal(f.row.status, 'New'); assert.equal(f.row.department, 'Maintenance');
  const result = await f.service.updateStatus(desk, 'task', 'shared', { status: 'Completed', version: 0 });
  assert.equal(result.status, 'Completed'); assert.equal(result.department, 'Maintenance');
  assert.equal(f.row.id, 'shared'); assert.equal(f.handoff.state, 'resolved');
  assert.equal(f.handoff.resolvedBy, 'desk'); assert.equal(f.handoff.contactedAt, undefined);
  assert(f.broadcasts.some(([, name]) => name === 'maintenance:updated'));
  await assert.rejects(f.service.updateStatus({ ...desk, role: 'maintenance' }, 'task', 'shared', { status: 'Completed', version: 0 }), /changed/);
});
test('unfinished shared tasks remain available to Maintenance and retain normal department handoff', async () => {
  const f = sharedTaskFixture();
  const result = await f.service.updateStatus({ ...desk, role: 'maintenance' }, 'task', 'shared', { status: 'Completed', version: 0 });
  assert.equal(result.department, 'Maintenance'); assert.equal(f.handoff.state, 'handoff');
});
test('Front Office cannot complete repairs, ordinary maintenance, blocked or foreign tasks', async () => {
  for (const change of [{ technicalCategory: 'repair' }, { technicalCategory: 'hazard' }, { frontOfficeAssist: false }]) {
    const f = sharedTaskFixture(change);
    await assert.rejects(f.service.updateStatus(desk, 'task', 'shared', { status: 'Completed' }), { status: 403 });
    assert.equal(f.row.status, 'New');
  }
  const f = sharedTaskFixture();
  await assert.rejects(f.service.updateStatus({ ...desk, hotelId: 'other' }, 'task', 'shared', { status: 'Completed' }), { status: 404 });
  await assert.rejects(f.service.updateStatus(desk, 'task', 'shared', { status: 'In Progress' }), { status: 403 });
  f.db.operationalBlocker.findFirst = async () => ({ type: 'parts' });
  await assert.rejects(f.service.updateStatus(desk, 'task', 'shared', { status: 'Completed' }), { status: 409 });
  assert.equal(f.row.status, 'New');
});
