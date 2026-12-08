import { technicalCategories, technicalSettings } from './technicalRouting.js';
import { handoffLock, recordGuestWorkTransfer } from '../operations/guestHandoffs.js';

const fail = (message, status = 400) => { throw Object.assign(new Error(message), { status }); };
export function createTechnicalOperations(db, broadcast = () => {}) {
  function authorize(user, roles) { if (!user?.hotelId || !roles.includes(user.role)) fail('Access denied', 403); }
  async function settings(user, patch, availabilityOnly = false) {
    authorize(user, patch ? (availabilityOnly ? ['manager', 'front-office'] : ['manager']) : ['manager', 'front-office', 'housekeeping']);
    if (patch) {
      const keys = availabilityOnly ? ['housekeepingAvailable'] : technicalCategories;
      if (!Object.keys(patch).length || Object.keys(patch).some(k => !keys.includes(k))) fail('Invalid routing settings');
      for (const [k, v] of Object.entries(patch)) if (k === 'housekeepingAvailable' ? typeof v !== 'boolean' : !['Housekeeping', 'Front Office'].includes(v)) fail('Invalid routing value');
    }
    return db.$transaction(async tx => {
      await handoffLock(tx, user.hotelId);
      const hotel = await tx.hotel.findUnique({ where: { id: user.hotelId }, select: { technicalTaskRouting: true } });
      if (!hotel) fail('Hotel not found', 404);
      const result = { ...technicalSettings(hotel.technicalTaskRouting), ...patch };
      if (patch) await tx.hotel.update({ where: { id: user.hotelId }, data: { technicalTaskRouting: result } });
      return result;
    });
  }
  async function transfer(user, id, input = {}) {
    authorize(user, ['manager', 'front-office', 'housekeeping']);
    if (typeof input.note !== 'string' || !input.note.trim() || input.note.length > 2000) fail('Record the checks performed and what still needs repair');
    const result = await db.$transaction(async tx => {
      await handoffLock(tx, user.hotelId);
      const task = await tx.task.findFirst({ where: { id, hotelId: user.hotelId } });
      if (!task) fail('Task not found', 404);
      if (user.role === 'housekeeping' && task.department !== 'Housekeeping') fail('Access denied', 403);
      if (!technicalCategories.includes(task.technicalCategory) || !['Housekeeping', 'Front Office'].includes(task.department) || ['Completed', 'Cancelled', 'Duplicate'].includes(task.status)) fail('Only open simple technical checks can be transferred', 409);
      if (task.version !== input.version) fail('Task changed. Refresh before continuing.', 409);
      const note = input.note.trim();
      await tx.task.update({ where: { id }, data: { department: 'Maintenance', priority: task.priority === 'Urgent' ? 'Urgent' : 'High', status: 'New', assignee: null, assignedWorkerId: null, assignmentId: null, assignedAt: null, acceptedAt: null, startedAt: null, completedAt: null, version: { increment: 1 }, detail: `${task.detail || ''}\nNeeds Maintenance: ${note}`, trail: { create: { at: new Date().toISOString(), text: `${user.name || user.id} transferred from ${task.department} to Maintenance: ${note}`, via: 'dashboard' } } } });
      await recordGuestWorkTransfer(tx, task, user.id, note);
      return tx.task.findFirst({ where: { id, hotelId: user.hotelId }, include: { trail: true } });
    });
    for (const event of ['tasks:updated', 'maintenance:updated', 'handoffs:updated', 'reports:updated']) broadcast(user.hotelId, event, { refresh: true });
    return result;
  }
  return { settings, transfer };
}
