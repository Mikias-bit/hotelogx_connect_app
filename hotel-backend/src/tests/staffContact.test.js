import { test } from 'node:test';
import assert from 'node:assert/strict';
import { updateStaffContact } from '../modules/users/staffContact.js';

test('only managers can save valid contact details for their own hotel', async () => {
  const writes = [], actor = { hotelId: 'a', role: 'manager' }, input = { title: 'Housekeeping Supervisor', phone: '+31 612345678', whatsapp: true };
  const db = { user: { findFirst: async ({ where }) => where.hotelId === 'a' && where.id === 'u' ? { id: 'u' } : null, findMany: async () => [], updateMany: async args => writes.push(args) } };
  await assert.rejects(updateStaffContact(db, { ...actor, role: 'housekeeping' }, 'u', input), /manager access/);
  await assert.rejects(updateStaffContact(db, { ...actor, hotelId: 'b' }, 'u', input), /not found/);
  for (const change of [{ title: '' }, { phone: 'bad' }, { phone: '' }, { whatsapp: 'true' }]) await assert.rejects(updateStaffContact(db, actor, 'u', { ...input, ...change }));
  const saved = await updateStaffContact(db, actor, 'u', input);
  assert.equal(saved.phone, '+31612345678'); assert.equal(writes.length, 1);
  assert.deepEqual(writes[0].where, { id: 'u', hotelId: 'a' });
  db.user.findMany = async () => [{ phone: '+31 612345678' }];
  await assert.rejects(updateStaffContact(db, actor, 'u', input), /already assigned/);
  assert.equal(writes.length, 1);
});
