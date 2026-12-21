import test from 'node:test';
import assert from 'node:assert/strict';
import { createHousekeepingOperations } from '../modules/reports/housekeepingOperations.js';
import { createHousekeepingRequests } from '../modules/reports/housekeepingRequests.js';

function fixture({ windowOpen = true, template = '', delivery = { success: true, messageId: 'message-1' } } = {}) {
  const now = new Date('2026-12-21T12:00:00Z');
  const worker = { id: 'worker-1', hotelId: 'hotel-1', name: 'Cleaner', phone: '+31612345678', active: true, whatsappEnabled: true, lastInboundAt: windowOpen ? now : null };
  let task = { id: 'task-1', hotelId: 'hotel-1', department: 'Housekeeping', title: 'Bring towels', room: '203', detail: 'Two towels requested through Front Office', priority: 'Normal', status: 'New', version: 0 };
  const assignments = [], sent = [];
  const matches = (row, where) => row && Object.entries(where).every(([key, value]) => value && typeof value === 'object' ? value.in ? value.in.includes(row[key]) : value.not === null ? row[key] != null : true : row[key] === value);
  const db = {
    $executeRaw: async () => 1,
    housekeepingWorker: { findFirst: async ({ where }) => matches(worker, where) ? worker : null, update: async ({ data }) => Object.assign(worker, data) },
    hotel: { findUnique: async () => ({ timezone: 'Europe/Brussels' }) },
    dailyReport: { findFirst: async () => null },
    reportTask: { findMany: async () => [] },
    whatsAppReceipt: { create: async () => ({}), update: async () => ({}) },
    whatsAppIntegration: { findFirst: async () => ({ id: 'integration' }) },
    housekeepingConfig: { findUnique: async () => ({ templateName: template, templateLanguage: 'en_US' }) },
    operationalBlocker: { findFirst: async () => null },
    guestHandoff: { findUnique: async () => null },
    task: {
      findFirst: async ({ where }) => matches(task, where) ? { ...task } : null,
      findMany: async ({ where }) => matches(task, where) ? [{ ...task }] : [],
      update: async ({ where, data }) => { assert.ok(matches(task, where)); task = { ...task, ...data, version: task.version + (data.version?.increment || 0) }; return { ...task }; },
    },
    housekeepingAssignment: {
      findUnique: async ({ where }) => assignments.find(row => where.id ? row.id === where.id : matches(row, where.hotelId_requestKey)) || null,
      create: async ({ data }) => { const row = { id: `batch-${assignments.length}`, deliveryStatus: 'pending', ...data }; assignments.push(row); return { ...row }; },
      update: async ({ where, data }) => Object.assign(assignments.find(row => row.id === where.id), data),
      updateMany: async ({ where, data }) => { const rows = assignments.filter(row => matches(row, where)); rows.forEach(row => Object.assign(row, data)); return { count: rows.length }; },
    },
  };
  db.$transaction = fn => fn(db);
  const service = createHousekeepingOperations({ db, now: () => now, env: { PMS_MCP_CONTEXT_KEY: 'test'.repeat(12) }, send: async payload => { sent.push(payload); return delivery; } });
  const user = { id: 'manager-1', hotelId: 'hotel-1', role: 'manager' };
  const input = { workerId: worker.id, version: 0, requestKey: 'request-key-00001' };
  return { db, service, worker, user, input, sent, assignments, task: () => task, now };
}

test('Front Office request assignment sends an interactive card to the registered worker, once', async () => {
  const f = fixture();
  const result = await f.service.assignRequest(f.user, 'task-1', f.input);
  assert.equal(result.task.assignedWorkerId, f.worker.id);
  assert.equal(result.assignment.deliveryStatus, 'submitted');
  assert.equal(f.sent.length, 1);
  assert.equal(f.sent[0].to, f.worker.phone);
  assert.equal(f.sent[0].targetType, 'internal');
  assert.match(f.sent[0].text, /Room 203: Bring towels/);
  assert.equal(f.sent[0].buttons[0].title, 'Accept');
  await f.service.assignRequest(f.user, 'task-1', f.input);
  assert.equal(f.sent.length, 1);
});

test('closed window reports why no send occurred, or uses the configured template', async () => {
  const f = fixture({ windowOpen: false });
  const result = await f.service.assignRequest(f.user, 'task-1', f.input);
  assert.equal(result.assignment.deliveryStatus, 'waiting_window');
  assert.match(result.assignment.lastError, /TASKS/);
  assert.equal(f.sent.length, 0);
  const g = fixture({ windowOpen: false, template: 'housekeeping_assignment' });
  assert.equal((await g.service.assignRequest(g.user, 'task-1', g.input)).assignment.deliveryStatus, 'template_submitted');
  assert.equal(g.sent[0].template.name, 'housekeeping_assignment');
  assert.equal((await g.service.packet(g.worker)).buttons[0].title, 'Accept');
});

test('provider failures and uncertain delivery are retained without duplicate retry sends', async () => {
  for (const delivery of [{ success: false }, { success: false, uncertain: true }]) {
    const f = fixture({ delivery });
    assert.equal((await f.service.assignRequest(f.user, 'task-1', f.input)).assignment.deliveryStatus, delivery.uncertain ? 'uncertain' : 'failed');
    await f.service.assignRequest(f.user, 'task-1', f.input);
    assert.equal(f.sent.length, 1);
  }
});

test('request assignment requires permitted role, tenant worker, current version and unblocked work', async () => {
  const f = fixture();
  await assert.rejects(f.service.assignRequest({ ...f.user, role: 'front-office' }, 'task-1', f.input), { status: 403 });
  await assert.rejects(f.service.assignRequest({ ...f.user, hotelId: 'another-hotel' }, 'task-1', f.input));
  await assert.rejects(f.service.assignRequest(f.user, 'task-1', { ...f.input, version: 9 }), { status: 409 });
  f.db.operationalBlocker.findFirst = async () => ({ type: 'dnd' });
  await assert.rejects(f.service.assignRequest(f.user, 'task-1', f.input), { status: 409 });
  assert.equal(f.sent.length, 0);
});

test('worker can accept, start and complete an assigned request with stale actions rejected', async () => {
  const f = fixture();
  await f.service.assignRequest(f.user, 'task-1', f.input);
  const requests = createHousekeepingRequests({ db: f.db, now: () => f.now });
  for (const [action, expected] of [['accept', 'Accepted'], ['start', 'In Progress'], ['done', 'Completed']]) {
    const current = f.task();
    const event = { taskId: current.id, assignmentId: current.assignmentId, ref: `${current.id}~${current.version}`, action };
    assert.equal(await requests.act(f.worker, event), true);
    assert.equal(f.task().status, expected);
    await assert.rejects(requests.act(f.worker, event), { status: 409 });
  }
  assert.ok(f.task().completedAt);
});

test('real housekeeping inbound handler serves requests and processes worker buttons without a daily report', async () => {
  const f = fixture({ windowOpen: false });
  await f.service.assignRequest(f.user, 'task-1', f.input);
  const integration = { hotelId: f.user.hotelId, phoneNumberId: 'internal-number', targetType: 'internal' };
  let sequence = 0;
  const receive = body => f.service.handle(integration, { id: `incoming-${++sequence}`, from: f.worker.phone.slice(1), timestamp: String(+f.now / 1000), ...body });
  await receive({ text: { body: 'TASKS' } });
  assert.equal(f.sent.at(-1).buttons[0].title, 'Accept');
  for (const status of ['Accepted', 'In Progress', 'Completed']) {
    const id = f.sent.at(-1).buttons[0].id;
    await receive({ interactive: { button_reply: { id } } });
    assert.equal(f.task().status, status);
  }
  assert.match(f.sent.at(-1).text, /No accepted tasks/);
});
