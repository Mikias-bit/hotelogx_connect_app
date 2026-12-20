import { classifyGuestIntent } from './guestIntent.js';
import { housekeepingDelivery } from './housekeepingIntent.js';
import { MewsClient } from '../pms/mewsClient.js';
import { decryptToken } from '../../utils/tokenCrypto.js';

export const deliveryDetailsQuestion = 'For this delivery, please tell me your room number and the full name on the reservation.';
export const deliveryUnavailable = 'I cannot verify your room right now. Please contact Front Office so they can check and arrange your delivery.';
export const deliveryNoMatch = 'I could not confirm those details for this delivery. Please contact Front Office so they can check and arrange it.';
export const housekeepingDetailsQuestion = 'For this housekeeping request, please tell me your room number and the full name on the reservation.';
export const housekeepingServiceRequest = text => { const plan = classifyGuestIntent(text); return !plan.needs_clarification && plan.intents.some(i => i.parent === 'hk.cleaning'); };
export function housekeepingContext(db, context) {
  const plan = classifyGuestIntent(context.messageText);
  if (!housekeepingServiceRequest(context.messageText) && plan.intent !== 'conversation.unknown') return null;
  return deliveryContext(db, context, Date.now(), { isRequest: housekeepingServiceRequest, questionText: housekeepingDetailsQuestion });
}
const cleanName = name => String(name || '').normalize('NFKC').toLocaleLowerCase().replace(/[’]/g, "'").replace(/\s+/g, ' ').trim();
export const basicDelivery = text => !!housekeepingDelivery(text) && !/\b(key|access|unlock|charge|payment|card|bill|folio|cancel|change|booking details|reservation details)\b/i.test(text);

export function deliveryDetails(text, answer = false) {
  const roomMatch = /\broom(?:\s+number)?\s*(?:is\s*)?#?\s*([\d]{1,5}[a-z]?)\b/i.exec(text)
    || /\b(\d{1,5}[a-z]?)\s+room\b/i.exec(text)
    || /\b(?:staying|checked in)\s+(?:in|at)\s+(?:room\s+)?(\d{1,5}[a-z]?)\b/i.exec(text)
    || (answer ? /^\s*#?(\d{1,5}[a-z]?)\b/i.exec(text) : null);
  const room = roomMatch?.[1];
  const explicit = /(?:\b(?:reservation|booking)\s+(?:is\s+)?(?:under|name(?:\s+is)?)|\bunder(?:\s+the\s+name(?:\s+of)?)?|\b(?:my\s+)?name\s+is)\s*[:,-]?\s*(.+)$/i.exec(text);
  let name = explicit?.[1];
  if (!name && answer) name = roomMatch ? text.replace(roomMatch[0], '') : text;
  name = name?.replace(/\broom(?:\s+number)?\s*(?:is\s*)?#?\s*\d{1,5}[a-z]?\b/ig, '').replace(/^[\s,.:;-]+|[\s,.:;-]+$/g, '');
  name = name?.replace(/\s+/g, ' ').trim();
  if (!name || name.length > 120 || !/^[\p{L}\p{M} '\u2019-]+$/u.test(name) || name.trim().split(/\s+/).length < 2) name = undefined;
  return { room, name };
}

// Reconstruct only an uninterrupted recent delivery clarification, never a general identity binding.
export async function deliveryContext(db, { hotelId, conversationId, channel, messageText }, now = Date.now(), { isRequest = basicDelivery, questionText = deliveryDetailsQuestion } = {}) {
  if (!hotelId || !conversationId || !channel) return null;
  if (isRequest(messageText)) return { request: messageText, ...deliveryDetails(messageText) };
  const answer = deliveryDetails(messageText, true);
  if ((!answer.room && !answer.name) || /\b(cancel|change|refund|bill|payment|key|unlock)\b/i.test(messageText)) return null;
  const history = await db.message.findMany({ where: { conversationId, channel, conversation: { guest: { hotelId } } }, orderBy: { createdAt: 'desc' }, take: 9 });
  const rows = [...history];
  if (rows[0]?.author === 'guest' && rows[0].body.trim() === messageText.trim()) rows.shift();
  const details = { ...answer };
  const recent = row => row?.createdAt && now - +new Date(row.createdAt) >= 0 && now - +new Date(row.createdAt) < 30 * 60000;
  for (let i = 0; i < 4; i++) {
    const question = rows.shift(), previous = rows.shift();
    if (question?.author !== 'ai' || question.body !== questionText || ['failed', 'uncertain'].includes(question.deliveryStatus)
      || previous?.author !== 'guest' || !recent(question) || !recent(previous)) return null;
    const original = isRequest(previous.body);
    const earlier = deliveryDetails(previous.body, !original);
    details.room ||= earlier.room; details.name ||= earlier.name;
    if (original) return { request: previous.body, ...details };
  }
  return null;
}

export async function matchDeliveryStay({ db, hotelId, room, name, now = new Date(), clientFactory = options => new MewsClient(options), decrypt = decryptToken }) {
  if (!room || !name) return { replyText: deliveryDetailsQuestion };
  try {
    const integration = await db.pmsIntegration.findUnique({ where: { hotelId } });
    if (integration?.provider !== 'mews' || integration.status !== 'connected' || !integration.propertyId || !integration.baseUrl) throw new Error('PMS unavailable');
    const accessToken = decrypt(integration.accessTokenEncrypted), clientToken = decrypt(integration.clientTokenEncrypted) || process.env.MEWS_CLIENT_TOKEN;
    if (!accessToken || !clientToken) throw new Error('PMS unavailable');
    const client = clientFactory({ clientToken, baseUrl: integration.baseUrl });
    const post = (path, body) => client._post(path, accessToken, body);
    const configuration = await post('/configuration/get', {});
    if (configuration.Enterprise?.Id !== integration.propertyId) throw new Error('Enterprise mismatch');
    async function all(path, body, key) {
      const rows = [], seen = new Set(); let cursor;
      for (let page = 0; page < 20; page++) {
        const data = await post(path, { ...body, Limitation: { Count: 100, ...(cursor ? { Cursor: cursor } : {}) } });
        if (!Array.isArray(data[key])) throw new Error('Incomplete PMS response');
        rows.push(...data[key]);
        if (!data.Cursor) return rows;
        if (seen.has(data.Cursor)) throw new Error('Incomplete PMS pagination');
        seen.add(data.Cursor); cursor = data.Cursor;
      }
      throw new Error('PMS result too large');
    }
    const resources = (await all('/resources/getAll', { EnterpriseIds: [integration.propertyId], Names: [room], Extent: { Resources: true } }, 'Resources'))
      .filter(r => r.EnterpriseId === integration.propertyId && r.IsActive && r.Data?.Discriminator === 'Space' && !r.DeletedUtc && String(r.Name).toLowerCase() === room.toLowerCase());
    if (resources.length !== 1) return { replyText: deliveryNoMatch };
    const resource = resources[0];
    const stays = (await all('/reservations/getAll/2023-06-06', { EnterpriseIds: [integration.propertyId], AssignedResourceIds: [resource.Id], States: ['Started'] }, 'Reservations'))
      .filter(r => r.State === 'Started' && r.AssignedResourceId === resource.Id && r.AccountType === 'Customer' && r.AccountId
        && (!r.EnterpriseId || r.EnterpriseId === integration.propertyId) && !r.ActualEndUtc
        && new Date(r.ScheduledEndUtc) > now && new Date(r.ActualStartUtc || r.ScheduledStartUtc) <= now);
    if (!stays.length || stays.length > 20) return { replyText: deliveryNoMatch };
    const customers = await all('/customers/getAll', { EnterpriseIds: [integration.propertyId], CustomerIds: [...new Set(stays.map(r => r.AccountId))] }, 'Customers');
    const matched = stays.filter(stay => customers.some(c => c.Id === stay.AccountId && (!c.EnterpriseId || c.EnterpriseId === integration.propertyId)
      && cleanName([c.FirstName, c.LastName].filter(Boolean).join(' ')) === cleanName(name)));
    if (matched.length !== 1) return { replyText: deliveryNoMatch };
    // No contact, reservation binding, or guest profile is created or modified.
    return { room: resource.Name, name, evidence: 'Name and room matched in PMS for this delivery only; sender not verified.' };
  } catch { return { replyText: deliveryUnavailable }; }
}
