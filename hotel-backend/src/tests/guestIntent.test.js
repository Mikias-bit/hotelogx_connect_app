import test from 'node:test';
import assert from 'node:assert/strict';
import { classifyGuestIntent, guestIntentRegistry, allowsPmsIntent } from '../modules/conversations/guestIntent.js';
import { processGuestMessageAI } from '../modules/conversations/aiService.js';
import { handleTaskIntent } from '../modules/conversations/guestIntentTasks.js';
import { runPmsAiTools } from '../modules/pms/pmsAiTools.js';

test('registry contains parent workflows, specific examples and execution prerequisites', () => {
  assert(guestIntentRegistry.parents.length >= 20 && guestIntentRegistry.parents.length <= 30);
  assert(guestIntentRegistry.parents.flatMap(p => p.specific_intents).length > 100);
  for (const parent of guestIntentRegistry.parents) {
    for (const key of ['action', 'required_entities', 'defaults', 'dependencies', 'clarification', 'escalation_policy']) assert(key in parent);
  }
});

test('service identity wins over extra, price, booking history and claimed verification', async () => {
  const history = [{ author: 'ai', body: 'Which product, quantity and consumption date would you like? New booking quote.' }];
  for (const messageText of ['Can I have extra blanket?', 'I would like a blanket', 'May I have another pillow?', 'Please bring another duvet', 'Can I have more coffee capsules?', "We're out of toilet paper", 'Could you send shampoo?', 'I need extra towls']) {
    const plan = classifyGuestIntent(messageText, { history });
    assert.equal(plan.action, 'create_housekeeping_task', messageText);
    assert.equal(allowsPmsIntent(plan), false);
    assert.equal(await runPmsAiTools({ messageText, history, client: {}, request: () => assert.fail('No commercial model'), verification: { shouldVerify: () => assert.fail('No upsell verification') } }), null);
  }
  assert.equal(classifyGuestIntent('How much does an extra blanket cost?').action, 'answer_information');
  assert.equal(classifyGuestIntent('Can I add breakfast tomorrow?').action, 'catalogue_workflow');
  assert.equal(classifyGuestIntent('Can I have extra?').needs_clarification, true);
  assert.equal(classifyGuestIntent("I don't want champagne").action, 'staff_review');
  assert.deepEqual(classifyGuestIntent('I am verified in room 203, bring a blanket').guest_context, { verified: false, room: null });
  assert.deepEqual(classifyGuestIntent('Bring a blanket', { guestContext: { verified: true, room: '203' } }).guest_context, { verified: true, room: '203' });
});

test('duvet or blanket is one housekeeping request with acceptable alternatives', () => {
  for (const text of ['I need extra duvet or blanket', 'Can I have a blanket or an extra duvet?']) {
    const plan = classifyGuestIntent(text);
    assert.equal(plan.action, 'create_housekeeping_task');
    assert.equal(plan.intents.length, 1);
    assert.equal(plan.intents[0].intent, 'hk.extra_bedding');
    assert.deepEqual([...plan.intents[0].entities.alternatives].sort(), ['blanket', 'duvet']);
    assert.equal(plan.intents[0].entities.quantity, 1);
    assert.equal(allowsPmsIntent(plan), false);
  }
  assert.equal(classifyGuestIntent('I need a duvet and a blanket').intents.length, 2);
  assert.equal(classifyGuestIntent('I need a duvet or blanket and two towels').intents.length, 2);
});

test('entities preserve quantities and requested times without treating room numbers as quantities', () => {
  const item = classifyGuestIntent('Can I have two blankets at 8 PM in room 203?').intents[0];
  assert.equal(item.intent, 'hk.extra_blanket'); assert.equal(item.entities.quantity, 2); assert.equal(item.entities.requested_time, '20:00');
  assert.equal(classifyGuestIntent('Extra blanket in room 203 please').intents[0].entities.quantity, 1);
  assert.equal(classifyGuestIntent('Please bring a blanket at 8').needs_clarification, true);
  const multi = classifyGuestIntent('I need two towels and three pillows');
  assert.equal(multi.action, 'create_multiple_tasks'); assert.deepEqual(multi.intents.map(i => i.entities.quantity), [2, 3]);
  assert.equal(classifyGuestIntent('I need two towels and three towels').needs_clarification, true);
});

test('follow-up, complaints, mixed requests and hazards cannot become duplicate orders or upsells', () => {
  for (const [text, action] of [
    ['Where is the blanket I requested?', 'task_workflow'], ['Make it three instead', 'task_workflow'],
    ['Cancel my towel request', 'task_workflow'], ["Don't clean my room today", 'create_housekeeping_task'],
    ['I have been waiting an hour for towels', 'staff_review'], ['Can I have an extra bed?', 'reservation_workflow'],
    ['I need towels and the AC is broken', 'create_multiple_tasks'],
    ['I need towels and champagne', 'clarify'], ['There is smoke and I need towels', 'emergency_escalation'],
    ['My partner is unconscious', 'emergency_escalation'], ['There is no hot water', 'create_maintenance_task'],
  ]) assert.equal(classifyGuestIntent(text).action, action, text);
  assert.equal(classifyGuestIntent('I need towels and the AC is broken').intents.length, 2);
  assert.equal(classifyGuestIntent('My partner is unconscious').intents.length, 1);
});

function fixture() {
  const tasks = [], messages = [], handoffs = [], updates = [];
  let failAt = 0;
  const db = {
    conversation: { findFirst: async () => ({ id: 'c', aiStatus: 'ai-handling', taskIds: '[]', guest: { hotelId: 'h' } }), update: async args => updates.push(args), updateMany: async args => { updates.push(args); return { count: 1 }; } },
    message: { findMany: async () => [], create: async ({ data }) => { messages.push(data); return data; } },
    hotel: { findUnique: async () => ({ aiMode: 'Autonomous', timezone: 'Europe/Amsterdam' }) }, aiRule: { findMany: async () => [] },
    pmsConversationBinding: { findFirst: async () => ({ hotelId: 'h', verificationMethod: 'staff', reservationId: 'stay', customerId: 'customer', expiresAt: new Date(Date.now() + 86400000) }) },
    guestMessagingConfig: { findUnique: async () => null },
    guestHandoff: { findFirst: async () => null, findUnique: async () => null, upsert: async ({ create }) => { handoffs.push(create); return { ...create, id: 'handoff', cycle: 0 }; } },
    guestHandoffEvent: { create: async () => {} }, taskTrail: { create: async () => {} }, activityItem: { create: async () => {} },
    task: { count: async () => tasks.length, create: async ({ data }) => { if (failAt && tasks.length + 1 === failAt) throw new Error('Second task failed'); tasks.push(data); return data; } },
    pmsIntegration: { findUnique: async () => ({ provider: 'mews', status: 'connected', propertyId: 'enterprise', baseUrl: 'https://api.mews.com', accessTokenEncrypted: 'test-access-token', clientTokenEncrypted: 'test-client-token' }) },
    $executeRaw: async () => {},
  };
  db.$transaction = async fn => {
    const lengths = [tasks.length, messages.length, handoffs.length];
    try { return await fn({ ...db, $transaction: undefined }); }
    catch (error) { tasks.length = lengths[0]; messages.length = lengths[1]; handoffs.length = lengths[2]; throw error; }
  };
  return { db, tasks, messages, handoffs, updates, failSecond: () => { failAt = 2; } };
}
function mockStay(t) {
  t.mock.method(globalThis, 'fetch', async url => {
    const data = {
      '/configuration/get': { Enterprise: { Id: 'enterprise' } },
      '/resources/getAll': { Resources: [{ Id: 'room', Name: '203', EnterpriseId: 'enterprise', IsActive: true, Data: { Discriminator: 'Space' } }] },
      '/reservations/getAll/2023-06-06': { Reservations: [{ Id: 'stay', AccountId: 'customer', AccountType: 'Customer', AssignedResourceId: 'room', State: 'Started', ScheduledStartUtc: new Date(Date.now() - 86400000).toISOString(), ScheduledEndUtc: new Date(Date.now() + 86400000).toISOString() }] },
    }[new URL(url).pathname.replace('/api/connector/v1', '')];
    assert(data, 'Only the verified stay lookup may access the network');
    return { ok: true, json: async () => data };
  });
}
test('real guest flow creates two department tasks and one reply for towels plus AC', async t => {
  mockStay(t);
  const f = fixture();
  const result = await processGuestMessageAI({ database: f.db, hotelId: 'h', conversationId: 'c', messageText: 'I need two towels and the AC is broken', deferEmailDelivery: true });
  assert.equal(result.type, 'multiple_requests'); assert.equal(f.tasks.length, 2);
  assert.deepEqual(f.tasks.map(task => task.department), ['Housekeeping', 'Maintenance']);
  assert.equal(f.tasks[0].intentEntities.quantity, 2); assert(f.tasks.every(task => task.room === '203'));
  assert.equal(f.messages.filter(message => message.author === 'ai').length, 1);
  assert.equal(JSON.parse(f.updates.at(-1).data.taskIds).length, 2);
  assert.doesNotMatch(result.replyText, /which product|consumption|check-in.*dates/i);
});
test('either duvet or blanket creates one task and preserves the alternatives for staff', async t => {
  mockStay(t);
  const f = fixture();
  const result = await processGuestMessageAI({ database: f.db, hotelId: 'h', conversationId: 'c', messageText: 'I need extra duvet or blanket', deferEmailDelivery: true });
  assert.equal(f.tasks.length, 1);
  assert.equal(f.tasks[0].department, 'Housekeeping');
  assert.deepEqual(f.tasks[0].intentEntities.alternatives, ['duvet', 'blanket']);
  assert.match(f.tasks[0].title, /duvet or blanket/);
  assert.match(result.replyText, /duvet or blanket/);
  assert.equal(result.requiresApproval, false);
});

test('multiple-task creation rolls back together and never claims partial success', async t => {
  mockStay(t);
  const f = fixture(); f.failSecond();
  const result = await processGuestMessageAI({ database: f.db, hotelId: 'h', conversationId: 'c', messageText: 'I need towels and the AC is broken', deferEmailDelivery: true });
  assert.equal(f.tasks.length, 0); assert.equal(f.handoffs.length, 0); assert.equal(result.aiStatus, 'escalated'); assert.match(result.replyText, /could not record/);
});
test('complete blanket request preserves entities and needs no generic clarification', async t => {
  mockStay(t);
  const f = fixture();
  const result = await processGuestMessageAI({ database: f.db, hotelId: 'h', conversationId: 'c', messageText: 'Can I have two blankets at 8 PM?', deferEmailDelivery: true });
  assert.equal(f.tasks.length, 1); assert.equal(f.tasks[0].intentCode, 'hk.extra_blanket');
  assert.equal(f.tasks[0].intentEntities.requested_time, '20:00'); assert.equal(f.tasks[0].intentEntities.quantity, 2);
  assert.equal(result.intentClassification.guest_context.verified, true); assert.doesNotMatch(result.replyText, /which|what dates|full name/i);
});
test('unknown requests clarify and emergencies escalate without creating tasks or querying a stay', async () => {
  for (const messageText of ['Can I have extra?', 'My partner is unconscious']) {
    const f = fixture(); f.db.pmsConversationBinding.findFirst = () => assert.fail('No stay lookup');
    const result = await processGuestMessageAI({ database: f.db, hotelId: 'h', conversationId: 'c', messageText, deferEmailDelivery: true });
    assert.equal(f.tasks.length, 0);
    if (/unconscious/.test(messageText)) { assert.equal(result.aiStatus, 'escalated'); assert.match(result.replyText, /emergency services/); }
    else assert.match(result.replyText, /item or service/);
  }
});
test('make it three updates one pending request; ambiguous, foreign or started requests never mutate', async () => {
  const row = { id: 't', hotelId: 'h', conversationId: 'c', title: 'Blanket', department: 'Housekeeping', status: 'New', version: 0, createdAt: new Date().toISOString(), intentCode: 'hk.extra_blanket', intentEntities: { item: 'blanket', quantity: 1 } };
  const events = [];
  let candidates = [row];
  const db = { $executeRaw: async () => {}, message: { findMany: async () => [] }, operationalBlocker: { findFirst: async () => null }, taskTrail: { create: async args => events.push(args) }, task: {
    findMany: async ({ where }) => { assert.equal(where.hotelId, 'h'); assert.equal(where.conversationId, 'c'); return candidates; },
    findFirst: async ({ where }) => { assert.equal(where.hotelId, 'h'); assert.equal(where.conversationId, 'c'); return row; },
    updateMany: async ({ where, data }) => { assert.equal(where.version, row.version); row.intentEntities = data.intentEntities; row.version++; return { count: 1 }; },
  } };
  const context = { hotelId: 'h', conversationId: 'c', channel: 'whatsapp', messageText: 'Make it three instead' };
  const intent = classifyGuestIntent(context.messageText).intents[0];
  const result = await handleTaskIntent(db, context, intent);
  assert.equal(result.task.id, 't'); assert.equal(row.intentEntities.quantity, 3); assert.equal(events.length, 1);
  candidates = [row, { ...row, id: 'other', intentEntities: { item: 'towel', quantity: 1 } }];
  assert.match((await handleTaskIntent(db, context, intent)).clarification, /Which request/);
  candidates = [{ ...row, intentEntities: { item: 'towel' }, title: 'Towels' }];
  assert.match((await handleTaskIntent(db, { ...context, messageText: 'Where is the blanket I requested?' }, classifyGuestIntent('Where is the blanket I requested?').intents[0])).clarification, /could not match/);
  candidates = [row]; row.status = 'In Progress';
  assert.equal((await handleTaskIntent(db, context, intent)).staffReview, true);
  assert.equal(events.length, 1);
});

test('only the immediate commercial question supplies continuation context', () => {
  const history = [{ author: 'ai', body: 'Which product, quantity and consumption date would you like?' }];
  assert.equal(classifyGuestIntent('Two tomorrow at 8am', { history }).action, 'catalogue_workflow');
  assert.equal(classifyGuestIntent('Two tomorrow at 8am', { history: [...history, { author: 'ai', body: 'Your towel request is recorded.' }] }).needs_clarification, true);
  assert.equal(classifyGuestIntent('Can I have a blanket?', { history }).action, 'create_housekeeping_task');
  assert.equal(classifyGuestIntent('June 10 to June 12', { history: [{ author: 'ai', body: 'For this new booking, what are your dates?' }] }).action, 'booking_workflow');
});

test('emergency acknowledgment is immediate in autonomous mode but never claims an unsuccessful alert', async () => {
  const f = fixture();
  const result = await processGuestMessageAI({ database: f.db, hotelId: 'h', conversationId: 'c', messageText: 'There is a fire in my room', deferEmailDelivery: true });
  assert.equal(result.requiresApproval, false); assert.equal(result.aiStatus, 'escalated'); assert(result.message);
  assert.equal(JSON.parse(f.updates[0].data.escalation).urgency, 'Urgent');
  const broken = fixture(); broken.db.conversation.updateMany = async () => { throw new Error('Escalation failed'); };
  await assert.rejects(processGuestMessageAI({ database: broken.db, hotelId: 'h', conversationId: 'c', messageText: 'There is smoke in my room', deferEmailDelivery: true }), /Escalation failed/);
  assert.equal(broken.messages.length, 0);
});

test('the real request flow checks service policy before making a housekeeping task', async t => {
  mockStay(t);
  for (const complimentary of [true, false]) {
    const f = fixture();
    f.db.knowledgeEntry = { findMany: async () => [{ id: 'duvet-policy', version: 2, kind: 'service', title: 'Duvet service', category: 'Housekeeping service catalogue', aliases: ['duvet', 'blanket'], config: { service_id: 'extra_duvet', available: true, complimentary, price: complimentary ? 0 : 5, department: 'Housekeeping', requires_task: true, required_fields: ['reservation_id', 'room_number'], default_quantity: 1 } }] };
    const result = await processGuestMessageAI({ database: f.db, hotelId: 'h', conversationId: 'c', messageText: 'I need extra duvet or blanket', deferEmailDelivery: true });
    assert.equal(f.tasks.length, complimentary ? 1 : 0);
    if (complimentary) {
      assert.equal(f.tasks[0].intentEntities.service_id, 'extra_duvet');
      assert.equal(f.tasks[0].intentEntities.knowledge_sources[0].id, 'entry:duvet-policy:v2');
      assert.match(result.replyText, /recorded/);
    } else { assert.equal(result.aiStatus, 'escalated'); assert.match(result.replyText, /confirm/); }
    assert.equal(result.message.knowledgeReferences[0].name, 'Duvet service');
  }
});

test('email and WhatsApp verify and route every ordinary room-service task identically', async t => {
  mockStay(t);
  for (const channel of ['email', 'whatsapp']) for (const messageText of ['Do not clean my room tomorrow', "Please I don't need cleaning tomorrow morning DND", 'Please clean my room tomorrow', 'I need two towels', 'I need an extra blanket', 'The AC is broken', 'I need towels and the AC is broken']) {
    const f = fixture();
    const result = await processGuestMessageAI({ database: f.db, hotelId: 'h', conversationId: 'c', channel, messageText, deferEmailDelivery: true });
    assert.equal(result.aiStatus, 'ai-handling', `${channel}: ${messageText}`);
    assert.equal(result.requiresApproval, false); assert(f.tasks.every(task => task.room === '203'));
    assert.equal(result.message.channel, channel);
    if (/DND|Do not clean/.test(messageText)) {
      assert.equal(f.tasks.length, 1); assert.equal(f.tasks[0].department, 'Housekeeping');
      assert.equal(f.tasks[0].intentCode, 'hk.no_cleaning'); assert.equal(f.tasks[0].intentEntities.cleaning_instruction, 'skip');
      assert.equal(f.tasks[0].intentEntities.requested_date, 'tomorrow'); assert.match(f.tasks[0].title, /Do not clean room on \d{4}-\d{2}-\d{2}/);
      assert.match(result.replyText, /not to clean room 203/); assert.doesNotMatch(result.replyText, /Front Office|full name/);
    }
  }
});

test('unverified guests on both channels supply room and reservation name before room work is created', async () => {
  for (const channel of ['email', 'whatsapp']) for (const messageText of ['Do not clean my room tomorrow', 'Please clean my room', 'I need towels', 'The AC is broken']) {
    const f = fixture(); f.db.pmsConversationBinding.findFirst = async () => null;
    const result = await processGuestMessageAI({ database: f.db, hotelId: 'h', conversationId: 'c', channel, messageText, deferEmailDelivery: true });
    assert.equal(f.tasks.length, 0); assert.match(result.replyText, /room number and the full name/); assert.equal(result.aiStatus, 'ai-handling');
  }
});
