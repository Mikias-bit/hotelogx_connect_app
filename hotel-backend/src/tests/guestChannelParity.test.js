import test from 'node:test';
import assert from 'node:assert/strict';
import { GmailInboundProcessor } from '../modules/email/gmail/GmailInboundProcessor.js';
import { MicrosoftInboundProcessor } from '../modules/email/microsoft/MicrosoftInboundProcessor.js';
import { ImapInboundProcessor } from '../modules/email/imap/ImapInboundProcessor.js';
import { processInboundGuest, reopenGuestConversation } from '../modules/conversations/inboundGuestWorkflow.js';
import { guestMessageText } from '../modules/conversations/guestMessageText.js';

const providers = [['gmail', GmailInboundProcessor], ['microsoft', MicrosoftInboundProcessor], ['imap', ImapInboundProcessor]];
function fixture(provider, Processor, { state = 'ai-handling', autoReply = true, aiMode = 'Autonomous', takeoverBeforeSend = false } = {}) {
  const receipts = new Map(), messages = new Map(), sent = [], calls = [];
  let conversation = { id: 'c', aiStatus: state, taskIds: '[]', knowledgeUsed: '[]', escalation: state === 'escalated' ? 'existing escalation' : null };
  const db = {
    hotel: { findUnique: async () => ({ id: 'h', aiMode }) }, aiConfig: { findUnique: async () => ({ autoReply }) }, guest: { upsert: async () => ({}) },
    conversation: { upsert: async ({ create }) => { conversation.id = create.id; return { ...conversation }; },
      findUnique: async () => ({ ...conversation }), findFirst: async () => null,
      updateMany: async ({ where, data }) => { assert.equal(where.guest.hotelId, 'h'); if (conversation.aiStatus !== where.aiStatus) return { count: 0 }; Object.assign(conversation, data); return { count: 1 }; },
      update: async ({ data }) => { Object.assign(conversation, data); return { ...conversation }; } },
    message: { create: async ({ data }) => { messages.set(data.id, data); return data; }, upsert: async ({ create }) => { messages.set(create.id, create); return create; },
      update: async ({ where, data }) => { Object.assign(messages.get(where.id) || {}, data); }, findUnique: async ({ where }) => messages.get(where.id) },
    activityItem: { upsert: async () => {} },
  };
  db[`${provider}InboundMessage`] = { findUnique: async ({ where }) => receipts.get(where.id) || null,
    create: async ({ data }) => { const row = { status: 'pending', replyStatus: 'pending', ...data }; receipts.set(data.id, row); return { ...row }; },
    update: async ({ where, data }) => { const row = receipts.get(where.id); Object.assign(row, data); if (takeoverBeforeSend && data.automationResult) conversation.aiStatus = 'human-takeover'; return { ...row }; } };
  db.$transaction = async fn => fn(db);
  const processor = new Processor({ db, automate: async args => { calls.push(args); const message = { id: 'ai-reply', author: 'ai', body: 'Recorded', deliveryStatus: 'pending' }; messages.set(message.id, message); return { replyText: 'Recorded', message, aiStatus: 'ai-handling', tasks: [{ id: 'task' }] }; },
    answerInformation: async () => null, send: async args => { sent.push(args); return { success: true, messageId: 'out' }; }, broadcast: () => {} });
  const integration = { hotelId: 'h', email: 'hotel@example.com', imapMailboxKey: 'mailbox' };
  const message = { id: 'in', sender: 'guest@example.com', from: 'Guest <guest@example.com>', subject: 'Room request', text: 'I need an extra blanket', threadId: 'thread', internetMessageId: '<message@example.com>', receivedAt: new Date() };
  return { db, processor, integration, message, receipts, messages, sent, calls, state: () => conversation };
}

for (const [provider, Processor] of providers) {
  test(`${provider}: new guest email uses the common engine once and preserves its room/task context`, async () => {
    const f = fixture(provider, Processor);
    await f.processor.process(f.integration, f.message); await f.processor.process(f.integration, f.message);
    assert.equal(f.calls.length, 1); assert.equal(f.calls[0].channel, 'email'); assert.equal(f.calls[0].hotelId, 'h'); assert.equal(f.calls[0].database, f.db); assert.equal(f.calls[0].deferEmailDelivery, true);
    assert.equal(f.sent.length, 1); assert.equal(f.sent[0].inReplyTo, '<message@example.com>');
    assert.equal(f.messages.get('ai-reply').deliveryStatus, 'sent'); assert.deepEqual(JSON.parse(f.state().taskIds), ['task']);
  });
  test(`${provider}: resolved threads reopen; takeover, disabled AI and recovery never run guest tools`, async () => {
    const reopened = fixture(provider, Processor, { state: 'resolved' });
    await reopened.processor.process(reopened.integration, reopened.message);
    assert.equal(reopened.calls.length, 1); assert.equal(reopened.state().aiStatus, 'ai-handling');
    for (const options of [{ state: 'human-takeover' }, { autoReply: false }, { aiMode: 'Co-pilot' }, { state: 'resolved', recovery: true }]) {
      const f = fixture(provider, Processor, options);
      await f.processor.process(f.integration, f.message, { recovery: options.recovery || false });
      assert.equal(f.calls.length, 0); assert.equal(f.sent.length, 0);
      if (options.state) assert.equal(f.state().aiStatus, options.state);
    }
  });
  test(`${provider}: existing escalations acknowledge the request without creating duplicate tasks or closing review`, async () => {
    const f = fixture(provider, Processor, { state: 'escalated' });
    await f.processor.process(f.integration, f.message);
    assert.equal(f.calls.length, 0); assert.equal(f.sent.length, 1); assert.match(f.sent[0].bodyText, /Front Office review/);
    assert.equal(f.state().aiStatus, 'escalated'); assert.equal(f.state().escalation, 'existing escalation');
  });
  test(`${provider}: concurrent staff takeover suppresses a prepared automatic reply`, async () => {
    const f = fixture(provider, Processor, { takeoverBeforeSend: true });
    await f.processor.process(f.integration, f.message);
    assert.equal(f.calls.length, 1); assert.equal(f.sent.length, 0);
    assert.notEqual(f.messages.get('ai-reply').deliveryStatus, 'sent');
  });
  test(`${provider}: quoted earlier requests are not sent back into the guest workflow`, async () => {
    const f = fixture(provider, Processor);
    f.message.text = 'Room 203, Jane Doe\n\nOn Monday, Hotel wrote:\nPlease bring two towels';
    await f.processor.process(f.integration, f.message);
    assert.equal(f.calls[0].messageText, 'Room 203, Jane Doe');
  });
}

test('email and WhatsApp execute the same guest decision for all supported intent families', async () => {
  const requests = ['Do not clean my room tomorrow', 'I need towels', 'The AC is broken', 'Clean my room', 'Can I book breakfast?', 'What dates is my booking for?', 'Where is my blanket?', 'I want a refund', 'There is smoke', 'What time is breakfast?'];
  for (const channel of ['email', 'whatsapp']) for (const messageText of requests) {
    let input;
    const outcome = await processInboundGuest({ db: {}, hotelId: 'h', conversation: { id: 'c', aiStatus: 'ai-handling' }, messageText, channel,
      hotel: { aiMode: 'Autonomous' }, config: { autoReply: true }, automate: async args => { input = args; return { replyText: 'Response', aiStatus: 'ai-handling' }; } });
    assert.equal(input.messageText, messageText); assert.equal(input.channel, channel); assert.equal(outcome.replyText, 'Response');
  }
});

test('reopening cannot override a simultaneous staff takeover', async () => {
  const db = { conversation: { updateMany: async () => ({ count: 0 }), findUnique: async () => ({ id: 'c', aiStatus: 'human-takeover' }) } };
  assert.equal((await reopenGuestConversation(db, 'h', { id: 'c', aiStatus: 'resolved' })).aiStatus, 'human-takeover');
});

test('email reply extraction supports Gmail and Outlook, leaving WhatsApp text intact', () => {
  for (const suffix of ['On Monday, Hotel wrote:\nNeed towels', 'From: Hotel\nSent: Monday\nSubject: Towels\nNeed towels', '> Need towels']) {
    assert.equal(guestMessageText(`No cleaning tomorrow\n\n${suffix}`, 'email'), 'No cleaning tomorrow');
  }
  assert.equal(guestMessageText('> No cleaning tomorrow', 'email'), '');
  assert.equal(guestMessageText('> No cleaning tomorrow', 'whatsapp'), '> No cleaning tomorrow');
});
