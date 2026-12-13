import { activeKnowledgeWhere, normalizeKnowledge } from './knowledgePolicy.js';
const stop = new Set('the and for with what when where which who how why can could would will you your our are was were have has had does did about from this that there please tell want need give know some any much many hotel room time stay available policy rules i is it do a an to of at in me my'.split(' '));
export const knowledgeTerms = text => [...new Set(normalizeKnowledge(text).split(' ').filter(w => (w.length > 2 || ['ac', 'tv', 'ev'].includes(w)) && !stop.has(w)).flatMap(w => w.length > 3 && /[^s]s$/.test(w) ? [w, w.slice(0, -1)] : [w]))].slice(0, 20);
export async function retrieveHotelKnowledge(db, hotelId, queryText) {
  const empty = { chunks: [], sources: [], docNames: [], contextText: '', hotelProfile: null, hasKnowledge: false };
  if (!hotelId || !queryText) return empty;
  const terms = knowledgeTerms(queryText);
  if (!terms.length) return empty;
  const now = new Date();
  const period = activeKnowledgeWhere(hotelId, now).AND;
  const [chunks, entries, hotel] = await Promise.all([
    db.knowledgeChunk.findMany({ where: { hotelId, knowledgeDoc: { hotelId, status: 'indexed', aiReady: true, audience: 'guest', AND: period },
      OR: terms.map(word => ({ content: { contains: word, mode: 'insensitive' } })) }, include: { knowledgeDoc: true }, take: 100, orderBy: { updatedAt: 'desc' } }),
    db.knowledgeEntry.findMany({ where: { ...activeKnowledgeWhere(hotelId, now), audience: 'guest', kind: { not: 'rule' }, OR: terms.flatMap(word => [{ title: { contains: word, mode: 'insensitive' } }, { content: { contains: word, mode: 'insensitive' } }, { aliases: { array_contains: [word] } }]) }, take: 100, orderBy: { updatedAt: 'desc' } }),
    db.hotel.findUnique({ where: { id: hotelId }, select: { name: true, checkIn: true, checkOut: true, phone: true, email: true, website: true, description: true } }),
  ]);
  const score = text => terms.filter(word => normalizeKnowledge(text).includes(word)).length;
  const candidates = [
    ...chunks.map(c => ({ id: `document:${c.knowledgeDocId}:${c.chunkIndex}${c.updatedAt ? ':' + new Date(c.updatedAt).toISOString() : ''}`, name: c.knowledgeDoc.name, category: c.knowledgeDoc.category, content: c.content, score: score(c.content), temporary: false })),
    ...entries.map(e => ({ id: `entry:${e.id}:v${e.version}`, name: e.title, category: e.category,
      content: e.kind === 'service' ? `${e.content}\nService facts: ${JSON.stringify({ available: e.config.available, complimentary: e.config.complimentary, price: e.config.price, currency: e.config.currency })}. Availability is catalogue policy, not a live stock or delivery guarantee.` : e.content,
      score: score([e.title, e.content, ...e.aliases].join(' ')), temporary: e.kind === 'announcement', validUntil: e.validUntil ? new Date(e.validUntil).toISOString() : null })),
  ].filter(e => e.score > 0).sort((a, b) => Number(b.temporary) - Number(a.temporary) || b.score - a.score).slice(0, 6);
  const profile = [];
  if (/check.?in|arrival/i.test(queryText) && hotel?.checkIn) profile.push(`Check-in: ${hotel.checkIn}`);
  if (/check.?out|departure/i.test(queryText) && hotel?.checkOut) profile.push(`Check-out: ${hotel.checkOut}`);
  if (/contact|phone|email|website/i.test(queryText) && hotel) profile.push(...['phone', 'email', 'website'].filter(k => hotel[k]).map(k => `${k}: ${hotel[k]}`));
  if (profile.length) candidates.push({ id: 'hotel-profile', name: 'Hotel profile', category: 'Hotel Information', content: profile.join('\n'), score: 1, temporary: false });
  return { chunks: candidates, sources: candidates.map(({ content, score, ...source }) => source), docNames: [...new Set(candidates.map(c => c.name))], hotelProfile: hotel,
    hasKnowledge: candidates.length > 0,
    contextText: candidates.map(c => `[Source ${c.id}; ${c.name}; ${c.temporary ? `temporary, expires ${c.validUntil}` : c.category}]\n${c.content}`).join('\n\n') };
}
