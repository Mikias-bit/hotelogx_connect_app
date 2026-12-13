import test from 'node:test';
import assert from 'node:assert/strict';
import { validateEntry, activeKnowledgeWhere, operationalKnowledge, classifyCatalogueRequest, recordKnowledgeGap, resumeServiceTiming } from '../modules/knowledge/knowledgePolicy.js';
import { retrieveHotelKnowledge, knowledgeTerms } from '../modules/knowledge/knowledgeRetrieval.js';
import { knowledgeManagement } from '../modules/knowledge/knowledgeManagement.js';
import { createHotelInformationAnswerer } from '../modules/conversations/hotelInformation.js';
import { classifyGuestIntent } from '../modules/conversations/guestIntent.js';
import { parseFile } from '../utils/parser.js';
import { Document, Packer, Paragraph } from 'docx';
const user = { id: 'manager-a', hotelId: 'hotel-a', role: 'manager' };
const service = () => ({ id: 'service-a', version: 1, kind: 'service', category: 'Housekeeping service catalogue', title: 'Extra duvet', content: 'Duvets are complimentary.', aliases: ['duvet', 'blanket', 'dekbed'], status: 'approved', config: { service_id: 'extra_duvet', available: true, complimentary: true, price: 0, currency: 'EUR', department: 'Housekeeping', requires_task: true, required_fields: ['reservation_id', 'room_number'], default_quantity: 1, requires_date: false, requires_time: false, requires_confirmation: false } });

test('entries validate approvals, structured fields and expiry without inventing hotel settings', () => {
  const saved = validateEntry(service(), user);
  assert.equal(saved.approvedBy, user.id); assert.equal(saved.config.requires_date, false);
  assert.throws(() => validateEntry({ ...service(), config: { ...service().config, price: 10 } }, user), /Complimentary/);
  assert.throws(() => validateEntry({ ...service(), config: { ...service().config, required_fields: ['guest_claimed_identity'] } }, user), /Unsupported/);
  assert.throws(() => validateEntry({ ...service(), kind: 'announcement' }, user), /expiry/);
  assert.throws(() => validateEntry({ ...service(), validFrom: '2027-01-03', validUntil: '2027-01-02' }, user), /after/);
  const rule = validateEntry({ ...service(), kind: 'rule', config: { intent: 'maintenance.problem', action: 'allow' }, audience: 'guest' }, user);
  assert.equal(rule.audience, 'staff');
  assert.throws(() => validateEntry({ ...service(), kind: 'rule', config: { intent: 'emergency.incident', action: 'allow' } }, user), /supported rule/);
  assert.equal(validateEntry({ ...service(), status: 'draft' }, user).approvedBy, null);
});

test('structured services do not authorize charges, unavailable delivery or conflicting definitions', async () => {
  let entries = [service()];
  const db = { knowledgeEntry: { findMany: async ({ where }) => { assert.equal(where.hotelId, 'hotel-a'); assert.equal(where.status, 'approved'); assert.equal(where.AND.length, 2); return entries; } } };
  const plan = classifyGuestIntent('I need extra duvet or blanket');
  const allowed = await operationalKnowledge(db, user.hotelId, plan);
  assert.equal(allowed.plan.intents.length, 1); assert.equal(allowed.plan.intents[0].entities.service_id, 'extra_duvet');
  assert.equal(allowed.plan.intents[0].entities.quantity, 1);
  for (const change of [{ complimentary: false, price: 5 }, { available: false }, { requires_confirmation: true }, { requires_task: false }]) {
    entries = [{ ...service(), config: { ...service().config, ...change } }];
    assert.equal((await operationalKnowledge(db, user.hotelId, plan)).review, true);
  }
  entries = [service(), { ...service(), id: 'duplicate' }];
  assert.equal((await operationalKnowledge(db, user.hotelId, plan)).review, true);
  entries = [{ ...service(), config: { ...service().config, requires_time: true } }];
  assert.match((await operationalKnowledge(db, user.hotelId, plan)).clarification, /time/);
});

test('SOP restrictions win; configured aliases do not override safety or follow-ups', async () => {
  let entries = [service(), { id: 'rule', kind: 'rule', config: { intent: 'hk.item_request', action: 'staff_review' } }];
  const db = { knowledgeEntry: { findMany: async () => entries } };
  assert.equal((await operationalKnowledge(db, user.hotelId, classifyGuestIntent('extra duvet please'))).review, true);
  entries = [service()];
  assert.equal((await classifyCatalogueRequest(db, user.hotelId, classifyGuestIntent('Mag ik een dekbed'), 'Mag ik een dekbed')).action, 'create_housekeeping_task');
  for (const text of ['There is smoke and I need a duvet', 'Where is my blanket?', 'Cancel my blanket request', 'How much does a duvet cost?']) {
    const plan = classifyGuestIntent(text); assert.deepEqual(await classifyCatalogueRequest(db, user.hotelId, plan, text), plan);
  }
});

test('retrieval scopes both chunk and parent to the tenant and excludes drafts, staff and expired knowledge', async () => {
  const now = new Date(); const where = activeKnowledgeWhere(user.hotelId, now);
  assert.equal(where.AND[1].OR[1].validUntil.gt, now);
  const db = {
    knowledgeChunk: { findMany: async ({ where }) => {
      assert.equal(where.hotelId, user.hotelId); assert.equal(where.knowledgeDoc.hotelId, user.hotelId);
      assert.equal(where.knowledgeDoc.aiReady, true); assert.equal(where.knowledgeDoc.status, 'indexed'); assert.equal(where.knowledgeDoc.audience, 'guest'); assert.equal(where.knowledgeDoc.AND.length, 2);
      return [{ knowledgeDocId: 'doc-a', chunkIndex: 0, content: 'The pool opens at 8.', knowledgeDoc: { name: 'Facilities', category: 'Hotel Information' } }];
    } },
    knowledgeEntry: { findMany: async ({ where }) => {
      assert.equal(where.hotelId, user.hotelId); assert.equal(where.status, 'approved'); assert.equal(where.audience, 'guest'); assert.equal(where.kind.not, 'rule');
      return [{ id: 'notice', version: 3, kind: 'announcement', category: 'Service disruptions', title: 'Pool closed', content: 'The pool is closed today.', aliases: ['pool'], validUntil: new Date(Date.now() + 100000) }];
    } }, hotel: { findUnique: async () => ({ name: 'Hotel A', checkIn: '15:00' }) },
  };
  const result = await retrieveHotelKnowledge(db, user.hotelId, 'When is the pool open?');
  assert.equal(result.sources[0].id, 'entry:notice:v3'); assert.equal(result.sources[0].temporary, true);
  assert.doesNotMatch(result.contextText, /Check-in/);
  db.knowledgeChunk.findMany = async () => []; db.knowledgeEntry.findMany = async () => [];
  assert.equal((await retrieveHotelKnowledge(db, user.hotelId, 'Can I borrow an umbrella?')).hasKnowledge, false);
});

test('answers must reference actual supplied sources; invalid or missing citations become a knowledge gap', async () => {
  let missing = 0, cited = [], sourceIds = ['entry:approved:v1'];
  const answer = createHotelInformationAnswerer({ policy: async () => ({}), retrieve: async () => ({ contextText: 'Pool closes at 9.', sources: [{ id: 'entry:approved:v1', name: 'Pool hours' }] }),
    generate: async () => JSON.stringify({ informationOnly: true, complete: true, answer: 'The pool closes at 9.', sourceIds }),
    onMissing: async () => { missing++; }, onSources: async rows => { cited = rows; } });
  assert.equal(await answer({ hotelId: user.hotelId, messageText: 'When does the pool close?' }), 'The pool closes at 9.');
  assert.equal(cited[0].name, 'Pool hours');
  for (const invalid of [[], ['invented'], undefined]) { sourceIds = invalid; assert.match(await answer({ hotelId: user.hotelId, messageText: 'When does the pool close?' }), /Front Office/); }
  assert.equal(missing, 3);
});

test('knowledge gap counts are hotel-scoped and redact contact details before storage', async () => {
  const writes = []; const db = { knowledgeGap: { upsert: async args => { writes.push(args); return args; } } };
  const args = { hotelId: user.hotelId, conversationId: 'c', messageText: 'Can I borrow an umbrella? room 203 contact guest@example.com' };
  await recordKnowledgeGap(db, args); await recordKnowledgeGap(db, args);
  assert.equal(writes[0].where.hotelId_fingerprint.hotelId, user.hotelId);
  assert.equal(writes[0].where.hotelId_fingerprint.fingerprint, writes[1].where.hotelId_fingerprint.fingerprint);
  assert.doesNotMatch(writes[0].create.question, /guest@example.com|203/);
  assert.equal(writes[0].update.occurrences.increment, 1);
});

const response = () => ({ code: 200, status(code) { this.code = code; return this; }, json(value) { this.value = value; return this; } });
test('knowledge management requires a manager and protects updates from stale versions and other hotels', async () => {
  let writes = 0;
  const db = { knowledgeEntry: { updateMany: async ({ where }) => { writes++; assert.equal(where.hotelId, user.hotelId); assert.equal(where.version, 1); return { count: 0 }; } } };
  const handlers = knowledgeManagement(db);
  let res = response(); await handlers.save({ user: { ...user, role: 'front-office' }, body: service(), params: {} }, res, assert.fail);
  assert.equal(res.code, 403); assert.equal(writes, 0);
  res = response(); await handlers.save({ user, body: service(), params: { id: 'foreign-id' } }, res, assert.fail);
  assert.equal(res.code, 409); assert.equal(writes, 1);
});

test('manager gap approval publishes an answer and closes the gap in one transaction', async () => {
  const calls = [];
  const tx = { knowledgeGap: { findFirst: async ({ where }) => { assert.equal(where.hotelId, user.hotelId); return { id: 'gap', question: 'Is tap water drinkable?', category: 'Hotel Information' }; }, updateMany: async () => ({ count: 1 }), update: async () => calls.push('close') },
    knowledgeEntry: { create: async ({ data }) => { assert.equal(data.status, 'approved'); assert.equal(data.approvedBy, user.id); assert.equal(data.hotelId, user.hotelId); calls.push('publish'); return { id: 'answer' }; } } };
  const db = { $transaction: async fn => fn(tx) };
  const res = response(); await knowledgeManagement(db).approveGap({ user, params: { id: 'gap' }, body: { answer: 'Ask reception for drinking water.' } }, res, assert.fail);
  assert.equal(res.code, 200); assert.deepEqual(calls, ['publish', 'close']);
});

test('document parser extracts real Word text and rejects corrupt or binary uploads', async () => {
  const buffer = await Packer.toBuffer(new Document({ sections: [{ children: [new Paragraph('Approved breakfast hours: 07:00 to 10:00.')] }] }));
  assert.match(await parseFile({ buffer, originalname: 'breakfast.docx', mimetype: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' }), /07:00 to 10:00/);
  await assert.rejects(parseFile({ buffer: Buffer.from('not a pdf'), originalname: 'broken.pdf', mimetype: 'application/pdf' }));
  await assert.rejects(parseFile({ buffer: Buffer.from([0, 0]), originalname: 'facts.txt', mimetype: 'text/plain' }));
  await assert.rejects(parseFile({ buffer: Buffer.from('test'), originalname: 'file.exe', mimetype: 'text/plain' }));
});

test('service timing answers resume only a recent uninterrupted AI clarification', async () => {
  const now = Date.now();
  let previous = { author: 'ai', body: 'Which day would you like this service?', createdAt: new Date(now - 1000), deliveryStatus: 'sent', intentContext: { kind: 'service_timing', request: 'Please bring an extra duvet' } };
  const db = { message: { findMany: async ({ where }) => { assert.equal(where.conversation.guest.hotelId, user.hotelId); return [previous]; } } };
  const ctx = { hotelId: user.hotelId, conversationId: 'c', channel: 'whatsapp', messageText: 'tomorrow at 8 PM' };
  const resumed = await resumeServiceTiming(db, ctx, now);
  assert.match(resumed, /extra duvet.*tomorrow at 8 PM/);
  const plan = classifyGuestIntent(resumed);
  assert.equal(plan.intents[0].entities.requested_date, 'tomorrow'); assert.equal(plan.intents[0].entities.requested_time, '20:00');
  assert.match(await resumeServiceTiming(db, { ...ctx, messageText: '8 PM' }, now), /at 8 PM/);
  for (const change of [{ author: 'staff' }, { deliveryStatus: 'failed' }, { createdAt: new Date(now - 31 * 60000) }]) {
    const saved = previous; previous = { ...previous, ...change };
    assert.equal(await resumeServiceTiming(db, ctx, now), ctx.messageText); previous = saved;
  }
  assert.equal(await resumeServiceTiming(db, { ...ctx, messageText: 'cancel the duvet' }, now), 'cancel the duvet');
});

test('public equipment questions do not require personal reservation access', async () => {
  const answer = createHotelInformationAnswerer({ policy: async () => ({}), retrieve: async () => ({ contextText: 'Press the power button.', sources: [{ id: 'tv', name: 'TV instructions' }] }),
    reservation: async () => assert.fail('Operating a TV is public hotel information'),
    generate: async () => JSON.stringify({ informationOnly: true, complete: true, answer: 'Press the power button.', sourceIds: ['tv'] }) });
  assert.equal(await answer({ hotelId: user.hotelId, messageText: 'How do I operate my TV?' }), 'Press the power button.');
});

test('specific toiletries aliases cannot bypass a chargeable service policy', async () => {
  const db = { knowledgeEntry: { findMany: async () => [
    { ...service(), id: 'shampoo', aliases: ['shampoo'], config: { ...service().config, complimentary: false, price: 4 } },
    { ...service(), id: 'soap', aliases: ['soap'] },
  ] } };
  assert.equal((await operationalKnowledge(db, user.hotelId, classifyGuestIntent('Please bring shampoo'))).review, true);
  assert.equal((await operationalKnowledge(db, user.hotelId, classifyGuestIntent('Please bring soap'))).plan.action, 'create_housekeeping_task');
  assert.equal((await operationalKnowledge(db, user.hotelId, classifyGuestIntent('Please bring toiletries'))).review, true);
});

test('equipment abbreviations and plural supplies remain searchable', () => {
  assert.deepEqual(knowledgeTerms('How does the AC work?'), ['ac', 'work']);
  assert(knowledgeTerms('TV instructions').includes('tv'));
  assert(knowledgeTerms('Extra blankets').includes('blanket'));
});
