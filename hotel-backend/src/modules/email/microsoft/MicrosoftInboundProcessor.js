import { guestMessageText } from '../../conversations/guestMessageText.js';
import { processInboundGuest, reopenGuestConversation } from '../../conversations/inboundGuestWorkflow.js';
import { createHash } from 'node:crypto';

export function microsoftMessageKey(hotelId, mailbox, providerId) {
  return createHash('sha256').update(JSON.stringify([hotelId, mailbox.toLowerCase(), providerId])).digest('hex');
}

export class MicrosoftInboundProcessor {
  constructor({ db, automate, send, broadcast, findSent, answerInformation }) { Object.assign(this, { db, automate, send, broadcast, findSent, answerInformation }); }

  async isProcessed(integration, providerId) {
    const row = await this.db.microsoftInboundMessage.findUnique({ where: { id: microsoftMessageKey(integration.hotelId, integration.email, providerId) }, select: { status: true } });
    return row?.status === 'processed';
  }

  async resumePending(integration, assertOwned) {
    const pending = await this.db.microsoftInboundMessage.findMany({ where: { hotelId: integration.hotelId, mailbox: integration.email.toLowerCase(), status: 'pending' }, orderBy: { receivedAt: 'asc' } });
    for (const receipt of pending) {
      await assertOwned();
      const message = await this.db.message.findUnique({ where: { id: `m-microsoft-${receipt.id}` } });
      if (!message) throw new Error('Pending Microsoft receipt has no stored message');
      await this.process(integration, { id: receipt.providerMessageId, threadId: receipt.threadId, sender: receipt.sender,
        from: receipt.sender, subject: receipt.subject, text: message.body, receivedAt: receipt.receivedAt, internetMessageId: receipt.internetMessageId }, { assertOwned });
    }
  }

  async process(integration, message, { assertOwned = async () => {}, recovery = false } = {}) {
    message = { ...message, text: guestMessageText(message.text, 'email') };
    const hotelId = integration.hotelId;
    const id = microsoftMessageKey(hotelId, integration.email, message.id);
    const where = { id };
    let receipt = await this.db.microsoftInboundMessage.findUnique({ where });
    if (receipt?.status === 'processed') return { duplicate: true };
    const time = message.receivedAt.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' });
    if (!receipt) {
      if (!message.sender.includes('@')) throw new Error('Microsoft message has no valid sender');
      const guestId = `gst-email-${microsoftMessageKey(hotelId, message.sender, 'guest')}`;
      // One durable conversation per tenant/mailbox/Microsoft thread, with no
      // fabricated PMS reservations or room assignments from untrusted text.
      const conversationId = `c-microsoft-${microsoftMessageKey(hotelId, integration.email, message.threadId || message.id)}`;
      receipt = await this.db.$transaction(async tx => {
        if (!await tx.hotel.findUnique({ where: { id: hotelId } })) throw new Error('Hotel does not exist');
        const name = message.from.includes('<') ? message.from.split('<')[0].replace(/["']/g, '').trim() : message.sender.split('@')[0];
        await tx.guest.upsert({ where: { id: guestId }, update: {}, create: {
          id: guestId, hotelId, name: name || 'Guest', country: '', language: 'en', tags: JSON.stringify(['Email Contact', message.sender]),
        } });
        const inboundConversation = await tx.conversation.upsert({ where: { id: conversationId }, create: {
          id: conversationId, guestId, stage: 'Pre-arrival', primaryChannel: 'email', aiStatus: 'ai-handling', sentiment: 'neutral',
          subject: message.subject.slice(0, 100), summary: message.text.slice(0, 200), suggestedReply: '', unread: 1, lastAt: time,
        }, update: { unread: { increment: 1 }, lastAt: time } });
        await tx.message.create({ data: { id: `m-microsoft-${id}`, conversationId, author: 'guest', channel: 'email', body: message.text, at: time } });
        if (!recovery && !message.automated) await reopenGuestConversation(tx, hotelId, inboundConversation);
        return tx.microsoftInboundMessage.create({ data: {
          id, hotelId, mailbox: integration.email.toLowerCase(), providerMessageId: message.id,
          conversationId, threadId: message.threadId, sender: message.sender, subject: message.subject,
          internetMessageId: message.internetMessageId || null, receivedAt: message.receivedAt,
          // Recovery imports old mail for staff review, never sends retroactive replies.
          suppressReply: recovery || message.automated,
        } });
      });
    }
    await assertOwned();
    if (!receipt.automationResult) {
      receipt = await this.db.$transaction(async tx => {
        const config = await tx.aiConfig.findUnique({ where: { hotelId } });
        const conversation = await tx.conversation.findUnique({ where: { id: receipt.conversationId } });
        const hotel = await tx.hotel.findUnique({ where: { id: hotelId } });
        const outcome = await processInboundGuest({ db: tx, hotelId, conversation: { ...conversation, id: receipt.conversationId },
          messageText: message.text, channel: 'email', messageId: `m-microsoft-${id}`, sender: message.sender, hotel, config,
          suppress: receipt.suppressReply, automate: this.automate, answerInformation: this.answerInformation,
          acknowledgmentId: `m-microsoft-ack-${id}`, at: time });
        const result = outcome.result || {};
        const taskIds = JSON.parse(conversation.taskIds || '[]');
        for (const task of result.tasks || (result.task ? [result.task] : [])) if (task.id && !taskIds.includes(task.id)) taskIds.push(task.id);
        await tx.conversation.update({ where: { id: receipt.conversationId }, data: {
          suggestedReply: result.replyText || outcome.replyText || conversation.suggestedReply || '', aiStatus: result.aiStatus || conversation.aiStatus,
          taskIds: JSON.stringify(taskIds), ...(result.knowledgeUsed ? { knowledgeUsed: JSON.stringify(result.knowledgeUsed) } : {}),
          ...(result.escalation ? { escalation: JSON.stringify(result.escalation) } : {}),
        } });
        const saved = { tasksChanged: !!(result.tasks?.length || result.task), replyText: outcome.replyText || '', requiresApproval: !outcome.replyText, messageId: outcome.messageId, aiStatus: result.aiStatus || conversation.aiStatus };
        return tx.microsoftInboundMessage.update({ where, data: { automationResult: saved } });
      }, { timeout: 90000, maxWait: 10000 });
    }
    const automation = receipt.automationResult;
    if (!automation.requiresApproval && automation.replyText && !['sent', 'sending', 'uncertain'].includes(receipt.replyStatus)) {
      const current = await this.db.conversation.findUnique({ where: { id: receipt.conversationId } });
      const config = await this.db.aiConfig.findUnique({ where: { hotelId } });
      const hotel = await this.db.hotel.findUnique({ where: { id: hotelId } });
      if (config?.autoReply === false || hotel?.aiMode !== 'Autonomous' || !['ai-handling', 'escalated'].includes(current?.aiStatus)
        || (current.aiStatus === 'escalated' && automation.aiStatus !== 'escalated')) {
        await this.db.microsoftInboundMessage.update({ where, data: { replyStatus: 'cancelled', lastError: 'Automatic reply cancelled after staff or hotel settings changed' } });
        receipt.replyStatus = 'cancelled';
      }
    }
    if (!automation.requiresApproval && automation.replyText && !['sent', 'cancelled'].includes(receipt.replyStatus)) {
      if (['sending', 'uncertain'].includes(receipt.replyStatus)) {
        // A previous worker may have died after Microsoft accepted the send. Leave
        // this receipt unresolved; an operator must reconcile Sent Mail.
        const sent = this.findSent ? await this.findSent(integration, `<hotelogx-${id}@hotelogx.local>`) : null;
        if (!sent) throw new Error('Microsoft reply delivery uncertain; inspect Sent Mail before retrying');
        await this.db.microsoftInboundMessage.update({ where, data: { replyStatus: 'sent', outboundMessageId: sent.id, lastError: null } });
        receipt.replyStatus = 'sent';
      }
      if (receipt.replyStatus !== 'sent') {
        await assertOwned();
        await this.db.microsoftInboundMessage.update({ where, data: { replyStatus: 'sending' } });
        let sent;
        try {
          sent = await this.send({ hotelId, to: receipt.sender, subject: receipt.subject,
            bodyText: automation.replyText, targetMessageId: receipt.providerMessageId,
            inReplyTo: receipt.internetMessageId, references: message.references || receipt.internetMessageId,
            rfcMessageId: `<hotelogx-${id}@hotelogx.local>` });
        } catch (error) {
          // Explicit rejection can retry; transport errors and 5xx may have sent.
          const rejected = error.definitelyNotSent === true;
          await this.db.microsoftInboundMessage.update({ where, data: { replyStatus: rejected ? 'pending' : 'uncertain', lastError: rejected ? 'Provider rejected reply; retry pending' : 'Delivery uncertain; inspect Sent Mail' } });
          throw error;
        }
        if (!sent?.success) throw new Error('Microsoft send did not confirm success');
        await this.db.microsoftInboundMessage.update({ where, data: { replyStatus: 'sent', outboundMessageId: sent.messageId, lastError: null } });
        receipt.replyStatus = 'sent';
      }
    }
    await assertOwned();
    await this.db.$transaction(async tx => {
      await tx.microsoftInboundMessage.update({ where, data: { status: 'processed', lastError: null } });
      if (automation.messageId && receipt.replyStatus === 'sent') await tx.message.update({ where: { id: automation.messageId }, data: { deliveryStatus: 'sent' } });
      await tx.activityItem.upsert({ where: { id: `act-microsoft-${id}` }, update: {}, create: {
        id: `act-microsoft-${id}`, hotelId, at: time, kind: 'conversation', text: `New guest email: ${message.subject}`, meta: 'Microsoft',
      } });
    });
    // SSE is best-effort; persisted conversation state remains authoritative.
    try {
      const conversation = await this.db.conversation.findFirst({ where: { id: receipt.conversationId, guest: { hotelId } },
        include: { guest: { include: { reservations: true } }, messages: { orderBy: { createdAt: 'asc' } } } });
      if (conversation) {
        const parse = (value, fallback = []) => { try { return JSON.parse(value || 'null') ?? fallback; } catch { return fallback; } };
        const normalized = { ...conversation, channels: ['email'], stage: conversation.stage === 'In House' ? 'in-house' : 'pre-arrival',
          knowledgeUsed: parse(conversation.knowledgeUsed), upsellIdeas: parse(conversation.upsellIdeas), taskIds: parse(conversation.taskIds),
          escalation: parse(conversation.escalation, null), guest: { ...conversation.guest, tags: parse(conversation.guest.tags), reservation: conversation.guest.reservations?.[0] || null },
          messages: conversation.messages.map(m => ({ ...m, knowledge: parse(m.knowledge), buttons: parse(m.buttons) })),
        };
        this.broadcast(hotelId, 'conversation:updated', { conversationId: receipt.conversationId, channel: 'email', lastMessage: message.text.slice(0, 120), time, conversation: normalized });
        if (automation.tasksChanged) for (const event of ['reports:updated', 'maintenance:updated', 'handoffs:updated']) this.broadcast(hotelId, event, { refresh: true });
        this.broadcast(hotelId, 'activity:new', { id: `act-microsoft-${id}`, at: time, kind: 'conversation', text: `New guest email: ${message.subject}`, meta: 'Microsoft' });
      }
    } catch {}
    return { duplicate: false };
  }
}
