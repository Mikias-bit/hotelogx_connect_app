import { isDeepStrictEqual } from 'node:util';

const fail = (message, status = 400) => { throw Object.assign(new Error(message), { status }); };
const pick = (value, key, fallback) => Object.hasOwn(value, key) ? value[key] : fallback;
const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const defaults = {
  linenDays: 3, cleaningDays: 0, honorDnd: true, checkoutHour: 11,
  sofaMinGuests: 3, babyKeywords: [], sofaKeywords: ['sofa bed', 'sofabed', 'sofa-bed'],
  vipEnabled: true, longStayNights: 7, longStayPlusBalance: 500, repeatGuestEnabled: true,
  longStayBenefits: ['welcome card'], longStayPlusBenefits: ['voucher', 'welcome card'], repeatGuestBenefits: ['voucher'],
};
export function validateReportingRules(input) {
  if (!object(input) || Object.keys(input).some(key => !Object.hasOwn(defaults, key)) || Object.keys(defaults).some(key => !Object.hasOwn(input, key))) fail('Provide all supported reporting rules');
  const result = structuredClone(input);
  for (const [key, min, max] of [['linenDays', 1, 30], ['cleaningDays', 0, 30], ['checkoutHour', 0, 23], ['sofaMinGuests', 1, 20], ['longStayNights', 1, 365]]) {
    if (!Number.isInteger(result[key]) || result[key] < min || result[key] > max) fail(`${key} must be a whole number between ${min} and ${max}`);
  }
  for (const key of ['honorDnd', 'vipEnabled', 'repeatGuestEnabled']) if (typeof result[key] !== 'boolean') fail(`${key} must be enabled or disabled`);
  if (typeof result.longStayPlusBalance !== 'number' || !Number.isFinite(result.longStayPlusBalance) || result.longStayPlusBalance < 0 || result.longStayPlusBalance > 10000000) fail('VIP balance threshold must be between 0 and 10000000');
  for (const key of ['babyKeywords', 'sofaKeywords', 'longStayBenefits', 'longStayPlusBenefits', 'repeatGuestBenefits']) {
    if (!Array.isArray(result[key]) || result[key].length > 30 || result[key].some(value => typeof value !== 'string' || !value.trim() || value.length > 200)) fail(`${key} must contain at most 30 nonempty entries, up to 200 characters each`);
    result[key] = [...new Set(result[key].map(value => value.trim()))];
  }
  return result;
}

// Select only this hotel's rules from the three formats supported by the engine.
export function ruleSection(document, engineHotelId) {
  if (!object(document)) fail('The bucket rules are not a JSON object', 409);
  if (object(document[engineHotelId])) return document[engineHotelId];
  if ('rules' in document) {
    if (document.hotel_id !== engineHotelId || !object(document.rules)) fail('Bucket rules belong to a different hotel', 409);
    return document.rules;
  }
  if (document.hotel_id && document.hotel_id !== engineHotelId) fail('Bucket rules belong to a different hotel', 409);
  return document;
}

export function editableRules(document, engineHotelId) {
  const root = ruleSection(document, engineHotelId), h = root.housekeeping_rules || {}, v = root.vip_rules || {}, b = v.benefits || {}, c = root.checkout_time || {};
  if (['housekeeping_rules', 'vip_rules', 'checkout_time'].some(key => Object.hasOwn(root, key) && !object(root[key])) || (Object.hasOwn(v, 'benefits') && !object(v.benefits)) || ![h, v, b, c].every(object)) fail('Existing reporting rules have an unsupported structure', 409);
  return validateReportingRules({
    linenDays: pick(h, 'linen_change_interval_days', defaults.linenDays), cleaningDays: pick(h, 'stayover_clean_interval_days', defaults.cleaningDays),
    honorDnd: pick(h, 'honor_do_not_disturb', defaults.honorDnd), checkoutHour: pick(c, 'standard_checkout_hour', defaults.checkoutHour),
    sofaMinGuests: pick(h, 'sofa_bed_min_guests', defaults.sofaMinGuests), babyKeywords: pick(h, 'baby_bed_keywords', defaults.babyKeywords),
    sofaKeywords: pick(h, 'sofa_bed_keywords', defaults.sofaKeywords), vipEnabled: pick(v, 'enabled', defaults.vipEnabled),
    longStayNights: pick(v, 'min_nights_long_stay', defaults.longStayNights), longStayPlusBalance: pick(v, 'min_balance_long_stay_plus', defaults.longStayPlusBalance),
    repeatGuestEnabled: pick(v, 'repeat_guest_enabled', defaults.repeatGuestEnabled), longStayBenefits: pick(b, 'long_stay', defaults.longStayBenefits),
    longStayPlusBenefits: pick(b, 'long_stay_plus', defaults.longStayPlusBenefits), repeatGuestBenefits: pick(b, 'repeat_guest', defaults.repeatGuestBenefits),
  });
}

export function mergeReportingRules(document, engineHotelId, rules) {
  const result = structuredClone(document), root = ruleSection(result, engineHotelId), r = validateReportingRules(rules);
  if (!Object.keys(document).length) root.hotel_id = engineHotelId;
  root.housekeeping_rules = { ...root.housekeeping_rules, linen_change_interval_days: r.linenDays, stayover_clean_interval_days: r.cleaningDays,
    honor_do_not_disturb: r.honorDnd, sofa_bed_min_guests: r.sofaMinGuests, baby_bed_keywords: r.babyKeywords, sofa_bed_keywords: r.sofaKeywords };
  root.checkout_time = { ...root.checkout_time, standard_checkout_hour: r.checkoutHour };
  root.vip_rules = { ...root.vip_rules, enabled: r.vipEnabled, min_nights_long_stay: r.longStayNights, min_balance_long_stay_plus: r.longStayPlusBalance,
    repeat_guest_enabled: r.repeatGuestEnabled, benefits: { ...root.vip_rules?.benefits, long_stay: r.longStayBenefits, long_stay_plus: r.longStayPlusBenefits, repeat_guest: r.repeatGuestBenefits } };
  return result;
}

export function createReportingRules({ db, bucket }) {
  const manager = user => { if (!user?.hotelId || user.role !== 'manager') fail('Hotel manager access required', 403); };
  const locked = (hotelId, work) => db.$transaction(async tx => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`report-rules:${hotelId}`}, 0))`;
    return work(tx);
  }, { timeout: 60000 });
  async function source(tx, hotelId) {
    const row = await tx.dailyReportSource.findUnique({ where: { hotelId } });
    if (!row?.enabled || !/^[a-zA-Z0-9_-]{1,120}$/.test(row.engineHotelId)) fail('Connect this hotel to the report engine first', 409);
    return row;
  }
  async function view(user) {
    manager(user);
    await locked(user.hotelId, async tx => {
      const link = await source(tx, user.hotelId);
      const current = await tx.reportingRules.findUnique({ where: { hotelId: user.hotelId } });
      if (current) { if (current.engineHotelId !== link.engineHotelId) fail('Reporting hotel mapping changed; contact support before editing rules', 409); return; }
      const stored = await bucket.read(link.engineHotelId), rules = editableRules(stored.document, link.engineHotelId);
      await tx.reportingRules.create({ data: { hotelId: user.hotelId, engineHotelId: link.engineHotelId, rules, publishedRules: rules,
        version: 1, publishedVersion: stored.generation === '0' ? 0 : 1, status: stored.generation === '0' ? 'draft' : 'published', updatedBy: user.id } });
      await tx.reportingRulesHistory.create({ data: { hotelId: user.hotelId, version: 1, rules, actorId: user.id, action: stored.generation === '0' ? 'defaults' : 'import' } });
    });
    return readView(user.hotelId);
  }
  async function readView(hotelId) {
    const [row, history, hotel] = await Promise.all([
      db.reportingRules.findUnique({ where: { hotelId } }),
      db.reportingRulesHistory.findMany({ where: { hotelId }, orderBy: { version: 'desc' }, take: 20 }),
      db.hotel.findUnique({ where: { id: hotelId }, select: { timezone: true, currency: true } }),
    ]);
    const actors = await db.user.findMany({ where: { hotelId, id: { in: history.map(h => h.actorId) } }, select: { id: true, name: true } });
    return { rules: row.rules, version: row.version, publishedVersion: row.publishedVersion, status: row.status, updatedAt: row.updatedAt,
      publishedAt: row.publishedAt, timezone: hotel?.timezone, currency: hotel?.currency,
      history: history.map(({ rules, actorId, ...h }, index) => ({ ...h, actor: actors.find(a => a.id === actorId)?.name || 'Former team member',
        changedFields: Object.keys(rules).filter(key => !history[index + 1] || !isDeepStrictEqual(rules[key], history[index + 1].rules[key])) })) };
  }
  async function save(user, input, reimport = false) {
    manager(user);
    if (!Number.isInteger(input?.version)) fail('Refresh the rules before saving', 409);
    const validated = reimport ? null : validateReportingRules(input.rules);
    await locked(user.hotelId, async tx => {
      const link = await source(tx, user.hotelId), current = await tx.reportingRules.findUnique({ where: { hotelId: user.hotelId } });
      if (!current || current.version !== input.version || current.engineHotelId !== link.engineHotelId) fail('Rules changed. Reload before saving.', 409);
      if (!reimport && current.status === 'conflict') fail('Bucket rules changed. Import the latest bucket version before editing.', 409);
      const stored = reimport ? await bucket.read(link.engineHotelId) : null;
      const rules = reimport ? editableRules(stored.document, link.engineHotelId) : validated;
      const version = current.version + 1;
      const data = reimport ? { rules, publishedRules: rules, version, publishedVersion: stored.generation === '0' ? 0 : version, status: stored.generation === '0' ? 'draft' : 'published', updatedBy: user.id }
        : { rules, version, status: 'pending', updatedBy: user.id };
      await tx.reportingRules.update({ where: { hotelId: user.hotelId }, data });
      await tx.reportingRulesHistory.create({ data: { hotelId: user.hotelId, version, rules, actorId: user.id, action: reimport ? 'reimport' : 'save' } });
    });
    if (!reimport) await publish(user.hotelId);
    return readView(user.hotelId);
  }
  async function publish(hotelId) {
    try {
      await locked(hotelId, async tx => {
        const row = await tx.reportingRules.findUnique({ where: { hotelId } });
        if (!row || !['pending', 'retrying'].includes(row.status)) return;
        const link = await source(tx, hotelId);
        if (row.engineHotelId !== link.engineHotelId) { await tx.reportingRules.update({ where: { hotelId }, data: { status: 'conflict' } }); return; }
        const stored = await bucket.read(link.engineHotelId), external = editableRules(stored.document, link.engineHotelId);
        // A successful upload with a lost response is acknowledged without writing again.
        if (!isDeepStrictEqual(external, row.rules)) {
          if (!isDeepStrictEqual(external, row.publishedRules)) {
            await tx.reportingRules.update({ where: { hotelId }, data: { status: 'conflict' } }); return;
          }
          await bucket.write(link.engineHotelId, mergeReportingRules(stored.document, link.engineHotelId, row.rules), stored.generation);
        } else if (stored.generation === '0') {
          await bucket.write(link.engineHotelId, mergeReportingRules(stored.document, link.engineHotelId, row.rules), '0');
        }
        await tx.reportingRules.update({ where: { hotelId }, data: { publishedRules: row.rules, publishedVersion: row.version, status: 'published', publishedAt: new Date() } });
      });
    } catch (error) {
      await db.reportingRules.updateMany({ where: { hotelId, status: { in: ['pending', 'retrying'] } }, data: { status: [400, 409].includes(error.status) ? 'conflict' : 'retrying' } });
    }
  }
  async function flush() {
    for (const row of await db.reportingRules.findMany({ where: { status: { in: ['pending', 'retrying'] } }, select: { hotelId: true }, take: 100 })) await publish(row.hotelId);
  }
  return { view, save, publish, flush };
}
