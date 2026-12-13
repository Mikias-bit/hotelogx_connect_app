import test from 'node:test';
import assert from 'node:assert/strict';
import { maintenanceQuestion, maintenanceHandoffReply, maintenanceStayDecision, maintenanceContext, maintenanceAcknowledgment, saveMaintenanceReview } from '../modules/conversations/maintenanceStayCheck.js';
import { processGuestMessageAI } from '../modules/conversations/aiService.js';

test('maintenance requires both details for unknown contacts and uses the live room for verified guests', async () => {
  for (const details of [{}, { room: '405' }, { name: 'John Smith' }]) {
    assert.deepEqual(await maintenanceStayDecision({ ...details, lookup: () => assert.fail('No incomplete PMS query') }), { replyText: maintenanceQuestion });
  }
  assert.deepEqual(await maintenanceStayDecision({ binding: { currentRoom: '405' }, lookup: () => assert.fail('Already checked live') }), { room: '405' });
  for (const details of [{ binding: { currentRoom: '405' }, room: '406' }, { binding: {} }, { lookupFailed: true }]) {
    assert.equal((await maintenanceStayDecision(details)).staffReview, true);
  }
});

test('a limited name/room match permits only this maintenance request; failed checks need Front Office', async () => {
  const result = await maintenanceStayDecision({ room: '405', name: 'John Smith', lookup: async details => ({ ...details, evidence: 'matched' }) });
  assert.equal(result.room, '405'); assert.match(result.evidence, /sender not verified/);
  assert.equal(result.reservationId, undefined);
  for (const lookup of [async () => ({ replyText: 'No match' }), async () => ({ replyText: 'PMS unavailable' })]) {
    assert.deepEqual(await maintenanceStayDecision({ room: '405', name: 'John Smith', lookup }), { replyText: maintenanceHandoffReply, staffReview: true });
  }
});

test('room and name replies resume the original AC problem', async () => {
  const createdAt = new Date();
  const history = [
    { author: 'ai', body: maintenanceQuestion, createdAt }, { author: 'guest', body: '405', createdAt },
    { author: 'ai', body: maintenanceQuestion, createdAt }, { author: 'guest', body: 'My AC is not working', createdAt },
  ];
  const result = await maintenanceContext({ message: { findMany: async () => history } }, { hotelId: 'h', conversationId: 'c', channel: 'whatsapp', messageText: 'John Smith' });
  assert.deepEqual(result, { request: 'My AC is not working', room: '405', name: 'John Smith' });
});

function fixture() {
  const messages = [], escalations = [], tasks = [];
  const db = {
    activityItem: { create: async () => {} },
    conversation: { findFirst: async () => ({ id: 'c', aiStatus: 'ai-handling', guest: { hotelId: 'h' } }),
      update: async () => {}, updateMany: async args => { escalations.push(args); return { count: 1 }; } },
    message: { findMany: async () => [], create: async ({ data }) => { messages.push(data); return data; } },
    guestHandoff: { findFirst: async () => null },
    pmsConversationBinding: { findFirst: async () => null },
    hotel: { findUnique: async () => ({ aiMode: 'Autonomous' }) },
    aiRule: { findMany: async () => [] },
    pmsIntegration: { findUnique: async () => null },
    task: { count: async () => 0, create: async args => { tasks.push(args); throw new Error('Must never dispatch before matching'); } },
  };
  return { db, messages, escalations, tasks };
}

test('actual AI flow asks for details instead of creating a room-not-provided maintenance task', async () => {
  for (const messageText of ['My AC is not working', 'My AC is not working?', 'My AC is not working in room 405']) {
    const f = fixture();
    const result = await processGuestMessageAI({ database: f.db, hotelId: 'h', conversationId: 'c', messageText, deferEmailDelivery: true });
    assert.equal(result.replyText, maintenanceQuestion);
    assert.equal(result.aiStatus, 'ai-handling');
    assert.equal(f.messages.length, 1); assert.equal(f.tasks.length, 0); assert.equal(f.escalations.length, 0);
  }
});

test('actual AI flow persists a hotel-scoped Front Office escalation when PMS is disconnected', async () => {
  const f = fixture();
  const result = await processGuestMessageAI({ database: f.db, hotelId: 'h', conversationId: 'c', messageText: 'My AC is not working in room 405 under John Smith', deferEmailDelivery: true });
  assert.equal(result.aiStatus, 'escalated'); assert.equal(result.replyText, maintenanceHandoffReply);
  assert.equal(f.tasks.length, 0); assert.equal(f.escalations.length, 1);
  assert.deepEqual(f.escalations[0].where, { id: 'c', guest: { hotelId: 'h' } });
  assert.equal(JSON.parse(f.escalations[0].data.escalation).department, 'Front Office');
  assert.equal(result.escalation, undefined, 'Provider may send the acknowledgment after the handoff is persisted');
});

test('maintenance replies never promise dispatch and failed task creation does not claim success', () => {
  const success = maintenanceAcknowledgment({ id: 't' }, '405');
  assert.match(success, /recorded a maintenance request/);
  assert.doesNotMatch(success, /heading|visit.*shortly|alerted immediately/);
  assert.match(maintenanceAcknowledgment(null, '405'), /could not record/);
});

test('a failed handoff save cannot claim Front Office was informed', async () => {
  await assert.rejects(saveMaintenanceReview({ conversation: { updateMany: async () => ({ count: 0 }) } }, { hotelId: 'h', conversationId: 'c', messageText: 'AC broken' }), /hotel mismatch/);
});

test('a safety report alerts Front Office urgently even before the room can be verified', async () => {
  const f = fixture();
  const result = await processGuestMessageAI({ database: f.db, hotelId: 'h', conversationId: 'c', messageText: 'There is a smell of gas', deferEmailDelivery: true });
  assert.equal(result.aiStatus, 'escalated'); assert.equal(f.tasks.length, 0);
  assert.equal(JSON.parse(f.escalations[0].data.escalation).urgency, 'Urgent');
  assert.match(result.replyText, /emergency services/); assert.doesNotMatch(result.replyText, /please tell me your room/);
});

test('actual AI flow creates a maintenance task only after a live match, and escalates a failed task save', async t => {
  const responses = {
    '/configuration/get': { Enterprise: { Id: 'enterprise' } },
    '/resources/getAll': { Resources: [{ Id: 'room-id', Name: '405', EnterpriseId: 'enterprise', IsActive: true, Data: { Discriminator: 'Space' } }] },
    '/reservations/getAll/2023-06-06': { Reservations: [{ Id: 'stay', AccountId: 'customer', AccountType: 'Customer', AssignedResourceId: 'room-id', State: 'Started',
      ScheduledStartUtc: new Date(Date.now() - 86400000).toISOString(), ScheduledEndUtc: new Date(Date.now() + 86400000).toISOString() }] },
    '/customers/getAll': { Customers: [{ Id: 'customer', FirstName: 'John', LastName: 'Smith' }] },
  };
  t.mock.method(globalThis, 'fetch', async url => {
    const data = responses[new URL(url).pathname.replace('/api/connector/v1', '')];
    assert(data, 'Only read-only Mews endpoints may be called');
    return { ok: true, status: 200, json: async () => data };
  });
  for (const scenario of [
    { text: 'My AC is not working', department: 'Maintenance' },
    { text: 'My remote is not working', department: 'Housekeeping' },
    { text: 'My lamp is not working', department: 'Housekeeping' },
    { text: 'My TV is not working', department: 'Front Office' },
    { text: 'My Wi-Fi is not working', department: 'Front Office' },
    { text: 'My remote is not working', department: 'Housekeeping', unavailable: true },
    { text: 'My remote has a dead battery', department: 'Housekeeping', unavailable: true },
    { text: 'My lamp is not working', department: 'Front Office', configured: true },
    { text: 'My AC is not working', department: 'Maintenance', verified: 'staff' },
    { text: 'My AC is not working', department: 'Maintenance', offDuty: true },
    { text: 'My remote is not working', department: 'Housekeeping', verified: 'email-code' },
    { text: 'Sparks from lamp', department: 'Maintenance', urgent: true },
    { text: 'Sparks from lamp', department: 'Maintenance', urgent: true, offDuty: true },
  ]) for (const failSave of [false, true]) {
    const f = fixture();
    f.db.pmsIntegration.findUnique = async () => ({ provider: 'mews', status: 'connected', propertyId: 'enterprise', baseUrl: 'https://api.mews.com', accessTokenEncrypted: 'test-access-token', clientTokenEncrypted: 'test-client-token' });
    if (scenario.unavailable || scenario.configured) f.db.hotel.findUnique = async () => ({ aiMode: 'Autonomous', timezone: 'UTC', technicalTaskRouting: { departmentHours: { Housekeeping: { enabled: !!scenario.unavailable, start: '00:00', end: '00:00', days: [(new Date().getUTCDay() + 1) % 7] } }, ...(scenario.configured ? { lamp_check: 'Front Office' } : {}) } });
    if (scenario.offDuty) f.db.hotel.findUnique = async () => ({ aiMode: 'Autonomous', timezone: 'UTC', technicalTaskRouting: { departmentHours: { Maintenance: { enabled: true, start: '00:00', end: '00:00', days: [(new Date().getUTCDay() + 1) % 7] } } } });
    if (scenario.verified) f.db.pmsConversationBinding.findFirst = async () => ({ hotelId: 'h', reservationId: 'stay', customerId: 'customer', verificationMethod: scenario.verified, expiresAt: new Date(Date.now() + 86400000) });
    f.db.$transaction = async fn => fn(f.db);
    f.db.$executeRaw = async () => {};
    f.db.task.create = async ({ data }) => {
      if (failSave) throw new Error('Task save failed');
      f.tasks.push(data); return data;
    };
    f.db.guestHandoff.findUnique = async () => null;
    f.db.guestHandoff.upsert = async ({ create }) => ({ ...create, id: 'handoff', cycle: 0 });
    f.db.guestHandoffEvent = { create: async () => {} };
    f.db.taskTrail = { create: async () => {} };
    const result = await processGuestMessageAI({ database: f.db, hotelId: 'h', conversationId: 'c', messageText: scenario.text + (scenario.verified ? '' : ' in room 405 under John Smith'), deferEmailDelivery: true });
    if (scenario.urgent) { assert.equal(result.type, 'guest_emergency'); assert.equal(result.aiStatus, 'escalated'); assert.equal(f.tasks.length, 0); assert.match(result.replyText, /emergency services/); continue; }
    if (failSave) {
      assert.equal(result.aiStatus, 'escalated'); assert.equal(f.tasks.length, 0);
      assert.match(result.replyText, /could not record/); assert(f.escalations.length >= 1);
    } else {
      assert.equal(f.tasks.length, 1); assert.equal(f.tasks[0].room, '405');
      assert.equal(f.tasks[0].department, scenario.department, scenario.text);
      if (scenario.unavailable) assert.equal(f.tasks[0].frontOfficeAssist, true);
      if (!scenario.verified) assert.match(f.tasks[0].detail, /sender not verified/);
      assert.equal(f.escalations.length, scenario.urgent || scenario.offDuty ? 1 : 0); assert.match(result.replyText, /recorded (?:a (?:maintenance )?request|your .*request)/);
      if (scenario.offDuty) { assert.equal(result.aiStatus, 'escalated'); assert.match(f.tasks[0].detail, /off duty/); assert.equal(f.tasks[0].due, undefined); }
      if (scenario.urgent) { assert.equal(f.tasks[0].priority, 'Urgent'); assert.equal(result.aiStatus, 'escalated'); }
    }
    assert.doesNotMatch(result.replyText, /visit.*shortly|heading|alerted immediately/);
  }
});
