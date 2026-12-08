import test from 'node:test';
import assert from 'node:assert/strict';
import { basicDelivery, deliveryDetails, deliveryContext, deliveryDetailsQuestion, deliveryNoMatch, deliveryUnavailable, matchDeliveryStay } from '../modules/conversations/deliveryStayCheck.js';

const now = new Date('2026-12-08T12:00:00Z');
const row = (author, body) => ({ author, body, createdAt: new Date(+now - 1000), deliveryStatus: 'sent' });
test('basic delivery stays separate from purchases, booking changes and room access', () => {
  assert(basicDelivery('Can I have an extra pilow for room 405?'));
  for (const text of ['Buy a pillow', 'Need pillows and my bill', 'Need a towel and unlock my room', 'Please change my booking and bring towels']) assert.equal(basicDelivery(text), false);
});

test('extracts room and full reservation name without using a displayed sender name', () => {
  assert.deepEqual(deliveryDetails('Need towels for room 405 under John Smith'), { room: '405', name: 'John Smith' });
  for (const answer of ['405, John Smith', 'John Smith, room 405', 'Room 405, my name is John Smith']) {
    assert.deepEqual(deliveryDetails(answer, true), { room: '405', name: 'John Smith' });
  }
  assert.equal(deliveryDetails('405 Smith', true).name, undefined);
});

test('resumes a delivery across room then name answers within the same recent thread', async () => {
  const history = [row('ai', deliveryDetailsQuestion), row('guest', '405'), row('ai', deliveryDetailsQuestion), row('guest', 'Please send two towels after 6pm')];
  const db = { message: { findMany: async ({ where }) => {
    assert.deepEqual(where, { conversationId: 'c', channel: 'whatsapp', conversation: { guest: { hotelId: 'h' } } });
    return history;
  } } };
  const context = await deliveryContext(db, { hotelId: 'h', conversationId: 'c', channel: 'whatsapp', messageText: 'John Smith' }, +now);
  assert.deepEqual(context, { request: 'Please send two towels after 6pm', room: '405', name: 'John Smith' });
  history[0].deliveryStatus = 'failed';
  assert.equal(await deliveryContext(db, { hotelId: 'h', conversationId: 'c', channel: 'whatsapp', messageText: 'John Smith' }, +now), null);
  history[0] = row('staff', deliveryDetailsQuestion);
  assert.equal(await deliveryContext(db, { hotelId: 'h', conversationId: 'c', channel: 'whatsapp', messageText: 'John Smith' }, +now), null);
  history[0] = { ...row('ai', deliveryDetailsQuestion), createdAt: new Date(+now - 31 * 60000) };
  assert.equal(await deliveryContext(db, { hotelId: 'h', conversationId: 'c', channel: 'whatsapp', messageText: 'John Smith' }, +now), null);
});

function fixture() {
  const integration = { provider: 'mews', status: 'connected', propertyId: 'enterprise-a', baseUrl: 'https://api.mews.com', accessTokenEncrypted: 'access', clientTokenEncrypted: 'client' };
  const resource = { Id: 'resource-a', Name: '405', EnterpriseId: 'enterprise-a', IsActive: true, Data: { Discriminator: 'Space' } };
  const stay = { Id: 'stay-a', AccountType: 'Customer', AccountId: 'customer-a', AssignedResourceId: 'resource-a', State: 'Started', ScheduledStartUtc: '2026-12-07T14:00:00Z', ScheduledEndUtc: '2026-12-09T11:00:00Z' };
  const customer = { Id: 'customer-a', FirstName: 'John', LastName: 'Smith' };
  const calls = [];
  const responses = {
    '/configuration/get': { Enterprise: { Id: 'enterprise-a' } },
    '/resources/getAll': { Resources: [resource] },
    '/reservations/getAll/2023-06-06': { Reservations: [stay] },
    '/customers/getAll': { Customers: [customer] },
  };
  const options = { hotelId: 'hotel-a', room: '405', name: 'john smith', now, decrypt: x => x,
    db: { pmsIntegration: { findUnique: async ({ where }) => { assert.equal(where.hotelId, 'hotel-a'); return integration; } } },
    clientFactory: () => ({ _post: async (path, token, body) => { assert.equal(token, 'access'); calls.push({ path, body }); return responses[path]; } }),
  };
  return { options, integration, resource, stay, customer, responses, calls };
}

test('live room/name match grants delivery evidence only, without needing a local room record', async () => {
  const f = fixture();
  const result = await matchDeliveryStay(f.options);
  assert.equal(result.room, '405');
  assert.match(result.evidence, /sender not verified/);
  assert.equal(result.reservationId, undefined);
  for (const call of f.calls.slice(1)) assert.deepEqual(call.body.EnterpriseIds, ['enterprise-a']);
  assert.deepEqual(f.calls[2].body.AssignedResourceIds, ['resource-a']);
  // The fake database exposes no identity-binding writes: none can have occurred.
});

test('wrong names, departed or future stays, changed rooms and other hotels do not match', async () => {
  for (const change of [
    f => { f.options.name = 'Jane Doe'; },
    f => { f.stay.State = 'Processed'; },
    f => { f.stay.ActualEndUtc = '2026-12-08T10:00:00Z'; },
    f => { f.stay.ScheduledStartUtc = '2026-12-09T10:00:00Z'; },
    f => { f.stay.ScheduledEndUtc = '2026-12-08T10:00:00Z'; },
    f => { f.stay.AssignedResourceId = 'resource-other'; },
    f => { f.resource.EnterpriseId = 'enterprise-other'; },
    f => { f.responses['/reservations/getAll/2023-06-06'].Reservations.push({ ...f.stay, Id: 'ambiguous-stay' }); },
  ]) {
    const f = fixture(); change(f);
    assert.deepEqual(await matchDeliveryStay(f.options), { replyText: deliveryNoMatch });
  }
});

test('PMS failures are reported as unavailable, never as a nonexistent room or a match', async () => {
  for (const change of [
    f => { f.integration.status = 'disconnected'; },
    f => { f.responses['/configuration/get'].Enterprise.Id = 'another-hotel'; },
    f => { f.responses['/resources/getAll'] = {}; },
    f => { f.options.clientFactory = () => ({ _post: async () => { throw new Error('Private provider error'); } }); },
    f => { f.responses['/resources/getAll'].Cursor = 'repeating-cursor'; },
  ]) {
    const f = fixture(); change(f);
    assert.deepEqual(await matchDeliveryStay(f.options), { replyText: deliveryUnavailable });
  }
  assert.deepEqual(await matchDeliveryStay({}), { replyText: deliveryDetailsQuestion });
});

test('pagination is completed before deciding whether a room match is unique', async () => {
  const f = fixture();
  const original = f.options.clientFactory()._post;
  f.options.clientFactory = () => ({ _post: async (path, token, body) => {
    if (path === '/resources/getAll' && !body.Limitation.Cursor) return { Resources: [], Cursor: 'next' };
    return original(path, token, body);
  } });
  assert.equal((await matchDeliveryStay(f.options)).room, '405');
});
