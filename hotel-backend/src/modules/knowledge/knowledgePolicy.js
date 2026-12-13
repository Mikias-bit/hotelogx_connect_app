import { extractRequestEntities, supplyItems } from '../conversations/guestIntent.js';
import { createHash } from 'node:crypto';
import { redactSensitiveText } from '../pms/guestToolSafety.js';

export const knowledgeGroups = {
  'Property knowledge': ['Hotel Information', 'Hotel Policies', 'Room amenities and equipment', 'Hotel facilities and service directory'],
  'Guest services': ['Upsells', 'Housekeeping service catalogue', 'Food and beverage', 'Transportation and accessibility', 'Local Recommendations'],
  'Operational intelligence': ['Standard operating procedures', 'Maintenance and troubleshooting', 'Complaint and escalation rules', 'Safety and emergency procedures', 'Lost and found procedures'],
  'Dynamic knowledge': ['Temporary announcements', 'Service disruptions', 'Seasonal information', 'Approved frequently asked questions'],
};
export const categories = Object.values(knowledgeGroups).flat();
export const staffCategories = ['Standard operating procedures', 'Complaint and escalation rules', 'Lost and found procedures'];
const fail = message => { throw Object.assign(new Error(message), { statusCode: 400 }); };
const string = (value, max = 500) => typeof value === 'string' ? value.trim().slice(0, max) : '';
export const normalizeKnowledge = text => String(text || '').normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}\s]/gu, ' ').replace(/\s+/g, ' ').trim();
export function activeKnowledgeWhere(hotelId, now = new Date()) {
  return { hotelId, status: 'approved', AND: [{ OR: [{ validFrom: null }, { validFrom: { lte: now } }] }, { OR: [{ validUntil: null }, { validUntil: { gt: now } }] }] };
}
export function validateEntry(body, user) {
  if (!['service', 'rule', 'article', 'announcement', 'faq'].includes(body.kind)) fail('Choose a supported knowledge type.');
  if (!categories.includes(body.category)) fail('Choose a knowledge category.');
  const title = string(body.title, 160), content = string(body.content, 15000);
  if (!title || !content) fail('Title and content are required.');
  const status = body.status || 'draft';
  if (!['draft', 'approved', 'archived'].includes(status)) fail('Invalid approval status.');
  if (body.audience && !['guest', 'staff'].includes(body.audience)) fail('Invalid audience.');
  const aliases = [...new Set((Array.isArray(body.aliases) ? body.aliases : []).map(a => string(a, 100)).filter(Boolean))].slice(0, 40);
  const date = value => { if (!value) return null; const d = new Date(value); if (!Number.isFinite(+d)) fail('Invalid validity date.'); return d; };
  const validFrom = date(body.validFrom), validUntil = date(body.validUntil);
  if (validFrom && validUntil && validUntil <= validFrom) fail('End must be after start.');
  if (['Temporary announcements', 'Service disruptions', 'Seasonal information'].includes(body.category) && body.kind !== 'announcement') fail('Dynamic operational information must be a dated announcement.');
  if (body.kind === 'announcement' && !validUntil) fail('Temporary announcements need an expiry date.');
  const c = body.config || {}; let config = {};
  if (body.kind === 'service') {
    for (const key of ['requires_task', 'requires_date', 'requires_time', 'requires_confirmation']) if (c[key] !== undefined && typeof c[key] !== 'boolean') fail(`${key} must be a boolean.`);
    const serviceId = string(c.service_id, 80);
    if (!/^[a-z][a-z0-9_]*$/.test(serviceId) || !aliases.length) fail('A service ID and at least one alias are required.');
    if (!['Housekeeping', 'Front Office'].includes(c.department)) fail('Choose Housekeeping or Front Office for a delivery service.');
    const quantity = c.default_quantity ?? 1;
    if (!Number.isInteger(quantity) || quantity < 1 || quantity > 9) fail('Default quantity must be between 1 and 9.');
    const price = c.price == null || c.price === '' ? null : Number(c.price);
    if (price !== null && (!Number.isFinite(price) || price < 0)) fail('Price must be a non-negative number.');
    if (typeof c.complimentary !== 'boolean' || typeof c.available !== 'boolean') fail('Set service availability and complimentary status.');
    if (c.complimentary && price !== 0) fail('Complimentary services must have a price of zero.');
    if (!c.complimentary && (price === null || price <= 0)) fail('Chargeable services require a price greater than zero.');
    const required = Array.isArray(c.required_fields) ? c.required_fields : ['reservation_id', 'room_number'];
    if (required.some(f => !['reservation_id', 'room_number'].includes(f))) fail('Unsupported required field.');
    config = { service_id: serviceId, available: c.available, complimentary: c.complimentary, price,
      currency: string(c.currency || 'EUR', 3).toUpperCase(), department: c.department,
      requires_task: c.requires_task !== false, required_fields: [...new Set(['room_number', ...required])], default_quantity: quantity,
      default_delivery: 'as_soon_as_possible', requires_date: c.requires_date === true, requires_time: c.requires_time === true,
      requires_confirmation: c.requires_confirmation === true };
    if (!/^[A-Z]{3}$/.test(config.currency)) fail('Currency must be a three-letter code.');
  }
  if (body.kind === 'rule') {
    if (!/^(hk|maintenance)\.[a-z_]+$/.test(c.intent || '') || !['staff_review', 'clarify', 'allow'].includes(c.action)) fail('Choose an operational intent and a supported rule action.');
    config = { intent: c.intent, action: c.action, question: string(c.question, 500) };
    if (c.action === 'clarify' && !config.question) fail('A clarification rule requires a guest question.');
  }
  return { kind: body.kind, category: body.category, title, content, aliases, config, status,
    audience: body.kind === 'rule' || staffCategories.includes(body.category) ? 'staff' : body.audience || 'guest', validFrom, validUntil,
    approvedBy: status === 'approved' ? user.id : null, approvedAt: status === 'approved' ? new Date() : null };
}
export async function recordKnowledgeGap(db, { hotelId, conversationId, messageText, category }) {
  if (!db.knowledgeGap || !hotelId || !messageText) return;
  // Avoid storing account/card details, email addresses, phone numbers or room IDs in the manager queue.
  const question = redactSensitiveText(messageText).replace(/\b[\w.+-]+@[\w.-]+\.[a-z]{2,}\b/gi, '[email]').replace(/\b\d{2,}\b/g, '[number]').slice(0, 1000);
  category ||= /\b(tv|television|ac|safe|equipment|thermostat)\b/i.test(question) ? 'Room amenities and equipment' : /\b(towel|duvet|blanket|pillow|umbrella|cleaning)\b/i.test(question) ? 'Housekeeping service catalogue' : /\b(parcel|package|visitor|pets)\b/i.test(question) ? 'Hotel Policies' : 'Hotel Information';
  const fingerprint = createHash('sha256').update(normalizeKnowledge(question)).digest('hex');
  return db.knowledgeGap.upsert({ where: { hotelId_fingerprint: { hotelId, fingerprint } },
    create: { hotelId, fingerprint, question, category, lastConversationId: conversationId || null },
    update: { occurrences: { increment: 1 }, lastConversationId: conversationId || null, status: 'open' } });
}
export async function operationalKnowledge(db, hotelId, plan) {
  if (!db.knowledgeEntry) return { plan, sources: [] };
  const entries = await db.knowledgeEntry.findMany({ where: { ...activeKnowledgeWhere(hotelId), kind: { in: ['service', 'rule'] } } });
  const sources = []; const intents = [];
  for (const original of plan.intents) {
    const intent = { ...original, entities: { ...original.entities } };
    const rules = entries.filter(e => e.kind === 'rule' && [intent.intent, intent.parent].includes(e.config.intent));
    sources.push(...rules);
    if (rules.some(r => r.config.action === 'staff_review')) return { review: true, reason: 'Hotel procedure requires Front Office review.', sources };
    const clarify = rules.find(r => r.config.action === 'clarify');
    if (clarify) return { review: true, reason: clarify.config.question, sources };
    if (intent.parent === 'hk.item_request') {
      const names = [intent.entities.item, ...(intent.entities.alternatives || [])].map(normalizeKnowledge);
      const candidates = entries.filter(e => e.kind === 'service' && e.aliases.some(a => names.includes(normalizeKnowledge(a))
        || supplyItems.some(([item, , pattern]) => names.includes(item) && pattern.test(a))));
      const requestText = ` ${normalizeKnowledge(intent.text)} `;
      const explicit = candidates.filter(e => e.aliases.some(a => requestText.includes(` ${normalizeKnowledge(a)} `)));
      const services = explicit.length ? explicit : candidates;
      if (services.length > 1) return { review: true, reason: 'The service catalogue has more than one matching record. Front Office needs to check.', sources: [...sources, ...services] };
      const service = services[0];
      if (service) {
        sources.push(service);
        const c = service.config;
        if (!c.available || !c.complimentary || c.requires_confirmation || !c.requires_task) return { review: true, reason: !c.available ? 'This service is currently listed as unavailable. Front Office can help with an alternative.' : 'Front Office needs to confirm this service before it can be arranged.', sources };
        intent.entities.service_id = c.service_id;
        intent.entities.service_config = c;
        if (!intent.entities.quantity_explicit) intent.entities.quantity = c.default_quantity;
        if (c.requires_date && !intent.entities.requested_date) return { clarification: 'Which day would you like this service?', sources };
        if (c.requires_time && !intent.entities.requested_time) return { clarification: 'What time would you like this service? Please include AM or PM.', sources };
      }
    }
    intents.push(intent);
  }
  return { plan: { ...plan, intents }, sources };
}

// Hotel aliases can identify a service, but never override safety, cancellation, pricing or follow-up intents.
export async function classifyCatalogueRequest(db, hotelId, plan, text) {
  if (!db.knowledgeEntry || plan.intent !== 'conversation.unknown' || !/\b(need|bring|send|extra|may i have|can i have|could i have|graag|mag ik|kan ik|ik wil)\b/i.test(text)
    || /\b(not|don't|cancel|instead|where|when|status|cost|price|charge|how much|still|and|or)\b/i.test(text)) return plan;
  const normalized = ` ${normalizeKnowledge(text)} `;
  const entries = await db.knowledgeEntry.findMany({ where: { ...activeKnowledgeWhere(hotelId), kind: 'service' } });
  const matches = entries.filter(e => e.aliases.some(a => normalized.includes(` ${normalizeKnowledge(a)} `)));
  if (matches.length !== 1) return plan;
  const service = matches[0];
  return { ...plan, intent: 'hk.item_request', action: 'create_housekeeping_task', needs_clarification: false,
    intents: [{ intent: 'hk.item_request', parent: 'hk.item_request', action: 'create_housekeeping_task', text,
      entities: { ...extractRequestEntities(text, service.aliases[0]), label: service.title } }] };
}

export async function resumeServiceTiming(db, { hotelId, conversationId, channel, messageText }, now = Date.now()) {
  const answer = messageText.trim();
  if (!/^(?:(?:today|tomorrow|tonight|\d{4}-\d{2}-\d{2})(?:\s+(?:at|after|by|around))?\s*)?(?:(?:at|after|by|around)\s*)?(?:\d{1,2}(?::[0-5]\d)?\s*(?:am|pm)?)?[.!]?$/i.test(answer)) return messageText;
  const rows = await db.message.findMany({ where: { conversationId, channel, conversation: { guest: { hotelId } } }, orderBy: { createdAt: 'desc' }, take: 3 });
  if (rows[0]?.author === 'guest' && rows[0].body.trim() === answer) rows.shift();
  const previous = rows[0];
  if (previous?.author !== 'ai' || previous.intentContext?.kind !== 'service_timing' || typeof previous.intentContext.request !== 'string'
    || ['failed', 'uncertain'].includes(previous.deliveryStatus) || !previous.createdAt || now - +new Date(previous.createdAt) < 0 || now - +new Date(previous.createdAt) > 30 * 60000) return messageText;
  const timing = answer.replace(/^(today|tomorrow|tonight|\d{4}-\d{2}-\d{2})\s+(\d)/i, '$1 at $2').replace(/^(\d{1,2}(?::[0-5]\d)?\s*(?:am|pm)?)$/i, 'at $1');
  const entities = extractRequestEntities(timing);
  if (!entities.requested_date && !entities.requested_time) return messageText;
  return `${previous.intentContext.request}. ${timing}`;
}
