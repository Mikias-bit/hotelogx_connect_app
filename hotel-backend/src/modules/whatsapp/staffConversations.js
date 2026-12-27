import { createHash, randomUUID } from 'node:crypto';

const departments = { housekeeping: 'Housekeeping', maintenance: 'Maintenance' };
const contactDepartments = { ...departments, 'front-office': 'Front Office' };
const leadershipId = user => `wa-lead-${hash(`${user.hotelId}:${user.id}:${normalize(user.phone)}`)}`;
export const isLeadershipContact = user => user.whatsapp && /^\d{8,15}$/.test(normalize(user.phone)) && (user.role === 'front-office' || (Object.hasOwn(departments, user.role) && /\b(manager|supervisor|head|lead|leader)\b/i.test(user.title || '')));
const normalize = phone => String(phone || '').replace(/[+\s()-]/g, '');
const hash = value => createHash('sha256').update(value).digest('hex');
const fail = (message, status = 400) => { throw Object.assign(new Error(message), { status }); };
const model = (db, department) => department === 'Housekeeping' ? db.housekeepingWorker : db.maintenanceWorker;
export const staffDepartments = user => {
  if (!user?.hotelId || !['manager', 'front-office', 'housekeeping', 'maintenance'].includes(user.role)) fail('Staff conversation access denied', 403);
  if (user.role === 'manager') return Object.values(contactDepartments);
  return departments[user.role] ? [departments[user.role]] : Object.values(departments);
};
const textOf = message => message.text?.body || message.interactive?.button_reply?.title || message.interactive?.list_reply?.title || message.button?.text || `[${message.type || 'unsupported'} message received]`;

export function createStaffConversations({ db, send, broadcast = () => {}, now = () => new Date() }) {
  const notify = hotelId => broadcast(hotelId, 'whatsapp:updated', { refresh: true });
  async function leadershipRoster(hotelId) {
    const users = await db.user.findMany({ where: { hotelId, whatsapp: true, role: { in: Object.keys(contactDepartments) } }, select: { id: true, hotelId: true, name: true, phone: true, role: true, title: true, whatsapp: true } });
    return users.filter(isLeadershipContact);
  }
  async function ensureLeadership(user) {
    const data = { hotelId: user.hotelId, phone: normalize(user.phone), contact: user.name, role: 'leadership', department: contactDepartments[user.role] };
    return db.waThread.upsert({ where: { id: leadershipId(user) }, create: { id: leadershipId(user), ...data }, update: data });
  }
  const scope = user => ({ hotelId: user.hotelId, department: { in: staffDepartments(user) }, role: user.role === 'manager' ? 'leadership' : { not: 'leadership' } });
  async function workerFor(hotelId, phone, department) {
    if (!Object.values(departments).includes(department)) return null;
    const number = normalize(phone);
    return model(db, department).findFirst({ where: { hotelId, phone: { in: [number, `+${number}`] }, active: true, whatsappEnabled: true } });
  }
  async function ensure(worker, department) {
    const phone = normalize(worker.phone), id = `wa-staff-${hash(`${worker.hotelId}:${department}:${phone}`)}`;
    const data = { hotelId: worker.hotelId, phone, contact: worker.name, role: department === 'Housekeeping' ? 'housekeeping' : 'maintenance', department };
    return db.waThread.upsert({ where: { id }, create: { id, ...data }, update: data });
  }
  function windowOpen(thread, worker) {
    const stamp = Math.max(+(thread.lastInboundAt || 0), +(worker?.lastInboundAt || 0));
    return stamp > +now() - 23.5 * 3600000 && stamp <= +now() + 300000;
  }
  async function list(user) {
    const allowed = staffDepartments(user);
    const roster = user.role === 'manager' ? (await leadershipRoster(user.hotelId)).map(worker => ({ worker, department: contactDepartments[worker.role] })) : (await Promise.all(allowed.map(async department => (await model(db, department).findMany({ where: { hotelId: user.hotelId, active: true, whatsappEnabled: true } })).map(worker => ({ worker, department }))))).flat();
    const existing = await db.waThread.findMany({ where: scope(user), select: { id: true, phone: true, department: true, contact: true } });
    for (const { worker, department } of roster) {
      const current = existing.find(t => (user.role === 'manager' ? t.id === leadershipId(worker) : t.id.startsWith('wa-staff-')) && normalize(t.phone) === normalize(worker.phone) && t.department === department);
      if (!current || current.contact !== worker.name) {
        if (user.role === 'manager') await ensureLeadership(worker);
        else await ensure(worker, department);
      }
    }
    const threads = await db.waThread.findMany({ where: scope(user), include: { messages: { orderBy: [{ at: 'desc' }, { createdAt: 'desc' }], take: 100 } }, orderBy: { updatedAt: 'desc' } });
    return threads.filter(thread => user.role !== 'manager' || roster.some(r => leadershipId(r.worker) === thread.id)).map(thread => {
      const entry = roster.find(r => (user.role !== 'manager' || leadershipId(r.worker) === thread.id) && r.department === thread.department && normalize(r.worker.phone) === normalize(thread.phone));
      const replyAllowed = user.role !== 'front-office' && !!entry;
      return { ...thread, activeWorker: !!entry, canReply: replyAllowed && windowOpen(thread, entry.worker),
        replyUnavailableReason: !replyAllowed ? 'Replies are available to this contact’s department manager.' : !windowOpen(thread, entry.worker) ? 'Ask this contact to message the coordination WhatsApp number to reopen replies.' : '',
        messages: thread.messages.reverse().map(({ buttons, ...message }) => {
          let labels = []; try { labels = JSON.parse(buttons || '[]').map(b => ({ label: typeof b === 'string' ? b : b.label || b.title || '' })); } catch {}
          return { ...message, buttons: labels };
        }) };
    });
  }
  async function reply(user, threadId, input) {
    staffDepartments(user);
    if (user.role === 'front-office') fail('Department manager access required to reply', 403);
    const text = typeof input?.message === 'string' ? input.message.trim() : '';
    if (typeof input?.message !== 'string' || !text || text.length > 4096 || !/^[a-zA-Z0-9-]{16,100}$/.test(input.requestId || '')) fail('Enter a message and a valid request ID');
    const thread = await db.waThread.findFirst({ where: { id: threadId, ...scope(user) } });
    if (!thread) fail('Staff conversation not found', 404);
    const worker = user.role === 'manager' ? (await leadershipRoster(user.hotelId)).find(contact => leadershipId(contact) === thread.id) : await workerFor(user.hotelId, thread.phone, thread.department);
    if (!worker) fail('This contact is inactive or is not registered for WhatsApp', 409);
    const id = `wa-reply-${hash(`${user.hotelId}:${thread.id}:${input.requestId}`)}`;
    const previous = await db.waMessage.findUnique({ where: { id } });
    if (previous) {
      if (previous.body !== text || previous.authorId !== user.id) fail('Request ID already used for a different reply', 409);
      return { saved: true, deliveryStatus: previous.deliveryStatus, duplicate: true };
    }
    if (!windowOpen(thread, worker)) fail('This contact must message the coordination WhatsApp number before you can send a free-text reply.', 409);
    try { await db.waMessage.create({ data: { id, hotelId: user.hotelId, threadId, from: 'hotelogx', authorId: user.id, body: text, at: now().toISOString(), deliveryStatus: 'sending' } }); }
    catch (error) { if (error.code === 'P2002') return { saved: true, deliveryStatus: 'sending', duplicate: true }; throw error; }
    let result;
    try { result = await send({ hotelId: user.hotelId, targetType: 'internal', to: thread.phone, text, staffDepartment: thread.department, staffRecordId: id }); }
    catch { result = { success: false, uncertain: true }; }
    await finish(id, result);
    return { saved: true, deliveryStatus: result.success ? 'accepted' : result.uncertain ? 'uncertain' : 'failed' };
  }
  async function begin(options) {
    const department = options.staffDepartment || departments[options.assignmentDepartment];
    if (!department) return null;
    if (options.staffRecordId) return options.staffRecordId;
    const worker = await workerFor(options.hotelId, options.to, department);
    if (!worker) return null;
    const thread = await ensure(worker, department);
    const id = `wa-out-${randomUUID()}`;
    const body = options.text || `Assignment notification (${options.template?.name || 'template'})`;
    await db.waMessage.create({ data: { id, hotelId: worker.hotelId, threadId: thread.id, from: 'hotelogx', body, at: now().toISOString(), deliveryStatus: 'sending', buttons: JSON.stringify((options.buttons || []).map(b => ({ label: typeof b === 'string' ? b : b.title }))) } });
    return id;
  }
  async function finish(id, result) {
    if (!id) return;
    const data = { deliveryStatus: result.success ? 'accepted' : result.uncertain ? 'uncertain' : 'failed', providerMessageId: result.messageId || null,
      deliveryError: result.success ? null : result.uncertain ? 'Delivery could not be confirmed. Check before sending again.' : 'WhatsApp did not accept this message. Check the connection and reply window.' };
    // A fast delivery webhook must not be overwritten by the send acknowledgement.
    const updated = await db.waMessage.updateMany({ where: { id, deliveryStatus: { in: ['sending', 'unknown'] } }, data });
    const message = await db.waMessage.findUnique({ where: { id } });
    if (message) { await db.waThread.update({ where: { id: message.threadId }, data: { updatedAt: now() } }); notify(message.hotelId); }
    return updated;
  }
  async function inbound(integration, message, department) {
    const worker = await workerFor(integration.hotelId, message.from, department);
    if (!worker) return false;
    const thread = await ensure(worker, department);
    const at = new Date(Number(message.timestamp) * 1000);
    if (!Number.isFinite(+at) || +at > +now() + 300000) return false;
    const id = `wa-in-${hash(`${integration.phoneNumberId}:${department}:${message.id}`)}`;
    await db.waMessage.upsert({ where: { id }, create: { id, hotelId: worker.hotelId, threadId: thread.id, from: 'staff', body: textOf(message), at: at.toISOString(), providerMessageId: message.id, deliveryStatus: 'received' }, update: {} });
    await db.waThread.updateMany({ where: { id: thread.id, OR: [{ lastInboundAt: null }, { lastInboundAt: { lt: at } }] }, data: { lastInboundAt: at, updatedAt: now() } });
    await model(db, department).updateMany({ where: { id: worker.id, OR: [{ lastInboundAt: null }, { lastInboundAt: { lt: at } }] }, data: { lastInboundAt: at } });
    notify(worker.hotelId); return true;
  }
  async function chat(integration, message) {
    if (!['internal', 'both'].includes(integration.targetType) || ['interactive', 'button'].includes(message.type) || /^(tasks|housekeeping|maintenance)$/i.test(message.text?.body?.trim() || '')) return false;
    const registered = (await Promise.all(Object.values(departments).map(async department => ({ department, worker: await workerFor(integration.hotelId, message.from, department) })))).filter(x => x.worker);
    if (registered.some(x => x.worker.pendingProblemTaskId || x.worker.pendingProblemRef)) return false;
    const leaders = (await leadershipRoster(integration.hotelId)).filter(user => normalize(user.phone) === normalize(message.from));
    if (leaders.length === 1) {
      // Explicit replies to assignment packets retain their worker workflow.
      const assignmentReply = message.context?.id && await db.waMessage.findFirst({ where: { hotelId: integration.hotelId, providerMessageId: message.context.id, thread: { role: { not: 'leadership' } } } });
      if (!assignmentReply) {
        const thread = await ensureLeadership(leaders[0]);
        const at = new Date(Number(message.timestamp) * 1000);
        if (!Number.isFinite(+at) || +at > +now() + 300000) return false;
        const id = `wa-in-${hash(`${integration.phoneNumberId}:${thread.id}:${message.id}`)}`;
        await db.waMessage.upsert({ where: { id }, create: { id, hotelId: integration.hotelId, threadId: thread.id, from: 'staff', body: textOf(message), at: at.toISOString(), providerMessageId: message.id, deliveryStatus: 'received' }, update: {} });
        await db.waThread.updateMany({ where: { id: thread.id, OR: [{ lastInboundAt: null }, { lastInboundAt: { lt: at } }] }, data: { lastInboundAt: at, updatedAt: now() } });
        notify(integration.hotelId);
        return true;
      }
    }
    if (!registered.length || message.type !== 'text') return false;
    const last = await db.waMessage.findFirst({ where: { hotelId: integration.hotelId, from: 'hotelogx', ...(message.context?.id ? { providerMessageId: message.context.id } : {}), thread: { phone: normalize(message.from), department: { in: registered.map(x => x.department) } } }, include: { thread: true }, orderBy: { createdAt: 'desc' } });
    // Keep initial greetings, assignment navigation and problem-note workflows.
    // Only ordinary replies to a recent manager message bypass the task bot.
    if (!last?.authorId || !['accepted', 'sent', 'delivered', 'read'].includes(last.deliveryStatus) || +new Date(last.at) < +now() - 23.5 * 3600000) return false;
    const selected = registered.find(x => x.department === last.thread.department);
    if (!selected) return false;
    return inbound(integration, message, selected.department);
  }
  async function delivery(integration, event) {
    if (!event.id || !['sent', 'delivered', 'read', 'failed'].includes(event.status)) return;
    const ranks = { accepted: 0, sent: 1, delivered: 2, read: 3 };
    const rows = await db.waMessage.findMany({ where: { hotelId: integration.hotelId, providerMessageId: event.id, from: 'hotelogx' } });
    for (const row of rows) {
      if (['delivered', 'read'].includes(row.deliveryStatus) && event.status === 'failed') continue;
      if (event.status !== 'failed' && (ranks[row.deliveryStatus] ?? -1) > ranks[event.status]) continue;
      await db.waMessage.updateMany({ where: { id: row.id, deliveryStatus: row.deliveryStatus }, data: { deliveryStatus: event.status, deliveryError: event.status === 'failed' ? 'WhatsApp reported that this message could not be delivered.' : null } });
    }
    if (rows.length) notify(integration.hotelId);
  }
  return { list, reply, begin, finish, inbound, chat, delivery };
}
