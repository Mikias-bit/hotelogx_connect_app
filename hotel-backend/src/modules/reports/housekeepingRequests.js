import { assertUnblocked } from '../operations/blockers.js';
import { guestWorkStatusChanged, handoffLock } from '../operations/guestHandoffs.js';
import { failOperation } from './reportOperations.js';

export function createHousekeepingRequests({ db, button, notify, now, publish, preflight }) {
  const ref = task => `${task.id}~${task.version}`;
  function card(worker, task) {
    const action = task.status === 'Assigned' ? 'accept' : task.status === 'Accepted' ? 'start' : 'done';
    return { text: `Housekeeping request\n${task.room ? `Room ${task.room}` : 'General'}: ${task.title}\nPriority: ${task.priority}\n${task.detail || ''}\nStatus: ${task.status}`.slice(0, 1000),
      buttons: [button(worker, task.assignmentId, ref(task), action, { accept: 'Accept', start: 'Start', done: 'Completed' }[action])] };
  }
  async function packet(worker) {
    const rows = await db.task.findMany({ where: { hotelId: worker.hotelId, department: 'Housekeeping', assignedWorkerId: worker.id, assignmentId: { not: null }, status: { in: ['Assigned', 'Accepted', 'In Progress'] } }, orderBy: { assignedAt: 'asc' } });
    for (const task of rows) {
      try { await assertUnblocked(db, worker.hotelId, 'task', [task.id]); }
      catch (error) { if (error.status === 409) continue; throw error; }
      if (task.upsellOfferId && !task.room) continue;
      return card(worker, task);
    }
    return null;
  }
  async function assign(user, id, { workerId, version, requestKey }) {
    if (!user.hotelId || !['manager', 'housekeeping'].includes(user.role)) failOperation('Housekeeping manager access required', 403);
    if (typeof workerId !== 'string' || !Number.isInteger(version) || typeof requestKey !== 'string' || !/^[a-zA-Z0-9-]{16,100}$/.test(requestKey)) failOperation('Select a registered worker and refresh the task before assigning');
    const saved = await db.$transaction(async tx => {
      await handoffLock(tx, user.hotelId);
      const replay = await tx.housekeepingAssignment.findUnique({ where: { hotelId_requestKey: { hotelId: user.hotelId, requestKey } } });
      if (replay) {
        if (replay.workerId !== workerId || JSON.stringify(replay.taskIds) !== JSON.stringify([id])) failOperation('Request ID reused for different work', 409);
        return { assignment: replay, replay: true };
      }
      const worker = await tx.housekeepingWorker.findFirst({ where: { id: workerId, hotelId: user.hotelId, active: true, whatsappEnabled: true } });
      if (!worker) failOperation('Select an active WhatsApp-enabled housekeeping worker');
      if (!await tx.whatsAppIntegration.findFirst({ where: { hotelId: user.hotelId, status: 'connected', targetType: { in: ['internal', 'both'] } } })) failOperation('Connect the hotel internal WhatsApp number first', 409);
      preflight(worker);
      const task = await tx.task.findFirst({ where: { id, hotelId: user.hotelId, department: 'Housekeeping' } });
      if (!task) failOperation('Housekeeping request not found', 404);
      if (task.version !== version || ['In Progress', 'Completed'].includes(task.status)) failOperation('Task changed or is already started/completed. Refresh first.', 409);
      if (task.upsellOfferId && !task.room) failOperation('Assign a reservation room before assigning preparation', 409);
      await assertUnblocked(tx, user.hotelId, 'task', [id]);
      const assignment = await tx.housekeepingAssignment.create({ data: { hotelId: user.hotelId, workerId, taskIds: [id], requestKey, createdBy: user.id } });
      const updated = await tx.task.update({ where: { id, version }, data: { assignedWorkerId: workerId, assignee: worker.name, assignmentId: assignment.id,
        status: 'Assigned', assignedAt: now(), acceptedAt: null, startedAt: null, completedAt: null, version: { increment: 1 },
        trail: { create: { at: now().toISOString(), via: 'dashboard', text: `Assigned to ${worker.name}` } } }, include: { trail: true } });
      return { assignment, task: updated, worker };
    });
    const assignment = saved.replay ? saved.assignment : await notify(saved.assignment, saved.worker, () => card(saved.worker, saved.task));
    const task = saved.task || await db.task.findFirst({ where: { id, hotelId: user.hotelId }, include: { trail: true } });
    publish(user.hotelId);
    return { task, assignment };
  }
  async function act(worker, action) {
    // Report-task actions continue through the existing daily-plan workflow.
    if (action.taskId.startsWith('rt-') || action.taskId === 'all') return false;
    await db.$transaction(async tx => {
      await handoffLock(tx, worker.hotelId);
      if (!await tx.housekeepingWorker.findFirst({ where: { id: worker.id, hotelId: worker.hotelId, phone: worker.phone, active: true, whatsappEnabled: true } })) failOperation('Worker changed; request current work', 409);
      const task = await tx.task.findFirst({ where: { id: action.taskId, hotelId: worker.hotelId, department: 'Housekeeping', assignedWorkerId: worker.id, assignmentId: action.assignmentId } });
      if (!task || action.ref !== ref(task)) failOperation('This assignment has changed. Reply TASKS for current work.', 409);
      const transitions = { accept: ['Assigned', 'Accepted', 'acceptedAt'], start: ['Accepted', 'In Progress', 'startedAt'], done: ['In Progress', 'Completed', 'completedAt'] };
      const transition = transitions[action.action];
      if (!transition || task.status !== transition[0]) failOperation('Refresh your tasks before continuing', 409);
      if (task.upsellOfferId && !task.room) failOperation('A reservation room is required', 409);
      await assertUnblocked(tx, worker.hotelId, 'task', [task.id]);
      await tx.task.update({ where: { id: task.id, version: task.version }, data: { status: transition[1], [transition[2]]: now(), version: { increment: 1 },
        trail: { create: { at: now().toISOString(), via: 'whatsapp', text: `${transition[1]} by ${worker.name}` } } } });
      await guestWorkStatusChanged(tx, 'task', task, transition[1], worker.id);
      if (action.action === 'accept') await tx.housekeepingAssignment.updateMany({ where: { id: action.assignmentId, hotelId: worker.hotelId, workerId: worker.id }, data: { deliveryStatus: 'accepted', lastError: null } });
    });
    return true;
  }
  return { assign, packet, act };
}
