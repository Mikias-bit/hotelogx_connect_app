import { retrieveHotelKnowledge } from '../knowledge/knowledgeRetrieval.js';
import { operationalKnowledge, recordKnowledgeGap, classifyCatalogueRequest, resumeServiceTiming } from '../knowledge/knowledgePolicy.js';
import { classifyGuestIntent, isOperationalIntent, allowsPmsIntent } from './guestIntent.js';
import { createIntentTasks, handleTaskIntent } from './guestIntentTasks.js';
import { maintenanceContext, maintenanceStayDecision, saveMaintenanceReview } from './maintenanceStayCheck.js';
import { checkGuestSafety, recordSafetyDecision, guestSafetyInstructions } from './guestSafety.js';
import { redactSensitiveText } from '../pms/guestToolSafety.js';
import { routeTechnicalRequest } from '../tasks/technicalRouting.js';
import { roomBindingMethods, verifiedStayRoom } from './verifiedStayRoom.js';
import { basicDelivery, deliveryContext, matchDeliveryStay, deliveryUnavailable, housekeepingContext, housekeepingServiceRequest, housekeepingDetailsQuestion, deliveryDetailsQuestion } from './deliveryStayCheck.js';
import { createHotelInformationAnswerer } from './hotelInformation.js';
import { createPmsMcpClient } from '../pms/pmsMcpClient.js';
import { unpackMcp } from '../pms/pmsAiTools.js';
import { housekeepingDelivery, housekeepingRoomQuestion, resolveHousekeepingFollowUp } from './housekeepingIntent.js';
import { checkinRoomDecision } from '../pms/guestMessaging.js';
import { captureReservationRequests } from '../pms/reservationRequests.js';
import { prepareCatalogueReply, guardedQuote, reserveQuoteDelivery } from '../upsells/upsellRecommendations.js';
import { guestReplyNeedsReview } from '../operations/guestHandoffs.js';
import { savePmsHandoff } from '../pms/pmsHandoff.js';
import { verificationHandoffReply } from '../pms/guestVerification.js';
import crypto from 'node:crypto';
import { prisma } from '../../config/database.js';
import { pmsService } from '../pms/pmsService.js';
import { emailService } from '../email/emailService.js';
import { runPmsAiTools } from '../pms/pmsAiTools.js';
import { createGuestVerification } from '../pms/guestVerification.js';


/**
 * Common stop words for keyword extraction
 */
const STOPWORDS = new Set([
  'the', 'and', 'for', 'with', 'what', 'when', 'where', 'which', 'who', 'how', 'why',
  'can', 'could', 'would', 'will', 'you', 'your', 'our', 'are', 'was', 'were',
  'have', 'has', 'had', 'does', 'did', 'about', 'from', 'this', 'that', 'there',
  'please', 'tell', 'want', 'need', 'give', 'know', 'some', 'any', 'much', 'many',
  'hotel', 'room', 'time', 'stay', 'available', 'policy', 'rules'
]);

/**
 * Format current time as HH:MM
 */
function getClockTime(date = new Date()) {
  return `${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`;
}



/**
 * Extract room number from message or reservation context
 */
export function extractRoomNumber(messageText = '', conversation = null, guest = null) {
  const match = messageText.match(/room\s*#?\s*(\d{2,4})/i) || messageText.match(/\b(\d{3,4})\b/);
  if (match?.[1]) {
    return match[1];
  }
  if (guest?.reservations?.[0]?.room) {
    return guest.reservations[0].room;
  }
  if (guest?.room) {
    return guest.room;
  }
  return null;
}

/**
 * RAG Knowledge Retrieval Layer:
 * Retrieves relevant KnowledgeChunk records and hotel profile policies for a specific hotelId
 */
export async function retrieveRelevantKnowledge(hotelId, queryText, database = prisma) {
  return retrieveHotelKnowledge(database, hotelId, queryText);
}

/**
 * Generate intelligent hotel reply using OpenAI API
 */
export async function generateWithGemini({ prompt, systemInstruction = '' }) {
  prompt = redactSensitiveText(prompt);
  systemInstruction = `${guestSafetyInstructions}\n${redactSensitiveText(systemInstruction)}`;
  // 1. Try OpenAI if OPENAI_API_KEY is configured
  const openAiKey = process.env.OPENAI_API_KEY;
  if (openAiKey) {
    const openAiModels = ['gpt-4o-mini', 'gpt-4o', 'gpt-3.5-turbo'];
    for (const model of openAiModels) {
      try {
        const messages = [];
        if (systemInstruction) {
          messages.push({ role: 'system', content: systemInstruction });
        }
        messages.push({ role: 'user', content: prompt });

        const res = await fetch('https://api.openai.com/v1/chat/completions', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'Authorization': `Bearer ${openAiKey.trim()}`,
          },
          body: JSON.stringify({
            model,
            messages,
            temperature: 0.7,
            max_tokens: 300,
          }),
          signal: AbortSignal.timeout(4000),
        });

        if (res.ok) {
          const data = await res.json();
          const reply = data?.choices?.[0]?.message?.content?.trim();
          if (reply) return redactSensitiveText(reply);
        } else {
          const errData = await res.json().catch(() => ({}));
          console.warn(`[OpenAI API] Error with model ${model}:`, errData?.error?.message || res.statusText);
          if (res.status === 401 || res.status === 403 || res.status === 429) {
            break;
          }
        }
      } catch (err) {
        console.warn(`[OpenAI API] Network error with model ${model}:`, err.message);
        break;
      }
    }
  }

  return null;
}

/**
 * Evaluate Hotel AI Mode & Rules for the inbound message & guest
 */
export async function evaluateAiPolicy({ hotelId, messageText, guest, intentType, database = prisma, strict = false }) {
  let aiMode = 'Autonomous';
  let rules = [];

  try {
    const hotel = await database.hotel.findUnique({
      where: { id: hotelId },
      select: { aiMode: true },
    });
    if (hotel?.aiMode) {
      aiMode = hotel.aiMode;
    }

    rules = await database.aiRule.findMany({
      where: { hotelId },
    });
  } catch (err) {
    if (strict) throw err;
    console.warn('[AI Service] Policy evaluation error:', err.message);
  }

  const ruleMap = new Map();
  for (const r of rules) {
    ruleMap.set(r.topic, r.mode);
  }

  const getTopicMode = (topic, fallback = 'Autonomous') => {
    return ruleMap.get(topic) || fallback;
  };

  const text = (messageText || '').toLowerCase();

  // 1. Safety issues check (Always Escalate by default)
  if (/\b(emergency|fire|police|ambulance|injury|hurt|danger|stolen|theft|robbery)\b/i.test(text)) {
    const mode = getTopicMode('Safety issues', 'Always Escalate');
    return {
      topic: 'Safety issues',
      mode,
      requiresApproval: true,
      escalate: true,
      escalationReason: 'Safety or emergency reported by guest',
    };
  }

  // 2. Billing disputes & Refunds
  if (/\b(refund|money back|chargeback)\b/i.test(text)) {
    const mode = getTopicMode('Refunds', 'Always Escalate');
    return {
      topic: 'Refunds',
      mode,
      requiresApproval: true,
      escalate: true,
      escalationReason: 'Guest requested refund or compensation',
    };
  }
  if (/\b(dispute|overcharged|wrong charge|bill dispute|unauthorized charge)\b/i.test(text)) {
    const mode = getTopicMode('Billing disputes', 'Always Escalate');
    return {
      topic: 'Billing disputes',
      mode,
      requiresApproval: true,
      escalate: true,
      escalationReason: 'Billing dispute / folio issue',
    };
  }

  // 3. Complaints
  if (/\b(complaint|unacceptable|terrible|horrible|awful|disgusted|furious|manager|speak with manager|demand|ruined|bad service|worst)\b/i.test(text)) {
    const mode = getTopicMode('Complaints', 'Always Escalate');
    return {
      topic: 'Complaints',
      mode,
      requiresApproval: true,
      escalate: true,
      escalationReason: 'Guest dissatisfaction / complaint',
    };
  }

  // 4. VIP Guests
  if (guest?.vip) {
    const mode = getTopicMode('VIP guests', 'Human Approval');
    if (mode !== 'Autonomous') {
      return {
        topic: 'VIP guests',
        mode,
        requiresApproval: true,
        escalate: mode === 'Always Escalate',
        escalationReason: mode === 'Always Escalate' ? 'VIP guest request requires manager escalation' : undefined,
      };
    }
  }

  // 5. Late checkout / early check-in
  if (/\b(late check-?out|early check-?in|extend stay)\b/i.test(text)) {
    const mode = getTopicMode('Late checkout / early check-in', 'Human Approval');
    if (mode !== 'Autonomous') {
      return {
        topic: 'Late checkout / early check-in',
        mode,
        requiresApproval: true,
        escalate: mode === 'Always Escalate',
        escalationReason: mode === 'Always Escalate' ? 'Late checkout / early check-in escalation' : undefined,
      };
    }
  }

  // 6. Global Hotel AI Mode override
  if (aiMode === 'Suggestions Only') {
    return {
      topic: 'Global Policy',
      mode: 'Suggestions Only',
      requiresApproval: true,
      escalate: false,
    };
  }
  if (aiMode === 'Approval Required') {
    return {
      topic: 'Global Policy',
      mode: 'Approval Required',
      requiresApproval: true,
      escalate: false,
    };
  }

  // 7. Topic check based on intentType
  if (intentType === 'upsell') {
    const mode = getTopicMode('Upsells', 'Autonomous');
    return { topic: 'Upsells', mode, requiresApproval: mode !== 'Autonomous', escalate: mode === 'Always Escalate' };
  }
  if (intentType === 'housekeeping') {
    const mode = getTopicMode('Housekeeping requests', 'Autonomous');
    return {
      topic: 'Housekeeping requests',
      mode,
      requiresApproval: mode !== 'Autonomous',
      escalate: mode === 'Always Escalate',
    };
  }
  if (intentType === 'maintenance') {
    const mode = getTopicMode('Maintenance reports', 'Autonomous');
    return {
      topic: 'Maintenance reports',
      mode,
      requiresApproval: mode !== 'Autonomous',
      escalate: mode === 'Always Escalate',
    };
  }
  if (intentType === 'pms_availability') {
    const mode = getTopicMode('Availability & pricing', 'Autonomous');
    return {
      topic: 'Availability & pricing',
      mode,
      requiresApproval: mode !== 'Autonomous',
      escalate: mode === 'Always Escalate',
    };
  }

  // General or Hotel Information
  const infoMode = getTopicMode('Hotel information', 'Autonomous');
  if (infoMode !== 'Autonomous') {
    return {
      topic: 'Hotel information',
      mode: infoMode,
      requiresApproval: true,
      escalate: infoMode === 'Always Escalate',
    };
  }

  return {
    topic: 'General questions',
    mode: 'Autonomous',
    requiresApproval: false,
    escalate: false,
  };
}

function resolveGuestEmailAddress(conversation, guest) {
  if (guest?.email) return guest.email;
  if (guest?.tags) {
    try {
      const parsedTags = typeof guest.tags === 'string' ? JSON.parse(guest.tags) : guest.tags;
      if (Array.isArray(parsedTags)) {
        const emailTag = parsedTags.find((t) => typeof t === 'string' && t.includes('@'));
        if (emailTag) return emailTag.trim();
      }
    } catch {}
  }
  if (conversation?.subject && conversation.subject.includes('@')) {
    return conversation.subject.trim();
  }
  if (guest?.id && guest.id.includes('@')) {
    const match = guest.id.match(/[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/);
    if (match) return match[0];
  }
  return null;
}

function dispatchOutboundEmail({ channel, conversation, guest, hotelId, conversationId, text }) {
  if (channel !== 'email') return;
  const toEmail = resolveGuestEmailAddress(conversation, guest);
  if (toEmail) {
    emailService.sendGuestEmail({
      hotelId,
      conversationId,
      toEmail,
      subject: conversation?.subject || 'Message from Hotel Reception',
      text,
      author: 'ai',
      recordMessage: false,
    }).catch((err) => {
      console.warn('[AI Service Outbound Email Warning]:', err.message);
    });
  } else {
    console.warn(`[AI Service] No recipient email found for conversation ${conversationId}, skipping outbound email`);
  }
}

export async function answerGuestInformation(args, database = prisma) {
  const guestVerification = createGuestVerification({ db: database });
  return createHotelInformationAnswerer({
    retrieve: (hotelId, text) => retrieveRelevantKnowledge(hotelId, text, database), generate: generateWithGemini,
    onSources: async sources => {
      if (args.onSources) args.onSources(sources);
      if (!sources.length) return;
      const current = await database.conversation.findFirst({ where: { id: args.conversationId, guest: { hotelId: args.hotelId } } });
      if (!current) return;
      let previous = []; try { previous = JSON.parse(current.knowledgeUsed || '[]'); } catch { /* malformed legacy metadata */ }
      await database.conversation.updateMany({ where: { id: args.conversationId, guest: { hotelId: args.hotelId } }, data: { knowledgeUsed: JSON.stringify([...new Set([...previous, ...sources.map(s => s.name)])].slice(-8).map(name => String(name).slice(0, 200))) } });
    },
    policy: input => evaluateAiPolicy({ ...input, database }),
    reservation: async context => {
      // Never use an unverified CRM reservation or a guest-supplied reservation ID.
      if (!await guestVerification.validBinding(context)) return null;
      const result = unpackMcp(await createPmsMcpClient().callConversationTool(context, 'get_my_reservation', {}));
      if (result.status === 'staff_check' || result.reply_text || result.replyText) return null;
      return result;
    },
    onMissing: async context => {
      await recordKnowledgeGap(database, context);
      // Keep an existing handoff intact; the new inbound question is already visible.
      await database.conversation.updateMany({ where: { id: context.conversationId,
        guest: { hotelId: context.hotelId }, aiStatus: 'ai-handling' }, data: {
        aiStatus: 'escalated', escalation: JSON.stringify({ kind: 'information_missing',
          department: 'Front Office', urgency: 'Normal', raisedAt: getClockTime(),
          reason: 'Knowledge base or verified PMS information could not answer the guest question',
          suggested: context.messageText }),
      } });
    },
  })(args);
}

/**
 * Process inbound guest message, detect intent and trigger automated actions with RAG
 */
export async function processGuestMessageAI({
  messageText,
  conversationId,
  hotelId = null,
  channel = 'whatsapp',
  database = prisma,
  deferEmailDelivery = false,
}) {
  if (!messageText || typeof messageText !== 'string') {
    return null;
  }

  // Load conversation details with guest and reservation
  const conversation = await database.conversation.findFirst({
    where: { id: conversationId },
    include: {
      guest: {
        include: { reservations: true },
      },
    },
  });

  if (!conversation) return null;

  const guest = conversation.guest;
  const guestVerification = createGuestVerification({ db: database });
  let guestName = 'Guest';
  const effectiveHotelId = hotelId || guest?.hotelId;
  if (!effectiveHotelId || (hotelId && guest?.hotelId !== hotelId)) throw new Error('Conversation hotel mismatch');
  const safety = await checkGuestSafety(database, { hotelId: effectiveHotelId, conversationId, messageText, channel });
  if (safety) {
    const safeReply = safety.replyText;
    const policy = await evaluateAiPolicy({ hotelId: effectiveHotelId, messageText, guest, database, strict: deferEmailDelivery });
    const config = await database.aiConfig.findUnique({ where: { hotelId: effectiveHotelId } });
    const requiresApproval = policy.requiresApproval || config?.autoReply === false || conversation.aiStatus !== 'ai-handling';
    const message = requiresApproval ? null : await database.message.create({ data: {
      id: `m-privacy-${crypto.randomUUID()}`, conversationId, author: 'ai', channel, body: safeReply, at: getClockTime(), deliveryStatus: 'pending',
    } });
    if (!requiresApproval && !deferEmailDelivery) dispatchOutboundEmail({ channel, conversation, guest, hotelId: effectiveHotelId, conversationId, text: safeReply });
    return { handled: true, type: safety.code === 'guest_privacy' ? 'privacy' : 'guest_safety', requiresApproval, aiStatus: safety.staffReview || conversation.aiStatus === 'escalated' ? 'escalated' : requiresApproval ? 'human-takeover' : 'ai-handling', message, replyText: safeReply, suggestedReply: safeReply, policy };
  }
  messageText = await resumeServiceTiming(database, { hotelId: effectiveHotelId, conversationId, channel, messageText });
  const maintenance = await maintenanceContext(database, { hotelId: effectiveHotelId, conversationId, channel, messageText });
  const housekeeping = maintenance ? null : await housekeepingContext(database, { hotelId: effectiveHotelId, conversationId, channel, messageText });
  const delivery = maintenance || housekeeping || await deliveryContext(database, { hotelId: effectiveHotelId, conversationId, channel, messageText });
  messageText = delivery?.request || await resolveHousekeepingFollowUp(database, { hotelId: effectiveHotelId, conversationId, channel, messageText });
  // Unverified conversations must not inherit a PMS guest name/room as AI context.
  let room = delivery?.room || extractRoomNumber(messageText, null, null) || 'not provided';
  let deliveryEvidence = '';
  const timeStr = getClockTime();

  let intentPlan = classifyGuestIntent(messageText);
  if (intentPlan.intent === 'conversation.unknown') {
    const history = await database.message.findMany({ where: { conversationId, channel, conversation: { guest: { hotelId: effectiveHotelId } } }, orderBy: { createdAt: 'desc' }, take: 6 });
    if (history[0]?.author === 'guest' && history[0].body === messageText) history.shift();
    intentPlan = classifyGuestIntent(messageText, { history: history.reverse() });
    const verification = database.pmsGuestVerification ? await database.pmsGuestVerification.findUnique({ where: { conversationId } }) : null;
    if (intentPlan.intent === 'conversation.unknown' && verification?.hotelId === effectiveHotelId && !['verified', 'cancelled'].includes(verification.status)) {
      intentPlan = { ...intentPlan, intent: 'stay.verification', action: 'reservation_workflow', needs_clarification: false, intents: [{ intent: 'stay.verification', parent: 'stay.management', action: 'reservation_workflow', entities: {} }] };
    }
  }
  intentPlan = await classifyCatalogueRequest(database, effectiveHotelId, intentPlan, messageText);
  const serviceRequest = await captureReservationRequests(database, { hotelId: effectiveHotelId, conversationId, messageText });
  if (serviceRequest) return serviceRequest;

  const operational = isOperationalIntent(intentPlan);
  const intentReply = async (replyText, { staffReview = false, urgent = false, task, sources = [], intentContext, type = 'intent_clarification' } = {}) => {
    if (staffReview) {
      const changed = await database.conversation.updateMany({ where: { id: conversationId, guest: { hotelId: effectiveHotelId } }, data: {
        aiStatus: 'escalated', escalation: JSON.stringify({ kind: 'guest_intent', urgency: urgent ? 'Urgent' : 'High', department: 'Front Office', reason: `Guest intent: ${intentPlan.intent}`, raisedAt: new Date().toISOString(), suggested: messageText.slice(0, 1000) }),
      } });
      if (changed.count !== 1) throw new Error('Conversation hotel mismatch');
    }
    const policy = await evaluateAiPolicy({ hotelId: effectiveHotelId, messageText, guest, database, strict: deferEmailDelivery });
    const config = database.aiConfig ? await database.aiConfig.findUnique({ where: { hotelId: effectiveHotelId } }) : null;
    // A staffed escalation and a fixed emergency advisory are separate actions.
    const emergencyAdvisory = type === 'guest_emergency' && (await database.hotel.findUnique({ where: { id: effectiveHotelId }, select: { aiMode: true } }))?.aiMode === 'Autonomous';
    const requiresApproval = (policy.requiresApproval && !emergencyAdvisory) || config?.autoReply === false || conversation.aiStatus !== 'ai-handling';
    const message = requiresApproval ? null : await database.message.create({ data: { id: `m-${crypto.randomUUID()}`, conversationId, author: 'ai', channel, body: replyText, knowledge: JSON.stringify(sources.map(s => s.name)), knowledgeReferences: sources, ...(intentContext ? { intentContext } : {}), at: timeStr, deliveryStatus: 'pending' } });
    if (!requiresApproval && !deferEmailDelivery) dispatchOutboundEmail({ channel, conversation, guest, hotelId: effectiveHotelId, conversationId, text: replyText });
    return { handled: true, type, requiresApproval, aiStatus: staffReview ? 'escalated' : requiresApproval ? 'human-takeover' : 'ai-handling', replyText, suggestedReply: replyText, message, task, intentClassification: intentPlan, policy };
  };
  if (intentPlan.action === 'emergency_escalation') return intentReply('If anyone is in immediate danger, contact local emergency services and hotel reception now. Move away from the danger if it is safe to do so. Front Office has been alerted to review your message; this does not confirm that help has been dispatched.', { staffReview: true, urgent: true, type: 'guest_emergency' });
  if (intentPlan.action === 'task_workflow') {
    const outcome = await handleTaskIntent(database, { hotelId: effectiveHotelId, conversationId, channel, messageText }, intentPlan.intents[0]);
    return intentReply(outcome.replyText || outcome.clarification, { staffReview: outcome.staffReview, task: outcome.task, type: 'task_follow_up' });
  }
  if (intentPlan.action === 'reply') return intentReply(intentPlan.intent === 'conversation.thanks' ? 'You are welcome. Let us know if you need anything else during your stay.' : 'Hello! How can I help with your stay?', { type: 'conversation' });


  const urgentTechnical = maintenance && routeTechnicalRequest(messageText).urgent;
  let informationSources = [];
  const information = operational || intentPlan.intents.some(i => ['complaint.service', 'communication.preference'].includes(i.parent)) ? null : await answerGuestInformation({ hotelId: effectiveHotelId, conversationId, messageText, guest, onSources: sources => { informationSources = sources; } }, database);
  if (information) {
    const current = await database.conversation.findUnique({ where: { id: conversationId } });
    const config = await database.aiConfig.findUnique({ where: { hotelId: effectiveHotelId } });
    const requiresApproval = config?.autoReply === false || !['ai-handling', 'escalated'].includes(current?.aiStatus);
    const message = requiresApproval ? null : await database.message.create({ data: {
      id: `m-info-${crypto.randomUUID()}`, conversationId, author: 'ai', channel,
      body: information, knowledge: JSON.stringify(informationSources.map(s => s.name)), knowledgeReferences: informationSources, at: timeStr, deliveryStatus: 'pending',
    } });
    if (!requiresApproval && !deferEmailDelivery) dispatchOutboundEmail({ channel, conversation, guest,
      hotelId: effectiveHotelId, conversationId, text: information });
    return { handled: true, requiresApproval, aiStatus: current?.aiStatus, type: 'hotel_information',
      message, replyText: information, suggestedReply: information, knowledgeUsed: informationSources.map(s => s.name) };
  }

  if (intentPlan.action === 'staff_review') return intentReply('Your request has been passed to Front Office for review. The requested service or change has not yet been confirmed.', { staffReview: true, urgent: intentPlan.intents[0].escalation_policy === 'urgent', type: 'guest_intent_review' });
  if (intentPlan.needs_clarification) {
    await recordKnowledgeGap(database, { hotelId: effectiveHotelId, conversationId, messageText });
    return intentReply(intentPlan.clarification);
  }

  // A department's completion is not the guest's confirmation. Keep later guest
  // messages with Front Office instead of making another task or declaring success.
  const awaiting = await guestReplyNeedsReview(database, effectiveHotelId, conversationId, messageText);
  if (awaiting) return { handled: true, requiresApproval: true, aiStatus: 'escalated', type: 'guest_follow_up',
    suggestedReply: 'Thank you for the update. Our Front Office team will check this with you and the responsible department.',
    replyText: 'Thank you for the update. Our Front Office team will check this with you and the responsible department.',
    escalation: { kind: 'guest_follow_up', reason: 'Guest replied while a department handoff needs Front Office review', urgency: urgentTechnical ? 'Urgent' : 'High', raisedAt: timeStr, suggested: urgentTechnical ? 'Urgent safety report: immediately review and coordinate a safe response with Maintenance.' : 'Review the guest reply and resolve or reopen the original work.' } };

  let operationalSources = [];
  if (operational) {
    let checked;
    try { checked = await operationalKnowledge(database, effectiveHotelId, intentPlan); }
    catch { return intentReply('The hotel service information could not be checked. Front Office needs to review your request.', { staffReview: true }); }
    operationalSources = checked.sources.map(s => ({ id: `entry:${s.id}:v${s.version}`, name: s.title, category: s.category }));
    if (checked.review) return intentReply(checked.reason, { staffReview: true, sources: operationalSources });
    if (checked.clarification) return intentReply(checked.clarification, { sources: operationalSources, intentContext: { kind: 'service_timing', request: messageText } });
    intentPlan = checked.plan;
    if (database.knowledgeChunk && database.knowledgeEntry) {
      try {
        const reference = await retrieveRelevantKnowledge(effectiveHotelId, messageText, database);
        operationalSources.push(...reference.sources);
      } catch { /* Optional supporting documents never override the checked structured workflow. */ }
    }
  }

  const routineDelivery = intentPlan.intents.some(i => i.action === 'create_housekeeping_task') ? { normalized: messageText } : null;
  const maintenanceRequest = intentPlan.intents.some(i => i.action === 'create_maintenance_task');
  const roomRequest = routineDelivery || maintenanceRequest;
  let maintenanceReview = false;
  let linkedRoomReply;
  if (roomRequest) {
    const existing = await database.pmsConversationBinding.findFirst({ where: { hotelId: effectiveHotelId, conversationId } });
    const limitedDelivery = routineDelivery && (basicDelivery(messageText) || housekeepingServiceRequest(messageText) || intentPlan.intents.some(i => i.entities.service_id));
    let binding;
    if (maintenanceRequest) {
      let lookupFailed = false;
      if (roomBindingMethods.includes(existing?.verificationMethod)) {
        try {
          binding = await guestVerification.validBinding({ hotelId: effectiveHotelId, conversationId });
          binding = await verifiedStayRoom({ db: database, hotelId: effectiveHotelId, binding });
          if (!binding) lookupFailed = true;
        }
        catch { lookupFailed = true; }
      }
      const checked = await maintenanceStayDecision({ binding, room: room === 'not provided' ? undefined : room, name: maintenance?.name || delivery?.name,
        lookupFailed, lookup: details => matchDeliveryStay({ db: database, hotelId: effectiveHotelId, ...details }) });
      linkedRoomReply = checked.replyText;
      maintenanceReview = !!checked.staffReview;
      if (checked.room) room = checked.room;
      if (checked.name) guestName = checked.name;
      deliveryEvidence = checked.evidence || (binding ? 'Verified guest; current assigned room checked in PMS.' : '');
    } else {
      if (roomBindingMethods.includes(existing?.verificationMethod)) {
        try {
          binding = await guestVerification.validBinding({ hotelId: effectiveHotelId, conversationId });
          binding = await verifiedStayRoom({ db: database, hotelId: effectiveHotelId, binding });
          if (!binding) linkedRoomReply = deliveryUnavailable;
        }
        catch { linkedRoomReply = deliveryUnavailable; }
        if (binding) {
          const decision = checkinRoomDecision(binding, room);
          linkedRoomReply = decision.replyText;
          if (decision.room) { room = decision.room; deliveryEvidence = 'Verified guest; current assigned room checked in PMS.'; }
        }
      }
      if (limitedDelivery && !binding && !linkedRoomReply) {
        const checked = await matchDeliveryStay({ db: database, hotelId: effectiveHotelId, room: room === 'not provided' ? undefined : room, name: delivery?.name });
        linkedRoomReply = housekeeping && checked.replyText === deliveryDetailsQuestion ? housekeepingDetailsQuestion : checked.replyText;
        if (checked.evidence) { room = checked.room; guestName = checked.name; deliveryEvidence = checked.evidence; }
      }
      const recognitionConfig = await database.guestMessagingConfig.findUnique({ where: { hotelId: effectiveHotelId } });
      if (!limitedDelivery && recognitionConfig?.welcomeEnabled && !roomBindingMethods.includes(existing?.verificationMethod)) {
        linkedRoomReply = 'Before arranging a room request, please verify your stay. Reply to your welcome email in the same thread, or reply VERIFY on WhatsApp. Front Office can also confirm your contact.';
      }
    }
  }

  if (process.env.PMS_MCP_URL && process.env.PMS_MCP_CONTEXT_KEY && allowsPmsIntent(intentPlan) && !routineDelivery && !maintenanceRequest && !linkedRoomReply) {
    const verificationContext = { hotelId: effectiveHotelId, conversationId };
    const verifiedBinding = await guestVerification.validBinding(verificationContext);
    if (verifiedBinding) {
      guestName = guest?.name || 'Guest';
      room = ['staff-checkin-code', 'verified-stay-contact'].includes(verifiedBinding.verificationMethod) ? verifiedBinding.currentRoom || 'not provided'
        : extractRoomNumber(messageText, conversation, guest) || 'not provided';
    }
    let verificationResult;
    try { verificationResult = await guestVerification.handle(verificationContext, messageText); }
    catch { verificationResult = { status: 'verification', replyText: verificationHandoffReply, staffReview: true }; }
    const effectiveMessage = verificationResult?.resumeRequest || messageText;
    const since = await guestVerification.historySince(verificationContext);
    const history = verificationResult?.resumeRequest ? [] : await database.message.findMany({ where: { conversationId, ...(since ? { createdAt: { gt: since } } : {}) }, orderBy: { createdAt: 'desc' }, take: 16 });
    const knowledge = verificationResult && !verificationResult.resumeRequest ? { contextText: '', docNames: [] } : await retrieveRelevantKnowledge(effectiveHotelId, effectiveMessage, database);
    const result = verificationResult && !verificationResult.resumeRequest ? verificationResult : await runPmsAiTools({ hotelId: effectiveHotelId, conversationId, messageText: effectiveMessage,
      history: history.reverse(), knowledge: knowledge.contextText || '', verification: guestVerification,
      executeQuote: (args, execute) => guardedQuote(database, effectiveHotelId, conversationId, args, execute) });
    if (result) {
      const handoff = await savePmsHandoff(database, { hotelId: effectiveHotelId, conversationId, raisedAt: timeStr }, result);
      const hotel = await database.hotel.findUnique({ where: { id: effectiveHotelId } });
      const config = await database.aiConfig.findUnique({ where: { hotelId: effectiveHotelId } });
      const policy = result.status === 'verification' ? { requiresApproval: false } : await evaluateAiPolicy({ hotelId: effectiveHotelId, messageText: effectiveMessage, guest, database, strict: deferEmailDelivery, intentType: result.status?.startsWith('booking_') ? 'pms_availability' : result.catalogueProducts || result.offerId ? 'upsell' : undefined });
      const requiresApproval = policy.requiresApproval || hotel?.aiMode !== 'Autonomous' || config?.autoReply === false || conversation.aiStatus !== 'ai-handling';
      if (result.catalogueProducts) {
        const prepared = await prepareCatalogueReply(database, { hotelId: effectiveHotelId, conversationId, products: result.catalogueProducts, automatic: !requiresApproval });
        Object.assign(result, prepared);
        await database.conversation.update({ where: { id: conversationId }, data: { upsellIdeas: JSON.stringify(prepared.upsellIdeas || []) } });
      }
      if (result.offerId && !requiresApproval) {
        result.messageId = `m-${crypto.randomUUID()}`;
        if (!await reserveQuoteDelivery(database, effectiveHotelId, conversationId, result.offerId, result.messageId)) result.replyText = 'This offer has already been sent. Please review the previous quote or contact Front Office.';
      }
      const message = requiresApproval ? null : await database.message.create({ data: {
        id: result.messageId || `m-${crypto.randomUUID()}`, conversationId, author: 'ai', channel, body: result.replyText,
        at: timeStr, deliveryStatus: 'pending', knowledge: JSON.stringify(knowledge.docNames || []),
      } });
      if (!requiresApproval && !deferEmailDelivery) dispatchOutboundEmail({ channel, conversation, guest,
        hotelId: effectiveHotelId, conversationId, text: result.replyText });
      // The handoff is already saved above. Do not set result.escalation here:
      // provider processors interpret that field as suppressing the guest acknowledgment.
      return { handled: true, requiresApproval, aiStatus: handoff ? 'escalated' : requiresApproval ? 'human-takeover' : 'ai-handling',
        type: 'pms_tool', message, replyText: result.replyText, suggestedReply: result.replyText,
        knowledgeUsed: knowledge.docNames || [], upsellIdeas: result.upsellIdeas || [] };
    }
  }

  if (roomRequest) {
    const replyText = linkedRoomReply || (routineDelivery && !deliveryEvidence ? await housekeepingRoomQuestion(database, effectiveHotelId, room) : null);
    if (replyText) {
      const urgent = maintenanceRequest && routeTechnicalRequest(messageText).urgent;
      if (urgent) maintenanceReview = true;
      if (maintenanceReview) await saveMaintenanceReview(database, { hotelId: effectiveHotelId, conversationId, messageText, urgent });
      const policy = await evaluateAiPolicy({ hotelId: effectiveHotelId, messageText, guest, intentType: routineDelivery ? 'housekeeping' : 'maintenance', database, strict: deferEmailDelivery });
      const requiresApproval = policy.requiresApproval || conversation.aiStatus !== 'ai-handling';
      const message = requiresApproval ? null : await database.message.create({ data: { id: `m-${crypto.randomUUID()}`, conversationId, author: 'ai', channel, body: replyText, at: timeStr, deliveryStatus: 'pending' } });
      if (!requiresApproval && !deferEmailDelivery) dispatchOutboundEmail({ channel, conversation, guest, hotelId: effectiveHotelId, conversationId, text: replyText });
      return { handled: true, type: maintenanceRequest ? 'maintenance_clarification' : 'housekeeping_clarification', requiresApproval, aiStatus: maintenanceReview ? 'escalated' : requiresApproval ? 'human-takeover' : 'ai-handling', replyText, suggestedReply: replyText, message };
    }
  }

  const detectedUpsells = [];
  if (operational) {
    if (intentPlan.intents.some(i => i.entities.service_config?.required_fields.includes('reservation_id'))) {
      const verified = await guestVerification.validBinding({ hotelId: effectiveHotelId, conversationId });
      if (!verified?.reservationId) return intentReply('Front Office needs to verify your stay before arranging this service.', { staffReview: true });
    }
    const policy = await evaluateAiPolicy({ database, strict: deferEmailDelivery, hotelId: effectiveHotelId, messageText, guest, intentType: maintenanceRequest ? 'maintenance' : 'housekeeping' });
    let created;
    try {
      created = await createIntentTasks(database, { hotelId: effectiveHotelId, conversationId, messageText, channel, room, guestName, evidence: deliveryEvidence, knowledgeSources: operationalSources }, intentPlan);
    } catch (error) {
      if (error.code === 'GUEST_TASK_LIMIT') await recordSafetyDecision(database, { hotelId: effectiveHotelId, conversationId }, { code: 'repeated_room_requests', staffReview: true });
      return intentReply('I could not record the request. Front Office needs to review and help arrange it.', { staffReview: true, type: maintenanceRequest ? 'maintenance' : 'housekeeping' });
    }
    const { tasks, offDuty } = created;
    if (offDuty) await saveMaintenanceReview(database, { hotelId: effectiveHotelId, conversationId, messageText, offDuty: true });
    const summaries = tasks.map(task => {
      if (task.intentCode === 'hk.no_cleaning') return `I have recorded your request not to clean room ${room} on ${task.intentEntities.service_date} for Housekeeping. This records your preference; it does not confirm that the cleaning schedule has already been changed.`;
      if (task.intentEntities?.item === 'heater') return `I have recorded a request for Front Office to check whether a portable heater can be provided for room ${room}. Availability and delivery have not yet been confirmed.`;
      if (task.frontOfficeAssist) return `I have recorded your ${task.intentEntities?.item || task.intentEntities?.label} request for room ${room}. Front Office can help while ${task.department} is off duty; the request also remains with ${task.department} until completed.`;
      return `I have recorded a ${task.department === 'Maintenance' ? 'maintenance ' : ''}request for ${task.intentEntities?.item || task.intentEntities?.label} for room ${room} for ${task.department} to review.`;
    });
    const replyText = summaries.join(' ') + (tasks.some(t => t.intentEntities?.requested_time_text) ? ' The requested timing has been noted but is not yet confirmed.' : '');
    const requiresApproval = policy.requiresApproval || conversation.aiStatus !== 'ai-handling';
    const message = requiresApproval ? null : await database.message.create({ data: { id: `m-${crypto.randomUUID()}`, conversationId, author: 'ai', channel, body: replyText, knowledge: JSON.stringify(operationalSources.map(s => s.name)), knowledgeReferences: operationalSources, at: timeStr, deliveryStatus: 'pending' } });
    if (!requiresApproval && !deferEmailDelivery) dispatchOutboundEmail({ channel, conversation, guest, hotelId: effectiveHotelId, conversationId, text: replyText });
    return { handled: true, requiresApproval, aiStatus: offDuty || policy.escalate ? 'escalated' : requiresApproval ? 'human-takeover' : 'ai-handling',
      type: tasks.length > 1 ? 'multiple_requests' : maintenanceRequest ? 'maintenance' : 'housekeeping', task: tasks[0], tasks,
      message, replyText, suggestedReply: replyText, policy, knowledgeUsed: operationalSources.map(s => s.name), upsellIdeas: [], intentClassification: { ...intentPlan, guest_context: { verified: deliveryEvidence.startsWith('Verified guest'), room } } };
  }

  // 4. Check for Room Availability & Pre-Arrival Booking Inquiry
  const isAvailabilityInquiry = intentPlan.action === 'booking_workflow';
  if (isAvailabilityInquiry) {
    const policy = await evaluateAiPolicy({ database, strict: deferEmailDelivery,
      hotelId: effectiveHotelId,
      messageText,
      guest,
      intentType: 'pms_availability',
    });

    const aiReplyBody = 'I cannot confirm live room availability or a booking price right now. Please provide your check-in/check-out dates, adult count and children’s ages so Front Office can check. Do not send card details.';

    if (policy.requiresApproval) {
      return {
        handled: true,
        requiresApproval: true,
        aiStatus: policy.escalate ? 'escalated' : 'human-takeover',
        type: 'pms_availability',
        replyText: aiReplyBody,
        suggestedReply: aiReplyBody,
        upsellIdeas: detectedUpsells,
        policy,
        escalation: policy.escalate ? {
          reason: policy.escalationReason || 'Policy escalation',
          urgency: policy.topic === 'Safety issues' ? 'Urgent' : 'High',
          raisedAt: timeStr,
          suggested: aiReplyBody,
        } : null,
      };
    }

    const aiMsg = await database.message.create({
      data: {
        id: `m-${crypto.randomUUID()}`,
        conversationId,
        author: 'ai',
        channel,
        body: aiReplyBody,
        at: timeStr,
        confidence: 0.99,
      },
    });

    if (!deferEmailDelivery) dispatchOutboundEmail({
      channel,
      conversation,
      guest,
      hotelId: effectiveHotelId,
      conversationId,
      text: aiReplyBody,
    });

    return {
      handled: true,
      requiresApproval: false,
      aiStatus: 'ai-handling',
      type: 'pms_availability',
      message: aiMsg,
      replyText: aiReplyBody,
      suggestedReply: aiReplyBody,
      upsellIdeas: detectedUpsells,
      policy,
    };
  }

  // Every remaining factual reply uses the same grounded answerer and missing-knowledge path.
  let sources = [];
  const answer = await answerGuestInformation({ hotelId: effectiveHotelId, conversationId, messageText, guest,
    forceInformation: true, onSources: rows => { sources = rows; } }, database);
  const result = await intentReply(answer || 'Front Office needs to review this question before we can answer it.', { type: 'knowledge_rag', sources });
  const current = await database.conversation.findFirst({ where: { id: conversationId, guest: { hotelId: effectiveHotelId } } });
  if (current?.aiStatus === 'escalated') result.aiStatus = 'escalated';
  return { ...result, knowledgeUsed: sources.map(s => s.name) };
}
