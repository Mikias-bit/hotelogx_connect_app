import { randomUUID } from 'node:crypto';
import { createGuestTask, handoffLock } from '../operations/guestHandoffs.js';
import { departmentAvailable, deliveryRouting, routeTechnicalRequest } from '../tasks/technicalRouting.js';
import { supplyItems, normalizeGuestText } from './guestIntent.js';

const transaction = (db, fn) => db.$transaction ? db.$transaction(fn, { timeout: 30000 }) : fn(db);
export async function createIntentTasks(db, { hotelId, conversationId, messageText, channel, room, guestName, evidence, knowledgeSources = [] }, plan) {
  const hotel = await db.hotel.findUnique({ where: { id: hotelId }, select: { technicalTaskRouting: true, timezone: true } });
  const settings = hotel?.technicalTaskRouting, timezone = hotel?.timezone;
  const prepared = plan.intents.map(intent => {
    const maintenance = intent.action === 'create_maintenance_task';
    const delivery = intent.parent === 'hk.item_request' && intent.entities.item !== 'heater';
    let route = maintenance ? routeTechnicalRequest(intent.text, settings, timezone)
      : delivery ? deliveryRouting(settings, timezone) : { department: intent.entities.item === 'heater' ? 'Front Office' : 'Housekeeping' };
    if (delivery && intent.entities.service_config?.department === 'Front Office') route = { department: 'Front Office' };
    const offDuty = maintenance && !route.frontOfficeAssist && !departmentAvailable('Maintenance', settings, timezone);
    const entities = { ...intent.entities, knowledge_sources: knowledgeSources, requested_timezone: timezone || 'Europe/Brussels' };
    if (intent.intent === 'hk.no_cleaning') {
      const parts = new Intl.DateTimeFormat('en-CA', { timeZone: timezone || 'Europe/Brussels', year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(new Date());
      const get = type => parts.find(p => p.type === type).value;
      const day = new Date(`${get('year')}-${get('month')}-${get('day')}T12:00:00Z`);
      if (entities.requested_date === 'tomorrow') day.setUTCDate(day.getUTCDate() + 1);
      entities.service_date = /^\d{4}-\d{2}-\d{2}$/.test(entities.requested_date || '') ? entities.requested_date : day.toISOString().slice(0, 10);
    }
    const priority = route.priority || (intent.parent === 'hk.cleaning' ? 'High' : 'Normal');
    const due = new Date(Date.now() + (maintenance ? 20 : priority === 'High' ? 15 : 25) * 60000);
    const detail = [`Guest request via ${channel}: "${messageText.trim()}"`, evidence,
      entities.item ? `Item: ${entities.item}. Requested quantity: ${entities.quantity}.` : '',
      entities.requested_time_text || entities.requested_date ? `Requested timing: ${[entities.requested_date, entities.requested_time_text].filter(Boolean).join(' ')} (not a confirmed delivery time).` : '',
      knowledgeSources.length ? `Hotel knowledge references: ${knowledgeSources.map(s => `${s.name} [${s.id}]`).join('; ')}` : '',
      entities.cleaning_instruction === 'skip' ? `Do not clean this room on ${entities.service_date}${entities.requested_date ? ` (${entities.requested_date})` : ''}. Record the guest preference; do not mark a cleaning visit as performed.` : '',
      route.guidance, offDuty ? 'Maintenance is off duty. Front Office must review and coordinate assistance; repair remains with Maintenance.' : ''].filter(Boolean).join('\n');
    return { intent, offDuty, route, data: {
      id: `t-${randomUUID()}`, hotelId, conversationId, room, guest: guestName, department: route.department,
      frontOfficeAssist: !!route.frontOfficeAssist, technicalCategory: maintenance ? route.category : delivery ? 'guest_delivery' : undefined,
      intentCode: intent.intent, intentEntities: entities,
      title: `${maintenance ? 'Inspect ' : ''}${entities.label || entities.item || 'Guest request'}${entities.service_date ? ` on ${entities.service_date}` : ''} — Room ${room}`,
      detail, priority, status: 'New', createdAt: new Date().toISOString(),
      due: offDuty || entities.service_date || entities.requested_time_text || entities.requested_date ? undefined : `${String(due.getHours()).padStart(2, '0')}:${String(due.getMinutes()).padStart(2, '0')}`,
      source: maintenance ? 'AI Detection' : channel === 'whatsapp' ? 'Guest WhatsApp' : channel === 'email' ? 'Guest Email' : 'Guest Chat',
      trail: { create: [{ at: new Date().toISOString(), text: `Guest intent ${intent.intent}: task created for ${route.department}${route.frontOfficeAssist ? '; Front Office can assist after hours' : ''}`, via: 'ai' }] },
    } };
  });
  const tasks = await transaction(db, async tx => {
    await handoffLock(tx, hotelId);
    const conversation = await tx.conversation.findFirst({ where: { id: conversationId, guest: { hotelId } } });
    if (!conversation) throw new Error('Conversation hotel mismatch');
    const rows = [];
    for (const entry of prepared) rows.push(await createGuestTask(tx, { data: entry.data, include: { trail: true } }, 'ai', { limitGuestRequests: true, force: entry.intent.entities.item === 'heater' }));
    const taskIds = [...new Set([...JSON.parse(conversation.taskIds || '[]'), ...rows.map(task => task.id)])];
    await tx.conversation.update({ where: { id: conversationId }, data: { taskIds: JSON.stringify(taskIds), lastAt: new Date().toISOString() } });
    await tx.activityItem.create({ data: { id: `act-${randomUUID()}`, hotelId, at: new Date().toISOString(), kind: 'task', text: `AI created ${rows.length} guest request${rows.length === 1 ? '' : 's'}: ${rows.map(task => task.title).join('; ')}`, meta: `Room ${room}` } });
    return rows;
  });
  return { tasks, offDuty: prepared.some(p => p.offDuty), prepared };
}

// Only this conversation's records are eligible; no text can supply hotel or reservation identity.
export async function handleTaskIntent(db, { hotelId, conversationId, channel, messageText }, intent) {
  const rows = await db.task.findMany({ where: { hotelId, conversationId }, orderBy: { createdAt: 'desc' }, take: 30 });
  const mentioned = supplyItems.filter(([, , pattern]) => pattern.test(normalizeGuestText(messageText)));
  const named = rows.filter(row => mentioned.some(([item, , pattern]) => row.intentEntities?.item === item || pattern.test(row.title)));
  let candidates = mentioned.length ? named : rows.filter(row => row.status !== 'Completed' && Date.now() - +new Date(row.createdAt) < 24 * 3600000);
  if (!mentioned.length && candidates.length > 1) {
    const history = await db.message.findMany({ where: { conversationId, channel, conversation: { guest: { hotelId } } }, orderBy: { createdAt: 'desc' }, take: 6 });
    const lastReply = history.find(m => m.author === 'ai' && m.createdAt && Date.now() - +new Date(m.createdAt) < 30 * 60000);
    const referenced = lastReply ? candidates.filter(row => row.intentEntities?.item && lastReply.body.toLowerCase().includes(row.intentEntities.item)) : [];
    if (referenced.length === 1) candidates = referenced;
  }
  if (candidates.length !== 1) return { clarification: candidates.length ? `Which request do you mean: ${candidates.slice(0, 4).map(t => t.intentEntities?.item || t.title).join(', ')}?` : 'Which earlier request do you mean? I could not match it to a task in this conversation.' };
  const task = candidates[0];
  if (intent.intent === 'task.status') return { replyText: `Your ${task.intentEntities?.item || task.title} request is marked ${task.status.toLowerCase()} with ${task.department}.${task.status === 'Completed' ? ' If it has not been resolved, please tell us.' : ' A completion time has not been confirmed.'}`, task };
  if (intent.intent !== 'task.modify') return { staffReview: true, task, replyText: 'Front Office needs to review the update to your existing request. No new task has been created.' };
  const entities = intent.entities;
  if (!entities.quantity_explicit && !entities.requested_time_text && !entities.requested_date) return { clarification: 'What quantity or requested time should I change on your existing request?' };
  if (entities.quantity_explicit && (!Number.isInteger(entities.quantity) || entities.quantity < 1 || entities.quantity > 9)) return { staffReview: true, replyText: 'Front Office needs to review this quantity before the request can be changed.' };
  if (task.intentCode?.startsWith('hk.') !== true || task.upsellOfferId || task.status !== 'New' || task.assignedWorkerId || task.assignee) return { staffReview: true, task, replyText: 'This request needs staff review before it can be changed. I have not created a duplicate request.' };
  const updated = await transaction(db, async tx => {
    await handoffLock(tx, hotelId);
    const fresh = await tx.task.findFirst({ where: { id: task.id, hotelId, conversationId } });
    if (!fresh || fresh.version !== task.version || fresh.status !== 'New' || fresh.assignee || fresh.assignedWorkerId) return null;
    if (await tx.operationalBlocker.findFirst({ where: { hotelId, workKind: 'task', workId: task.id, resolvedAt: null } })) return null;
    const data = { ...fresh.intentEntities,
      ...(entities.quantity_explicit ? { quantity: entities.quantity, quantity_explicit: true } : {}),
      ...(entities.requested_time_text ? { requested_time: entities.requested_time, requested_time_text: entities.requested_time_text } : {}),
      ...(entities.requested_date ? { requested_date: entities.requested_date } : {}) };
    const note = `Guest updated request: quantity ${data.quantity}; requested time ${[data.requested_date, data.requested_time_text].filter(Boolean).join(' ') || 'not specified'}.`;
    const changed = await tx.task.updateMany({ where: { id: task.id, hotelId, conversationId, version: fresh.version }, data: { intentEntities: data, detail: `${fresh.detail || ''}\n${note}`, version: { increment: 1 } } });
    if (!changed.count) return null;
    await tx.taskTrail.create({ data: { taskId: task.id, at: new Date().toISOString(), text: note, via: 'ai' } });
    return { ...fresh, intentEntities: data, version: fresh.version + 1 };
  });
  return updated ? { task: updated, replyText: `I updated your existing ${updated.intentEntities.item} request to ${updated.intentEntities.quantity}${updated.intentEntities.requested_time_text ? `, ${updated.intentEntities.requested_time_text}. The requested timing is subject to the team's availability` : ''}.` }
    : { staffReview: true, replyText: 'The task changed while I was checking it. Front Office needs to review your update; no duplicate was created.' };
}
