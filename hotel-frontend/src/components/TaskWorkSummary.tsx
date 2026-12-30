import type { Task } from '@/lib/types';
import { isOpenTask, useTaskPeriods, workPeriodLabels, type WorkPeriod } from '@/lib/taskPeriods';
import { StatCard } from './ui';

export function TaskWorkSummary({ tasks, onSelect }: { tasks: Task[]; onSelect?: (period: WorkPeriod) => void }) {
  const { periodOf, timezone, today } = useTaskPeriods();
  const open = tasks.filter(isOpenTask);
  const periods: WorkPeriod[] = ['today', 'carried-forward', 'unresolved'];
  if (open.some(task => periodOf(task) === 'upcoming')) periods.push('upcoming');
  const hints = { today: 'open tasks dated today', 'carried-forward': 'earlier work explicitly retained', unresolved: 'earlier or undated open requests', upcoming: 'tasks dated after today', history: 'closed earlier work' };
  return <section aria-label="Open tasks by work period" className="space-y-2">
    <p className="text-xs text-ink-3">Open work · {today} · {timezone}. Counts are individual tasks, not rooms.</p>
    <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
      {periods.map(period => <StatCard key={period} label={workPeriodLabels[period]} value={open.filter(task => periodOf(task) === period).length} hint={hints[period]} tone={period === 'today' ? 'pine' : 'attend'} onClick={onSelect ? () => onSelect(period) : undefined} />)}
    </div>
  </section>;
}
