import { test } from 'node:test';
import assert from 'node:assert/strict';
import { PrismaClient } from '@prisma/client';
import { createReportingRules } from '../modules/reports/reportingRules.js';

test('reporting rules import, audit, concurrency, retry and external-change protection', { skip: process.env.OPERATIONS_DATABASE_TESTS !== 'true', timeout: 180000 }, async () => {
  assert.match(new URL(process.env.DATABASE_URL).searchParams.get('schema') || '', /^operations_test_[a-f0-9]{16}$/);
  const db = new PrismaClient(), hotelId = 'rules-test-a', user = { id: 'rules-manager', hotelId, role: 'manager' };
  const documents = new Map([
    ['rules-engine-a', { generation: '1', document: { hotel_id: 'rules-engine-a', email_routing: { protected: true }, housekeeping_rules: { linen_change_interval_days: 3 }, vip_rules: { min_nights_long_stay: 5, min_balance_long_stay_plus: 7 } } }],
    ['rules-engine-b', { generation: '2', document: { hotel_id: 'rules-engine-b', housekeeping_rules: { linen_change_interval_days: 6 } } }],
  ]);
  let outage = false, lostResponse = false, writes = 0;
  const bucket = {
    read: async id => structuredClone(documents.get(id) || { generation: '0', document: {} }),
    write: async (id, document, generation) => {
      if (outage) throw new Error('Temporary storage failure');
      assert.equal(documents.get(id)?.generation || '0', generation);
      documents.set(id, { generation: String(Number(generation) + 1), document: structuredClone(document) }); writes++;
      if (lostResponse) { lostResponse = false; throw new Error('Lost success response'); }
    },
  };
  const service = createReportingRules({ db, bucket });
  try {
    for (const id of [hotelId, 'rules-test-b']) await db.hotel.create({ data: { id, name: 'Test', legalName: 'Test', address: '', postcode: '', city: '', country: '', phone: '', email: '', website: '', bookingEngine: '', whatsappNumber: '', vatNumber: '', description: '' } });
    await db.user.create({ data: { id: user.id, hotelId, name: 'Test Manager', email: 'rules-manager@test.invalid', role: 'manager' } });
    for (const [id, engineHotelId] of [[hotelId, 'rules-engine-a'], ['rules-test-b', 'rules-engine-b']]) await db.dailyReportSource.create({ data: { hotelId: id, engineHotelId, tokenHash: `token-${id}` } });
    let view = await service.view(user);
    assert.equal(view.rules.longStayNights, 5); assert.equal(view.rules.longStayPlusBalance, 7); assert.equal(writes, 0);
    assert.equal(view.status, 'published'); assert.equal(view.history[0].actor, 'Test Manager');
    const b = await service.view({ ...user, hotelId: 'rules-test-b' });
    assert.equal(b.rules.linenDays, 6);
    const simultaneous = await Promise.allSettled([service.save(user, { version: view.version, rules: { ...view.rules, linenDays: 4 } }), service.save(user, { version: view.version, rules: { ...view.rules, linenDays: 5 } })]);
    assert.equal(simultaneous.filter(r => r.status === 'fulfilled').length, 1);
    view = await service.view(user);
    assert.equal(view.version, 2); assert.equal(view.status, 'published');
    assert.deepEqual(documents.get('rules-engine-a').document.email_routing, { protected: true });
    assert.equal(documents.get('rules-engine-b').document.housekeeping_rules.linen_change_interval_days, 6);
    outage = true;
    view = await service.save(user, { version: view.version, rules: { ...view.rules, linenDays: 7 } });
    assert.equal(view.status, 'retrying'); assert.equal(view.publishedVersion, 2);
    outage = false; await service.flush(); view = await service.view(user);
    assert.equal(view.status, 'published'); assert.equal(view.publishedVersion, 3);
    lostResponse = true;
    view = await service.save(user, { version: view.version, rules: { ...view.rules, linenDays: 8 } });
    assert.equal(view.status, 'retrying'); const before = writes;
    await service.flush(); view = await service.view(user); assert.equal(view.status, 'published'); assert.equal(writes, before);
    documents.get('rules-engine-a').document.housekeeping_rules.linen_change_interval_days = 9;
    view = await service.save(user, { version: view.version, rules: { ...view.rules, linenDays: 10 } });
    assert.equal(view.status, 'conflict'); assert.equal(documents.get('rules-engine-a').document.housekeeping_rules.linen_change_interval_days, 9);
    view = await service.save(user, { version: view.version }, true);
    assert.equal(view.rules.linenDays, 9); assert.equal(view.status, 'published');
    assert.equal(view.history[0].action, 'reimport'); assert.equal(view.history.length, 6);
    assert.equal(await db.reportTask.count({ where: { hotelId } }), 0, 'rule changes never create or modify daily work');
    assert.equal(JSON.stringify(view).includes('email_routing'), false, 'unrelated bucket configuration never reaches the browser');
  } finally { await db.$disconnect(); }
});
