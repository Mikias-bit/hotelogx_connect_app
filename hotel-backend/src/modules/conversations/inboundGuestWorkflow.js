import { captureReservationRequests } from '../pms/reservationRequests.js';
import { escalationAcknowledgment } from './housekeepingIntent.js';

// Both channels reopen only newly persisted messages, using a compare-and-set so staff takeover wins.
export async function reopenGuestConversation(db, hotelId, conversation) {
  if (conversation?.aiStatus !== 'resolved') return conversation;
  const changed = await db.conversation.updateMany({ where: { id: conversation.id, guest: { hotelId }, aiStatus: 'resolved' }, data: { aiStatus: 'ai-handling', escalation: null } });
  return changed.count === 1 ? { ...conversation, aiStatus: 'ai-handling', escalation: null } : db.conversation.findUnique({ where: { id: conversation.id } });
}

// Transport adapters own receipt transactions and delivery; guest decisions are channel-independent.
export async function processInboundGuest({ db, hotelId, conversation, messageText, channel, messageId, sender, hotel, config,
  suppress = false, automate, answerInformation, beforeAutomate = async () => {}, acknowledgmentId, at }) {
  if (suppress || !messageText?.trim()) return { result: null, replyText: '', messageId: null };
  const autonomous = hotel?.aiMode === 'Autonomous' && config?.autoReply !== false;
  let result = await captureReservationRequests(db, { hotelId, conversationId: conversation.id, messageText, messageId, sender });
  if (!result && autonomous && conversation.aiStatus === 'ai-handling') {
    await beforeAutomate();
    result = await automate({ messageText, conversationId: conversation.id, hotelId, channel, database: db, deferEmailDelivery: true });
    if (!result) throw new Error('Guest automation did not complete');
  }
  let replyText = autonomous && ['ai-handling', 'escalated'].includes(conversation.aiStatus) && result?.replyText && !result.requiresApproval && !result.escalation ? result.replyText : '';
  let replyMessageId = replyText ? result.message?.id || null : null;
  let acknowledgment = false;
  if (!replyText && autonomous && ['ai-handling', 'escalated'].includes(conversation.aiStatus) && (result?.aiStatus || conversation.aiStatus) === 'escalated') {
    let sources = [];
    replyText = !result && answerInformation ? await answerInformation({ hotelId, conversationId: conversation.id, messageText, guest: conversation.guest,
      onSources: rows => { sources = rows; } }, db).catch(() => null) : null;
    replyText ||= escalationAcknowledgment(messageText);
    replyMessageId = acknowledgmentId;
    await db.message.upsert({ where: { id: replyMessageId }, create: { id: replyMessageId, conversationId: conversation.id, author: 'ai', channel,
      body: replyText, knowledge: JSON.stringify(sources.map(s => s.name)), knowledgeReferences: sources, at, deliveryStatus: 'pending' }, update: {} });
    acknowledgment = true;
  }
  return { result, replyText, messageId: replyMessageId, acknowledgment };
}
