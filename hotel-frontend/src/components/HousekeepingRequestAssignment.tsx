import { useRef, useState } from 'react';
import type { Worker } from '@/lib/useOperations';
import { api } from '@/lib/api';
import { store } from '@/lib/store';
import type { Task } from '@/lib/types';
import { TaskRow } from './TaskRow';
import { Button } from './ui';

export function HousekeepingRequestAssignment({ task, workers }: { task: Task; workers: Worker[] }) {
  const [selected, setSelected] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const pending = useRef<{ signature: string; key: string } | null>(null);
  const blocked = ['In Progress', 'Completed'].includes(task.status) || task.version === undefined || task.stale || task.carryReviewRequired || task.sourceReviewRequired || !!task.blockers?.length;
  async function assign() {
    if (busy || blocked || !selected) return;
    setBusy(true); setError(''); setNotice('');
    try {
      const signature = JSON.stringify([task.id, task.version, selected]);
      if (pending.current?.signature !== signature) pending.current = { signature, key: crypto.randomUUID() };
      const result = await api.assignHousekeepingRequest(task.id, { workerId: selected, version: task.version!, requestKey: pending.current.key });
      if (!result) throw new Error('Assignment could not be saved. Please try again.');
      store.setState(s => ({ ...s, tasks: s.tasks.map(row => row.id === task.id ? { ...row, ...result.task } : row) }));
      setNotice(`Assignment saved. WhatsApp: ${result.assignment.deliveryStatus.replaceAll('_', ' ')}.${result.assignment.lastError ? ` ${result.assignment.lastError}` : ''}`);
      pending.current = null;
      setSelected('');
    } catch (err) { setError(err instanceof Error ? err.message : 'Unable to assign task.'); }
    finally { setBusy(false); }
  }
  return <section id={`request-${task.id}`} className="scroll-mt-24 rounded border border-line target:border-pine-600">
    <fieldset disabled={busy}>
      <ul><TaskRow task={task} managing showGuestFollowUp /></ul>
      {task.status !== 'Completed' && <div className="flex flex-wrap items-center gap-2 border-t border-line-soft p-4">
        <select aria-label={`Assign worker for ${task.title}`} className="rounded border border-line bg-surface px-3 py-2 text-sm" value={selected} disabled={!!blocked} onChange={event => setSelected(event.target.value)}>
          <option value="">Choose housekeeping worker</option>
          {workers.map(worker => <option key={worker.id} value={worker.id}>{worker.name} · {worker.phone}</option>)}
        </select>
        <Button size="sm" disabled={!!blocked || !selected || selected === task.assignedWorkerId} onClick={() => void assign()}>{busy ? 'Saving…' : task.assignedWorkerId ? 'Reassign & Send WhatsApp' : 'Assign & Send WhatsApp'}</Button>
        {!workers.length && <p className="text-sm text-ink-3">Register an active housekeeping worker with WhatsApp enabled below.</p>}
      </div>}
    </fieldset>
    {error && <p role="alert" className="px-4 pb-3 text-sm text-urgent">{error}</p>}
    {notice && <p role="status" className="px-4 pb-3 text-sm">{notice}</p>}
  </section>;
}
