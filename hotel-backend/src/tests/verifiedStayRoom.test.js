import test from 'node:test';
import assert from 'node:assert/strict';
import { verifiedStayRoom } from '../modules/conversations/verifiedStayRoom.js';

function fixture() {
  const now = new Date('2026-12-08T12:00:00Z');
  const binding = { hotelId: 'h', reservationId: 'stay', customerId: 'customer', verificationMethod: 'email-code', expiresAt: new Date('2026-12-09') };
  const stay = { Id: 'stay', AccountId: 'customer', AccountType: 'Customer', State: 'Started', AssignedResourceId: 'room', ScheduledStartUtc: '2026-12-07', ScheduledEndUtc: '2026-12-10' };
  const resource = { Id: 'room', Name: '405', EnterpriseId: 'enterprise', IsActive: true, Data: { Discriminator: 'Space' } };
  const calls = [];
  const options = { now, hotelId: 'h', binding, decrypt: x => x,
    db: { pmsIntegration: { findUnique: async ({ where }) => { assert.equal(where.hotelId, 'h'); return { provider: 'mews', status: 'connected', propertyId: 'enterprise', baseUrl: 'https://example.test', accessTokenEncrypted: 'a', clientTokenEncrypted: 'c' }; } } },
    clientFactory: () => ({ _post: async (path, token, body) => { calls.push({ path, body }); assert.equal(token, 'a'); return path === '/configuration/get' ? { Enterprise: { Id: 'enterprise' } } : path.includes('reservations') ? { Reservations: [stay] } : { Resources: [resource] }; } }) };
  return { options, binding, stay, resource, calls };
}
test('verified requests retrieve the assigned PMS room without needing a locally synced room', async () => {
  const f = fixture();
  for (const method of ['email-code', 'staff', 'staff-checkin-code', 'verified-stay-contact']) {
    f.binding.verificationMethod = method;
    assert.equal((await verifiedStayRoom(f.options)).currentRoom, '405');
  }
  f.stay.AssignedResourceId = f.resource.Id = 'new-room'; f.resource.Name = '509';
  assert.equal((await verifiedStayRoom(f.options)).currentRoom, '509');
  assert.deepEqual(f.calls.at(-1).body.ResourceIds, ['new-room']);
});
test('expired, cross-hotel, departed, reassigned and inactive rooms never reuse verification room data', async () => {
  for (const change of [f => { f.binding.expiresAt = f.options.now; }, f => { f.binding.hotelId = 'other'; }, f => { f.stay.State = 'Processed'; }, f => { f.stay.State = 'Confirmed'; }, f => { f.stay.AccountId = 'other'; }, f => { f.stay.ActualEndUtc = '2026-12-08'; }, f => { f.resource.EnterpriseId = 'other'; }, f => { f.resource.IsActive = false; }, f => { f.stay.ScheduledEndUtc = '2026-12-08'; }]) {
    const f = fixture(); change(f); assert.equal(await verifiedStayRoom(f.options), null);
  }
  const f = fixture(); f.options.clientFactory = () => ({ _post: async () => { throw new Error('PMS offline'); } });
  await assert.rejects(verifiedStayRoom(f.options), /PMS offline/);
});
