import { test } from 'node:test';
import assert from 'node:assert/strict';
import { PrismaClient } from '@prisma/client';
import { createStaffConversations, staffDepartments } from '../modules/whatsapp/staffConversations.js';

test('staff conversation access requires a hotel and an operational role', () => {
  for (const user of [null, { role: 'manager' }, { hotelId: 'x', role: 'guest' }]) assert.throws(() => staffDepartments(user), /denied/);
  assert.deepEqual(staffDepartments({ hotelId: 'x', role: 'housekeeping' }), ['Housekeeping']);
  assert.deepEqual(staffDepartments({ hotelId: 'x', role: 'maintenance' }), ['Maintenance']);
});

test('staff conversations persist scoped replies, prevent repeat sends and track delivery', { skip: process.env.OPERATIONS_DATABASE_TESTS !== 'true', timeout: 180000 }, async () => {
  assert.match(new URL(process.env.DATABASE_URL).searchParams.get('schema') || '', /^operations_test_[a-f0-9]{16}$/);
  const db = new PrismaClient(), sent = [], notifications = [];
  const now = new Date(), hotelId = 'staff-test-a', user = { hotelId, id: 'manager-test', role: 'manager' };
  let outcome = { success: true, messageId: 'test-provider-outbound' };
  const service = createStaffConversations({ db, now: () => now, send: async payload => { sent.push(payload); return outcome; }, broadcast: (...args) => notifications.push(args) });
  const integration = { hotelId, phoneNumberId: 'test-phone', targetType: 'internal' };
  try {
    for (const id of [hotelId, 'staff-test-b']) await db.hotel.create({ data: { id, name: 'Test', legalName: 'Test', address: '', postcode: '', city: '', country: '', phone: '', email: '', website: '', bookingEngine: '', whatsappNumber: '', vatNumber: '', description: '' } });
    const worker = await db.housekeepingWorker.create({ data: { hotelId, name: 'Housekeeping test', phone: '+31612345678', whatsappEnabled: true } });
    await db.maintenanceWorker.create({ data: { hotelId, name: 'Maintenance test', phone: '+31687654321', whatsappEnabled: true } });
    let rows = await service.list(user);
    assert.equal(rows.length, 2);
    const thread = rows.find(row => row.department === 'Housekeeping');
    assert.equal(thread.canReply, false);
    const input = { message: 'Please check room 101', requestId: 'request-00000000001' };
    await assert.rejects(service.reply(user, thread.id, input), /must message/);
    const incoming = { id: 'incoming-test', from: '31612345678', timestamp: String(Math.floor(+now / 1000)), type: 'text', text: { body: 'Hello' } };
    assert.equal(await service.chat(integration, incoming), false, 'initial greetings keep task navigation');
    await service.inbound(integration, incoming, 'Housekeeping');
    await service.inbound(integration, incoming, 'Housekeeping');
    rows = await service.list({ ...user, role: 'housekeeping' });
    assert.equal(rows.length, 1); assert.equal(rows[0].messages.length, 1); assert.equal(rows[0].canReply, true);
    assert.equal((await service.list({ ...user, hotelId: 'staff-test-b' })).length, 0);
    assert.equal((await service.list({ ...user, role: 'front-office' })).every(row => !row.canReply), true);
    await assert.rejects(service.reply({ ...user, role: 'front-office' }, thread.id, input), /manager access/);
    await assert.rejects(service.reply({ ...user, role: 'maintenance' }, thread.id, input), /not found/);
    await assert.rejects(service.reply({ ...user, hotelId: 'staff-test-b' }, thread.id, input), /not found/);
    assert.equal((await service.reply({ ...user, role: 'housekeeping' }, thread.id, input)).deliveryStatus, 'accepted');
    assert.equal((await service.reply(user, thread.id, input)).duplicate, true);
    assert.equal(sent.length, 1);
    await assert.rejects(service.reply(user, thread.id, { ...input, message: 'Different body' }), /different reply/);
    assert.equal(await service.chat(integration, { ...incoming, id: 'worker-answer', text: { body: 'On my way' } }), true);
    assert.equal(await service.chat(integration, { ...incoming, text: { body: 'TASKS' } }), false);
    await db.housekeepingWorker.update({ where: { id: worker.id }, data: { pendingProblemTaskId: 'pending-test' } });
    assert.equal(await service.chat(integration, { ...incoming, text: { body: 'A problem note' } }), false);
    await db.housekeepingWorker.update({ where: { id: worker.id }, data: { pendingProblemTaskId: null } });
    await service.delivery({ ...integration, hotelId: 'staff-test-b' }, { id: outcome.messageId, status: 'read' });
    let outbound = await db.waMessage.findFirst({ where: { providerMessageId: outcome.messageId } });
    assert.equal(outbound.deliveryStatus, 'accepted');
    await service.delivery(integration, { id: outcome.messageId, status: 'read' });
    await service.delivery(integration, { id: outcome.messageId, status: 'sent' });
    await service.delivery(integration, { id: outcome.messageId, status: 'failed' });
    await service.finish(outbound.id, outcome);
    outbound = await db.waMessage.findUnique({ where: { id: outbound.id } });
    assert.equal(outbound.deliveryStatus, 'read');
    outcome = { success: false, uncertain: true };
    assert.equal((await service.reply(user, thread.id, { ...input, requestId: 'request-00000000002' })).deliveryStatus, 'uncertain');
    await service.reply(user, thread.id, { ...input, requestId: 'request-00000000002' });
    assert.equal(sent.length, 2, 'uncertain messages are not automatically resent');
    const packetId = await service.begin({ hotelId, to: worker.phone, staffDepartment: 'Housekeeping', text: 'Assignment', buttons: [{ id: 'secret-signed-action', title: 'Start' }] });
    await service.finish(packetId, { success: false });
    rows = await service.list(user);
    const packet = rows.find(row => row.id === thread.id).messages.find(message => message.id === packetId);
    assert.deepEqual(packet.buttons, [{ label: 'Start' }]); assert.equal(packet.deliveryStatus, 'failed');
    assert(notifications.length > 0);
  } finally { await db.$disconnect(); }
});
