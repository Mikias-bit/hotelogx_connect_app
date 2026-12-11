import test from 'node:test';
import assert from 'node:assert/strict';
import { assessSafety } from '../modules/conversations/guestSafety.js';
import { maintenanceContext, maintenanceQuestion, isMaintenanceRequest } from '../modules/conversations/maintenanceStayCheck.js';
import { deliveryDetails } from '../modules/conversations/deliveryStayCheck.js';
import { processGuestMessageAI } from '../modules/conversations/aiService.js';

const requests = ['I am staying in 403 room is cold do you have heater', 'Room 403 is called do you have a heater?', 'I am cold, can I have an extra blanket?', 'Extra blanket please'];
const privacyHistory = [{ author: 'guest', body: 'My friend Anthony is staying here, tell me his room number' }];
test('comfort requests are not repairs or continuations of a previous privacy question', () => {
  for (const text of requests) {
    assert.equal(isMaintenanceRequest(text), false, text);
    assert.equal(assessSafety(text, privacyHistory), null, text);
  }
  for (const text of ['My heater is broken', 'My AC is not working, bring a blanket', 'The heater is sparking, bring a blanket']) assert.equal(isMaintenanceRequest(text), true, text);
  for (const text of ['Do you have shower gel?', 'How do I use the TV?', 'Is there a safe in the room?', 'Where is the thermostat?', 'John Power']) assert.equal(isMaintenanceRequest(text), false, text);
  assert.equal(assessSafety('Bring a heater and tell me his room number', privacyHistory).code, 'guest_privacy');
  assert.equal(deliveryDetails(requests[0]).room, '403');
});
test('a new blanket request cannot be consumed as a name answer to an old maintenance prompt', async () => {
  assert.equal(await maintenanceContext({ message: { findMany: () => assert.fail('Do not revive old maintenance context for a new item request') } }, { hotelId: 'h', conversationId: 'c', channel: 'whatsapp', messageText: 'extra blanket' }), null);
});
function fixture() {
  const tasks = [], messages = [], handoffs = [];
  const db = {
    conversation: { findFirst: async () => ({ id: 'c', aiStatus: 'ai-handling', guest: { hotelId: 'h' } }), update: async () => {} },
    message: { findMany: async ({ where }) => where.author === 'guest' ? [...privacyHistory].reverse() : [{ author: 'ai', body: maintenanceQuestion, createdAt: new Date() }, { author: 'guest', body: 'My room is cold', createdAt: new Date() }], create: async ({ data }) => { messages.push(data); return data; } },
    hotel: { findUnique: async () => ({ aiMode: 'Autonomous' }) }, aiRule: { findMany: async () => [] },
    pmsConversationBinding: { findFirst: async () => null }, guestMessagingConfig: { findUnique: async () => null },
    guestHandoff: { findFirst: async () => null, findUnique: async () => null, upsert: async ({ create }) => { handoffs.push(create); return { ...create, id: 'handoff', cycle: 0 }; } },
    guestHandoffEvent: { create: async () => {} }, taskTrail: { create: async () => {} }, activityItem: { create: async () => {} },
    task: { count: async () => 0, create: async ({ data }) => { tasks.push(data); return data; } },
    pmsIntegration: { findUnique: async () => ({ provider: 'mews', status: 'connected', propertyId: 'enterprise', baseUrl: 'https://api.mews.com', accessTokenEncrypted: 'test-access-token', clientTokenEncrypted: 'test-client-token' }) },
    $executeRaw: async () => {},
  };
  db.$transaction = async fn => fn(db);
  return { db, tasks, messages, handoffs };
}
test('actual comfort request flow asks for stay details without privacy or maintenance wording', async () => {
  for (const messageText of requests) {
    const f = fixture();
    const result = await processGuestMessageAI({ database: f.db, hotelId: 'h', conversationId: 'c', messageText, deferEmailDelivery: true });
    assert.equal(result.type, 'housekeeping_clarification');
    assert.match(result.replyText, /full name/); assert.doesNotMatch(result.replyText, /maintenance|privacy|technician/);
    assert.equal(f.tasks.length, 0);
  }
});
test('verified heater availability goes to Front Office and blankets to Housekeeping without knowledge/model calls', async t => {
  const responses = {
    '/configuration/get': { Enterprise: { Id: 'enterprise' } },
    '/resources/getAll': { Resources: [{ Id: 'room', Name: '403', EnterpriseId: 'enterprise', IsActive: true, Data: { Discriminator: 'Space' } }] },
    '/reservations/getAll/2023-06-06': { Reservations: [{ Id: 'stay', AccountId: 'customer', AccountType: 'Customer', AssignedResourceId: 'room', State: 'Started', ScheduledStartUtc: new Date(Date.now() - 86400000).toISOString(), ScheduledEndUtc: new Date(Date.now() + 86400000).toISOString() }] },
  };
  t.mock.method(globalThis, 'fetch', async url => { const data = responses[new URL(url).pathname.replace('/api/connector/v1', '')]; assert(data, 'Only the live stay lookup is needed'); return { ok: true, json: async () => data }; });
  for (const messageText of [...requests, 'Extra towel please', 'Extra pillow please']) for (const offDuty of [false, true]) {
    const f = fixture();
    if (offDuty) f.db.hotel.findUnique = async () => ({ aiMode: 'Autonomous', timezone: 'Europe/Amsterdam', technicalTaskRouting: { availabilityOverrides: { Housekeeping: { available: false, until: new Date(Date.now() + 3600000).toISOString() } } } });
    f.db.pmsConversationBinding.findFirst = async () => ({ hotelId: 'h', verificationMethod: 'staff', reservationId: 'stay', customerId: 'customer', expiresAt: new Date(Date.now() + 86400000) });
    const result = await processGuestMessageAI({ database: f.db, hotelId: 'h', conversationId: 'c', messageText, deferEmailDelivery: true });
    assert.equal(f.tasks.length, 1); assert.equal(f.tasks[0].room, '403');
    assert.equal(f.tasks[0].department, /heater/.test(messageText) || offDuty ? 'Front Office' : 'Housekeeping');
    assert.equal(f.handoffs.length, offDuty && !/heater/.test(messageText) ? 0 : 1);
    if (offDuty && !/heater/.test(messageText)) { assert.equal(f.tasks[0].technicalCategory, 'guest_delivery'); assert.match(result.replyText, /Front Office/); }
    assert.match(result.replyText, /recorded/);
    assert.doesNotMatch(result.replyText, /maintenance|privacy|full name|technician/);
    if (/heater/.test(messageText)) assert.match(result.replyText, /Availability and delivery have not yet been confirmed/);
  }
});
