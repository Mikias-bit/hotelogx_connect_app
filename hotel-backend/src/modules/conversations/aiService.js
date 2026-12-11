import { MAINTENANCE_PATTERNS, isMaintenanceRequest, maintenanceContext, maintenanceStayDecision, saveMaintenanceReview, maintenanceAcknowledgment } from './maintenanceStayCheck.js';
import { checkGuestSafety, recordSafetyDecision, guestSafetyInstructions } from './guestSafety.js';
import { redactSensitiveText } from '../pms/guestToolSafety.js';
import { routeTechnicalRequest, deliveryRouting, departmentAvailable } from '../tasks/technicalRouting.js';
import { roomBindingMethods, verifiedStayRoom } from './verifiedStayRoom.js';
import { basicDelivery, deliveryContext, matchDeliveryStay, deliveryUnavailable } from './deliveryStayCheck.js';
import { createHotelInformationAnswerer } from './hotelInformation.js';
import { createPmsMcpClient } from '../pms/pmsMcpClient.js';
import { unpackMcp } from '../pms/pmsAiTools.js';
import { housekeepingDelivery, housekeepingRoomQuestion, resolveHousekeepingFollowUp } from './housekeepingIntent.js';
import { checkinRoomDecision } from '../pms/guestMessaging.js';
import { captureReservationRequests } from '../pms/reservationRequests.js';
import { prepareCatalogueReply, guardedQuote, reserveQuoteDelivery } from '../upsells/upsellRecommendations.js';
import { createGuestTask, guestReplyNeedsReview } from '../operations/guestHandoffs.js';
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
 * Housekeeping intent keywords map and dictionary
 */
const HOUSEKEEPING_PATTERNS = [
  { regex: /\bheaters?\b/i, item: 'Portable heater availability check', priority: 'Normal', department: 'Front Office' },
  { regex: /\b(towel|towels|bath towel|hand towel|face towel)\b/i, item: 'Fresh towels', priority: 'Normal' },
  { regex: /\b(pillow|pillows|extra pillow|feather pillow)\b/i, item: 'Extra pillows', priority: 'Normal' },
  { regex: /\b(blanket|blankets|duvet|bedsheet|bed sheet|linen)\b/i, item: 'Extra bedding / blanket', priority: 'Normal' },
  { regex: /\b(baby cot|cot|crib|baby bed)\b/i, item: 'Baby cot setup', priority: 'High' },
  { regex: /\b(toiletries|shampoo|conditioner|soap|body wash|shower gel)\b/i, item: 'Toiletries replenishment', priority: 'Normal' },
  { regex: /\b(dental kit|toothbrush|toothpaste|shaving kit|razor)\b/i, item: 'Dental / vanity kit', priority: 'Normal' },
  { regex: /\b(slipper|slippers|bathrobe|robe)\b/i, item: 'Bathrobes & slippers', priority: 'Normal' },
  { regex: /\b(water bottle|bottles of water|drinking water)\b/i, item: 'Complimentary water bottles', priority: 'Normal' },
  { regex: /\b(iron|ironing board|steamer)\b/i, item: 'Iron & ironing board', priority: 'Normal' },
  { regex: /\b(clean|cleaning|clean my room|housekeeping|make up room|service room)\b/i, item: 'Room cleaning service', priority: 'High' },
  { regex: /\b(trash|rubbish|garbage|empty bin|bin)\b/i, item: 'Trash clearance', priority: 'Normal' },
  { regex: /\b(toilet paper|tissue|tissues|napkins)\b/i, item: 'Tissue / toilet roll refill', priority: 'Normal' },
];

/**
 * Format current time as HH:MM
 */
function getClockTime(date = new Date()) {
  return `${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`;
}

/**
 * Calculate due time (minutes added to current time)
 */
function getDueTime(minutesToAdd = 20) {
  const d = new Date(Date.now() + minutesToAdd * 60 * 1000);
  return getClockTime(d);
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
export async function retrieveRelevantKnowledge(hotelId, queryText) {
  if (!hotelId || !queryText) {
    return { chunks: [], docNames: [], contextText: '', hasKnowledge: false };
  }

  try {
    const rawWords = queryText
      .toLowerCase()
      .replace(/[^\w\s]/g, ' ')
      .split(/\s+/)
      .filter((w) => w.length > 2 && !STOPWORDS.has(w));

    // 1. Fetch chunks strictly filtered by hotelId for tenant isolation
    const chunks = await prisma.knowledgeChunk.findMany({
      where: { hotelId },
      include: {
        knowledgeDoc: {
          select: { name: true, category: true },
        },
      },
      take: 50,
    });

    // 2. Fetch baseline hotel profile (check-in, check-out, amenities, contacts)
    const hotel = await prisma.hotel.findUnique({
      where: { id: hotelId },
      select: {
        name: true,
        checkIn: true,
        checkOut: true,
        phone: true,
        email: true,
        website: true,
        description: true,
      },
    }).catch(() => null);

    const scoredChunks = [];
    for (const chunk of chunks) {
      const contentLower = chunk.content.toLowerCase();
      let score = 0;
      for (const word of rawWords) {
        if (contentLower.includes(word)) {
          score += 2;
        }
      }
      if (score > 0) {
        scoredChunks.push({
          ...chunk,
          score,
          docName: chunk.knowledgeDoc?.name || 'Hotel Policy',
        });
      }
    }

    scoredChunks.sort((a, b) => b.score - a.score);
    const topChunks = scoredChunks.slice(0, 3);
    const docNames = [...new Set(topChunks.map((c) => c.docName))];

    let contextText = '';
    if (hotel) {
      contextText += `Hotel Profile Baseline:\n- Hotel: ${hotel.name}\n- Check-in Time: ${hotel.checkIn}\n- Check-out Time: ${hotel.checkOut}\n- Contact Phone: ${hotel.phone}\n- Contact Email: ${hotel.email}\n- Description: ${hotel.description || 'Boutique hotel'}\n\n`;
    }

    if (topChunks.length > 0) {
      contextText += `Relevant Stored Hotel Policy Documents:\n` + topChunks.map((c, i) => `[Source ${i + 1}: ${c.docName}]\n${c.content}`).join('\n\n');
    }

    return {
      chunks: topChunks,
      docNames,
      contextText,
      hotelProfile: hotel,
      hasKnowledge: topChunks.length > 0 || Boolean(hotel),
    };
  } catch (err) {
    console.warn('[RAG Retrieval Warning]:', err.message);
    return { chunks: [], docNames: [], contextText: '', hotelProfile: null, hasKnowledge: false };
  }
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
    retrieve: retrieveRelevantKnowledge, generate: generateWithGemini,
    policy: input => evaluateAiPolicy({ ...input, database }),
    reservation: async context => {
      // Never use an unverified CRM reservation or a guest-supplied reservation ID.
      if (!await guestVerification.validBinding(context)) return null;
      const result = unpackMcp(await createPmsMcpClient().callConversationTool(context, 'get_my_reservation', {}));
      if (result.status === 'staff_check' || result.reply_text || result.replyText) return null;
      return result;
    },
    onMissing: async context => {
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
  const maintenance = await maintenanceContext(database, { hotelId: effectiveHotelId, conversationId, channel, messageText });
  const delivery = maintenance || await deliveryContext(database, { hotelId: effectiveHotelId, conversationId, channel, messageText });
  messageText = delivery?.request || await resolveHousekeepingFollowUp(database, { hotelId: effectiveHotelId, conversationId, channel, messageText });
  // Unverified conversations must not inherit a PMS guest name/room as AI context.
  let room = delivery?.room || extractRoomNumber(messageText, null, null) || 'not provided';
  let deliveryEvidence = '';
  const timeStr = getClockTime();

  const serviceRequest = await captureReservationRequests(database, { hotelId: effectiveHotelId, conversationId, messageText });
  if (serviceRequest) return serviceRequest;

  const urgentTechnical = maintenance && routeTechnicalRequest(messageText).urgent;
  const repairReport = maintenance && (urgentTechnical || /\b(not working|doesn.t work|isn.t working|broken|leak(?:ing)?|clogged|repair|fix|damaged)\b/i.test(messageText));
  const information = repairReport || housekeepingDelivery(messageText) ? null : await answerGuestInformation({ hotelId: effectiveHotelId, conversationId, messageText, guest }, database);
  if (information) {
    const current = await database.conversation.findUnique({ where: { id: conversationId } });
    const config = await database.aiConfig.findUnique({ where: { hotelId: effectiveHotelId } });
    const requiresApproval = config?.autoReply === false || !['ai-handling', 'escalated'].includes(current?.aiStatus);
    const message = requiresApproval ? null : await database.message.create({ data: {
      id: `m-info-${crypto.randomUUID()}`, conversationId, author: 'ai', channel,
      body: information, at: timeStr, deliveryStatus: 'pending',
    } });
    if (!requiresApproval && !deferEmailDelivery) dispatchOutboundEmail({ channel, conversation, guest,
      hotelId: effectiveHotelId, conversationId, text: information });
    return { handled: true, requiresApproval, aiStatus: current?.aiStatus, type: 'hotel_information',
      message, replyText: information, suggestedReply: information };
  }

  // A department's completion is not the guest's confirmation. Keep later guest
  // messages with Front Office instead of making another task or declaring success.
  const awaiting = await guestReplyNeedsReview(database, effectiveHotelId, conversationId, messageText);
  if (awaiting) return { handled: true, requiresApproval: true, aiStatus: 'escalated', type: 'guest_follow_up',
    suggestedReply: 'Thank you for the update. Our Front Office team will check this with you and the responsible department.',
    replyText: 'Thank you for the update. Our Front Office team will check this with you and the responsible department.',
    escalation: { kind: 'guest_follow_up', reason: 'Guest replied while a department handoff needs Front Office review', urgency: urgentTechnical ? 'Urgent' : 'High', raisedAt: timeStr, suggested: urgentTechnical ? 'Urgent safety report: immediately review and coordinate a safe response with Maintenance.' : 'Review the guest reply and resolve or reopen the original work.' } };

  const routineDelivery = housekeepingDelivery(messageText);
  const maintenanceRequest = isMaintenanceRequest(messageText);
  const roomRequest = routineDelivery || maintenanceRequest;
  let maintenanceReview = false;
  let linkedRoomReply;
  if (roomRequest) {
    const existing = await database.pmsConversationBinding.findFirst({ where: { hotelId: effectiveHotelId, conversationId } });
    const limitedDelivery = routineDelivery && basicDelivery(messageText);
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
        if (binding || !limitedDelivery) {
          const decision = checkinRoomDecision(binding, room);
          linkedRoomReply = decision.replyText;
          if (decision.room) { room = decision.room; deliveryEvidence = 'Verified guest; current assigned room checked in PMS.'; }
        }
      }
      if (limitedDelivery && !binding && !linkedRoomReply) {
        const checked = await matchDeliveryStay({ db: database, hotelId: effectiveHotelId, room: room === 'not provided' ? undefined : room, name: delivery?.name });
        linkedRoomReply = checked.replyText;
        if (checked.evidence) { room = checked.room; guestName = checked.name; deliveryEvidence = checked.evidence; }
      }
      const recognitionConfig = await database.guestMessagingConfig.findUnique({ where: { hotelId: effectiveHotelId } });
      if (!limitedDelivery && recognitionConfig?.welcomeEnabled && !roomBindingMethods.includes(existing?.verificationMethod)) {
        linkedRoomReply = 'Before arranging a room request, please verify your stay. Reply to your welcome email in the same thread, or reply VERIFY on WhatsApp. Front Office can also confirm your contact.';
      }
    }
  }

  if (process.env.PMS_MCP_URL && process.env.PMS_MCP_CONTEXT_KEY && !routineDelivery && !maintenanceRequest && !linkedRoomReply) {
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
    const knowledge = verificationResult && !verificationResult.resumeRequest ? { contextText: '', docNames: [] } : await retrieveRelevantKnowledge(effectiveHotelId, effectiveMessage);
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

  // Generic assistance does not manufacture catalogue offers.
  const detectedUpsells = [];

  // 2. Check for Maintenance Intent (Checked first so leaks, broken pipes, AC issues are prioritized over routine housekeeping)
  for (const pattern of MAINTENANCE_PATTERNS) {
    if (maintenanceRequest && pattern.regex.test(messageText)) {
      const policy = await evaluateAiPolicy({ database, strict: deferEmailDelivery,
        hotelId: effectiveHotelId,
        messageText,
        guest,
        intentType: 'maintenance',
      });

      const issueId = `MT-${Date.now().toString().slice(-4)}`;
      const taskId = `t-${crypto.randomUUID()}`;
      const routingHotel = await database.hotel.findUnique({ where: { id: effectiveHotelId }, select: { technicalTaskRouting: true, timezone: true } });
      const routing = routeTechnicalRequest(messageText, routingHotel?.technicalTaskRouting, routingHotel?.timezone);
      const maintenanceUnavailable = routing.department === 'Maintenance' && !routing.frontOfficeAssist && !departmentAvailable('Maintenance', routingHotel?.technicalTaskRouting, routingHotel?.timezone);

      // Route the checked request without promising dispatch or a visit time.
      const task = await createGuestTask(database, {
        data: {
          id: taskId,
          hotelId: effectiveHotelId,
          title: `Inspect ${pattern.issue} — Room ${room}`,
          detail: `Reported by ${guestName} via ${channel}: "${messageText.trim()}"${deliveryEvidence ? `\n${deliveryEvidence}` : ''}\n${routing.guidance}${maintenanceUnavailable ? '\nMaintenance is off duty. Front Office must review and coordinate assistance; repair remains with Maintenance.' : ''}`,
          room,
          guest: guestName,
          department: routing.department,
          frontOfficeAssist: !!routing.frontOfficeAssist,
          technicalCategory: routing.category,
          priority: routing.priority,
          status: 'New',
          createdAt: new Date().toISOString(),
          due: maintenanceUnavailable ? undefined : getDueTime(20),
          source: 'AI Detection',
          conversationId,
          trail: {
            create: [
              {
                at: timeStr,
                text: `Automated AI Task created for ${routing.department} (${issueId})${deliveryEvidence ? ` - ${deliveryEvidence}` : ''}`,
                via: 'ai',
              },
            ],
          },
        },
      }, 'ai', { limitGuestRequests: true }).catch(async error => {
        if (error.code === 'GUEST_TASK_LIMIT') await recordSafetyDecision(database, { hotelId: effectiveHotelId, conversationId }, { code: 'repeated_room_requests', staffReview: true });
        return null;
      });

      if (!task || routing.urgent || maintenanceUnavailable) await saveMaintenanceReview(database, { hotelId: effectiveHotelId, conversationId, messageText, urgent: routing.urgent, offDuty: maintenanceUnavailable });
      const aiReplyBody = routing.frontOfficeAssist && task
        ? `I have recorded your request for room ${room}. Front Office can help while ${routing.department} is off duty; the request also remains with ${routing.department} until completed.`
        : maintenanceAcknowledgment(task, room);

      if (policy.requiresApproval) {
        return {
          handled: true,
          requiresApproval: true,
          aiStatus: !task || routing.urgent || maintenanceUnavailable || policy.escalate ? 'escalated' : 'human-takeover',
          type: 'maintenance',
          task,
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
          confidence: 0.96,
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
        aiStatus: task && !routing.urgent && !maintenanceUnavailable ? 'ai-handling' : 'escalated',
        type: 'maintenance',
        task,
        message: aiMsg,
        replyText: aiReplyBody,
        suggestedReply: aiReplyBody,
        upsellIdeas: detectedUpsells,
        policy,
      };
    }
  }

  // 3. Check for Housekeeping Intent
  for (const pattern of HOUSEKEEPING_PATTERNS) {
    if (pattern.regex.test(routineDelivery?.normalized || messageText)) {
      const policy = await evaluateAiPolicy({ database, strict: deferEmailDelivery,
        hotelId: effectiveHotelId,
        messageText,
        guest,
        intentType: 'housekeeping',
      });

      const routingHotel = await database.hotel.findUnique({ where: { id: effectiveHotelId }, select: { technicalTaskRouting: true, timezone: true } });
      const isDelivery = !['Room cleaning service', 'Baby cot setup', 'Trash clearance'].includes(pattern.item);
      const routing = isDelivery && !pattern.department ? deliveryRouting(routingHotel?.technicalTaskRouting, routingHotel?.timezone) : { department: pattern.department || 'Housekeeping', frontOfficeAssist: false };
      const { department, frontOfficeAssist } = routing;
      const itemTitle = `${pattern.item} — Room ${room}`;
      const taskId = `t-${crypto.randomUUID()}`;
      const dueTime = getDueTime(pattern.priority === 'High' ? 15 : 25);

      // Create Task in Database
      const task = await createGuestTask(database, {
        data: {
          id: taskId,
          hotelId: effectiveHotelId,
          title: itemTitle,
          detail: `Guest request via ${channel}: "${messageText.trim()}"${deliveryEvidence ? `\n${deliveryEvidence}` : ''}`,
          room,
          guest: guestName,
          department,
          frontOfficeAssist,
          ...(isDelivery && !pattern.department ? { technicalCategory: 'guest_delivery' } : {}),
          priority: pattern.priority,
          status: 'New',
          createdAt: new Date().toISOString(),
          due: dueTime,
          source: channel === 'whatsapp' ? 'WhatsApp' : 'Guest Chat',
          conversationId,
          trail: {
            create: [
              {
                at: timeStr,
                text: `Automated AI Task created for ${department}: "${pattern.item}"${deliveryEvidence ? ` - ${deliveryEvidence}` : ''}`,
                via: 'ai',
              },
            ],
          },
        },
        include: { trail: true },
      }, 'ai', { limitGuestRequests: true, force: !!pattern.department }).catch(async (err) => {
        if (err.code === 'GUEST_TASK_LIMIT') {
          await recordSafetyDecision(database, { hotelId: effectiveHotelId, conversationId }, { code: 'repeated_room_requests', staffReview: true });
          return null;
        }
        if (deferEmailDelivery) throw err;
        console.error('[AI Service] Task creation error:', err.message);
        return null;
      });

      if (!task) {
        const replyText = 'I could not record another housekeeping request. Front Office needs to review and help arrange it.';
        return { handled: true, requiresApproval: true, aiStatus: 'escalated', type: 'housekeeping', task: null, replyText, suggestedReply: replyText };
      }

      // Update Conversation taskIds array
      try {
        const existingTaskIds = JSON.parse(conversation.taskIds || '[]');
        if (!existingTaskIds.includes(taskId)) {
          existingTaskIds.push(taskId);
          await database.conversation.update({
            where: { id: conversationId },
            data: {
              taskIds: JSON.stringify(existingTaskIds),
              lastAt: timeStr,
            },
          });
        }
      } catch (e) {
        console.warn('[AI Service] Task IDs update warning:', e.message);
      }

      // Log Activity Feed Item
      await database.activityItem.create({
        data: {
          id: `act-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
          hotelId: effectiveHotelId,
          at: timeStr,
          kind: 'task',
          text: `AI created task for ${department}: "${itemTitle}"`,
          meta: `Room ${room}`,
        },
      }).catch(() => { });

      const aiReplyBody = task && pattern.department === 'Front Office'
        ? `Thank you. I have recorded a request for Front Office to check whether a portable heater can be provided for room ${room}. Availability and delivery have not yet been confirmed.`
        : task
        ? `Thank you. I have recorded your request for ${pattern.item.toLowerCase()} for room ${room} for ${frontOfficeAssist ? 'Front Office to help while Housekeeping is off duty. It also remains with Housekeeping until completed' : department + ' to review'}.`
        : 'I could not record the housekeeping request. Please contact Front Office so they can help arrange it.';

      if (policy.requiresApproval) {
        return {
          handled: true,
          requiresApproval: true,
          aiStatus: policy.escalate ? 'escalated' : 'human-takeover',
          type: 'housekeeping',
          task,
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

      // Save AI Message in Conversation if autonomous
      const aiMsg = await database.message.create({
        data: {
          id: `m-${crypto.randomUUID()}`,
          conversationId,
          author: 'ai',
          channel,
          body: aiReplyBody,
          at: timeStr,
          confidence: 0.98,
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
        type: 'housekeeping',
        task,
        message: aiMsg,
        replyText: aiReplyBody,
        suggestedReply: aiReplyBody,
        upsellIdeas: detectedUpsells,
        policy,
      };
    }
  }

  // 4. Check for Room Availability & Pre-Arrival Booking Inquiry
  const isAvailabilityInquiry = /\b(availability|available room|rooms available|book a room|booking|rates|rate|price|pricing|vacancy|vacant|cost per night)\b/i.test(messageText);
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

  // 5. Hotel Policies, FAQs & General Questions with RAG
  const rag = await retrieveRelevantKnowledge(effectiveHotelId, messageText);
  const hotelName = rag.hotelProfile?.name || 'Hotel Front Desk';
  const policy = await evaluateAiPolicy({ database, strict: deferEmailDelivery,
    hotelId: effectiveHotelId,
    messageText,
    guest,
    intentType: rag.docNames.length > 0 ? 'knowledge_rag' : 'general',
  });

  const ragPrompt = `A hotel guest asked: "${messageText}".
${rag.contextText ? `\nVerified Hotel Information & Stored Policies:\n${rag.contextText}\n` : ''}
Write a polite, accurate, concise 1-3 sentence response directly answering their question based on the verified hotel policies above.
- If asking about check-in, check-out, breakfast, parking, wifi, cancellation, or pets, state the exact hours/details from the policies.
- If the exact answer is not in the documents, give a warm front-desk assistance reply and offer to help.`;

  const ragSystem = `You are the AI Front Desk Assistant for ${hotelName}. Be warm, professional, and strictly accurate to the hotel's policies. Do not invent contradictory policies. Do not use placeholders.`;

  let replyText = await generateWithGemini({
    prompt: ragPrompt,
    systemInstruction: ragSystem,
  });

  if (!replyText) {
    replyText = 'I could not find the information needed to answer your question. Please contact Front Office for assistance.';
  }

  // 6. Persist Knowledge Used in Conversation
  if (rag.docNames.length > 0) {
    try {
      const existingKnowledge = JSON.parse(conversation.knowledgeUsed || '[]');
      const updatedKnowledge = [...new Set([...existingKnowledge, ...rag.docNames])];
      await database.conversation.update({
        where: { id: conversationId },
        data: {
          knowledgeUsed: JSON.stringify(updatedKnowledge),
          lastAt: timeStr,
        },
      });
    } catch (_) { }
  }

  if (policy.requiresApproval) {
    return {
      handled: true,
      requiresApproval: true,
      aiStatus: policy.escalate ? 'escalated' : 'human-takeover',
      type: rag.docNames.length > 0 ? 'knowledge_rag' : 'general',
      replyText,
      suggestedReply: replyText,
      knowledgeUsed: rag.docNames,
      upsellIdeas: detectedUpsells,
      policy,
      escalation: policy.escalate ? {
        reason: policy.escalationReason || 'Policy escalation',
        urgency: policy.topic === 'Safety issues' ? 'Urgent' : 'High',
        raisedAt: timeStr,
        suggested: replyText,
      } : null,
    };
  }

  const aiMsg = await database.message.create({
    data: {
      id: `m-${crypto.randomUUID()}`,
      conversationId,
      author: 'ai',
      channel,
      body: replyText,
      at: timeStr,
      knowledge: JSON.stringify(rag.docNames),
      confidence: rag.docNames.length > 0 ? 0.95 : 0.90,
    },
  });

  if (!deferEmailDelivery) dispatchOutboundEmail({
    channel,
    conversation,
    guest,
    hotelId: effectiveHotelId,
    conversationId,
    text: replyText,
  });

  return {
    handled: true,
    requiresApproval: false,
    aiStatus: 'ai-handling',
    type: rag.docNames.length > 0 ? 'knowledge_rag' : 'general',
    message: aiMsg,
    replyText,
    suggestedReply: replyText,
    knowledgeUsed: rag.docNames,
    upsellIdeas: detectedUpsells,
    policy,
  };
}
