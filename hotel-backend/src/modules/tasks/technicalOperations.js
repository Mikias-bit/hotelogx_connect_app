import { technicalCategories, technicalSettings, scheduledDepartments } from './technicalRouting.js';
import { handoffLock, recordGuestWorkTransfer } from '../operations/guestHandoffs.js';

const fail = (message, status = 400) => { throw Object.assign(new Error(message), { status }); };
export function createTechnicalOperations(db, broadcast = () => {}) {
  function authorize(user, roles) { if (!user?.hotelId || !roles.includes(user.role)) fail('Access denied', 403); }
  async function settings(user, patch) {
    authorize(user, patch ? ['manager'] : ['manager', 'front-office', 'housekeeping']);
    if (patch) {
      const keys = [...technicalCategories, 'departmentHours'];
      if (!Object.keys(patch).length || Object.keys(patch).some(k => !keys.includes(k))) fail('Invalid routing settings');
      for (const [key, value] of Object.entries(patch)) {
        if (key !== 'departmentHours') {
          if (!['Housekeeping', 'Maintenance', 'Front Office'].includes(value)) fail('Invalid routing value');
          continue;
        }
        if (!value || typeof value !== 'object' || Array.isArray(value) || Object.keys(value).some(d => !scheduledDepartments.includes(d))) fail('Invalid department settings');
        for (const entry of Object.values(value)) {
          if (!entry || Object.keys(entry).some(k => !['enabled', 'start', 'end', 'days'].includes(k)) || typeof entry.enabled !== 'boolean' || !/^([01]\d|2[0-3]):[0-5]\d$/.test(entry.start) || !/^([01]\d|2[0-3]):[0-5]\d$/.test(entry.end) || !Array.isArray(entry.days) || !entry.days.length || new Set(entry.days).size !== entry.days.length || entry.days.some(day => !Number.isInteger(day) || day < 0 || day > 6)) fail('Enter valid department hours and working days');
        }
      }
    }
    return db.$transaction(async tx => {
      await handoffLock(tx, user.hotelId);
      const hotel = await tx.hotel.findUnique({ where: { id: user.hotelId }, select: { technicalTaskRouting: true } });
      if (!hotel) fail('Hotel not found', 404);
      const current = technicalSettings(hotel.technicalTaskRouting);
      const result = { ...current, ...patch, departmentHours: { ...current.departmentHours, ...patch?.departmentHours } };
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
      await tx.task.update({ where: { id }, data: { department: 'Maintenance', frontOfficeAssist: false, priority: task.priority === 'Urgent' ? 'Urgent' : 'High', status: 'New', assignee: null, assignedWorkerId: null, assignmentId: null, assignedAt: null, acceptedAt: null, startedAt: null, completedAt: null, version: { increment: 1 }, detail: `${task.detail || ''}\nNeeds Maintenance: ${note}`, trail: { create: { at: new Date().toISOString(), text: `${user.name || user.id} transferred from ${task.department} to Maintenance: ${note}`, via: 'dashboard' } } } });
      await recordGuestWorkTransfer(tx, task, user.id, note);
      return tx.task.findFirst({ where: { id, hotelId: user.hotelId }, include: { trail: true } });
    });
    for (const event of ['tasks:updated', 'maintenance:updated', 'handoffs:updated', 'reports:updated']) broadcast(user.hotelId, event, { refresh: true });
    return result;
  }
  return { settings, transfer };
}
