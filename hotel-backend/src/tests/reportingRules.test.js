import { test } from 'node:test';
import assert from 'node:assert/strict';
import { editableRules, mergeReportingRules, validateReportingRules, createReportingRules } from '../modules/reports/reportingRules.js';
import { createReportingRulesBucket } from '../modules/reports/reportingRulesBucket.js';

test('import preserves existing rules and merging changes only supported fields', () => {
  const document = { hotel_id: 'a', accounting: { private: 'kept' }, housekeeping_rules: { linen_change_interval_days: 3, resolve_room_names_with_resources: true },
    vip_rules: { min_nights_long_stay: 5, min_balance_long_stay_plus: 7, benefits: { custom_vip: ['flowers'] } } };
  const rules = editableRules(document, 'a');
  assert.equal(rules.longStayNights, 5); assert.equal(rules.longStayPlusBalance, 7); assert.equal(rules.cleaningDays, 0);
  const changed = mergeReportingRules(document, 'a', { ...rules, linenDays: 4, cleaningDays: 2 });
  assert.deepEqual(changed.accounting, document.accounting);
  assert.equal(changed.housekeeping_rules.resolve_room_names_with_resources, true);
  assert.deepEqual(changed.vip_rules.benefits.custom_vip, ['flowers']);
  assert.equal(document.housekeeping_rules.linen_change_interval_days, 3);
  assert.equal(changed.housekeeping_rules.linen_change_interval_days, 4);
  assert.equal(changed.housekeeping_rules.stayover_clean_interval_days, 2);
  assert.equal(JSON.stringify(rules).includes('private'), false);
  const wrapped = { hotel_id: 'a', rules: document, private: 'unrelated' };
  assert.deepEqual(editableRules(wrapped, 'a'), rules);
  const mapped = { a: document, b: { hotel_id: 'b' } };
  assert.deepEqual(mergeReportingRules(mapped, 'a', rules).b, mapped.b);
  assert.throws(() => editableRules(document, 'b'), /different hotel/);
});

test('unsafe values and unsupported settings are rejected before writes', async () => {
  const rules = editableRules({}, 'a');
  for (const patch of [{ linenDays: 0 }, { linenDays: 1.5 }, { cleaningDays: -1 }, { checkoutHour: 24 }, { honorDnd: 'true' }, { longStayPlusBalance: Infinity }, { vipEnabled: 1 }, { babyKeywords: [''] }, { babyKeywords: Array(31).fill('cot') }, { path: 'gs://another-bucket/file' }]) {
    assert.throws(() => validateReportingRules({ ...rules, ...patch }));
  }
  const service = createReportingRules({ db: {}, bucket: {} });
  for (const user of [{ hotelId: 'a', role: 'front-office' }, { role: 'manager' }, { hotelId: 'a', role: 'housekeeping' }]) {
    await assert.rejects(service.view(user), /manager access/);
    await assert.rejects(service.save(user, { version: 1, rules }), /manager access/);
  }
});

test('bucket adapter fixes the destination and uses generation conditions', async () => {
  const calls = [];
  const bucket = createReportingRulesBucket({ env: { REPORT_RULES_GCS_PREFIX: 'gs://hotel-rules/hotels' }, fetchImpl: async (url, options) => {
    calls.push({ url, options });
    if (url.startsWith('http://metadata.')) return { ok: true, json: async () => ({ access_token: 'test-token' }) };
    if (url.includes('/upload/')) return { ok: true };
    if (url.includes('alt=media')) return { ok: true, text: async () => '{"hotel_id":"a"}' };
    return { ok: true, json: async () => ({ generation: '123', size: '20' }) };
  } });
  const stored = await bucket.read('a');
  await bucket.write('a', stored.document, stored.generation);
  assert(calls.some(c => c.url.includes('hotels%2Fa.json?alt=media&ifGenerationMatch=123')));
  assert(calls.some(c => c.url.includes('uploadType=media&name=hotels%2Fa.json&ifGenerationMatch=123')));
  await assert.rejects(bucket.read('../b'), /Invalid/);
  assert.throws(() => createReportingRulesBucket({ env: { REPORT_RULES_GCS_PREFIX: 'https://untrusted.example' } }), /not configured/);
});
