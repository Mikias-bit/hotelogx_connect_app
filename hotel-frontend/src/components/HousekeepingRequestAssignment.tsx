import { useState } from 'react';
import { api } from '@/lib/api';
import { store } from '@/lib/store';
import type { Task } from '@/lib/types';
import { TaskRow } from './TaskRow';
import { Button } from './ui';

export function HousekeepingRequestAssignment({ task, names }: { task: Task; names: string[] }) {
  const [selected, setSelected] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const blocked = task.status === 'Completed' || task.stale || task.carryReviewRequired || task.sourceReviewRequired || !!task.blockers?.length;
  async function assign() {
    if (busy || blocked || !selected) return;
    setBusy(true); setError('');
    try {
      const status = task.status === 'In Progress' ? 'In Progress' : 'Assigned';
      const result = await api.updateTaskStatus(task.id, status, `Assigned to ${selected}`, 'dashboard', selected);
      if (!result) throw new Error('Assignment could not be saved. Please try again.');
      store.setState(s => ({ ...s, tasks: s.tasks.map(row => row.id === task.id ? { ...row, ...result as Task } : row) }));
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
          {names.map(name => <option key={name} value={name}>{name}</option>)}
        </select>
        <Button size="sm" disabled={!!blocked || !selected || selected === task.assignee} onClick={() => void assign()}>{busy ? 'Saving…' : task.assignee ? 'Reassign' : 'Assign'}</Button>
        {!names.length && <p className="text-sm text-ink-3">Add a housekeeping worker below or a housekeeping staff member in Settings.</p>}
      </div>}
    </fieldset>
    {error && <p role="alert" className="px-4 pb-3 text-sm text-urgent">{error}</p>}
  </section>;
}
