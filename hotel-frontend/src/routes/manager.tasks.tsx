import { timestamp } from '@/lib/timeline';
import { TaskWorkSummary } from '@/components/TaskWorkSummary';
import { isOpenTask, useTaskPeriods, workPeriodLabels, type WorkPeriod } from '@/lib/taskPeriods';
import { GuestHandoffList } from '@/components/GuestHandoffs';
import { HousekeepingPlanButton } from '@/components/HousekeepingPlan';
import { useMemo, useState } from "react";
import { createFileRoute } from "@tanstack/react-router";
import { ClipboardList, Plus } from "lucide-react";
import { AppShell } from "@/components/AppShell";
import { TaskComposer } from "@/components/TaskComposer";
import { TaskRow } from "@/components/TaskRow";
import { Badge, Button, Card, Empty, Eyebrow, SectionTitle } from "@/components/ui";
import { useApp } from "@/lib/store";
import type { Department, TaskStatus } from "@/lib/types";
import { cn } from "@/lib/utils";

export const Route = createFileRoute("/manager/tasks")({
  validateSearch: (search: Record<string, unknown>): { period?: WorkPeriod } => ({ period: typeof search.period === 'string' && Object.hasOwn(workPeriodLabels, search.period) ? search.period as WorkPeriod : undefined }),
  component: ManagerTasks,
});

const departments: (Department | "All")[] = [
  "All",
  "Front Office",
  "Housekeeping",
  "Maintenance",
  "Guest Request",
  "VIP",
  "Billing",
  "Follow-up",
];

const statuses: (TaskStatus | "Open")[] = ["Open", "New", "Assigned", "In Progress", "Waiting", "Escalated", "Completed"];

function ManagerTasks() {
  const tasks = useApp((s) => s.tasks);
  const { period } = Route.useSearch();
  const navigate = Route.useNavigate();
  const { periodOf } = useTaskPeriods();
  const [department, setDepartment] = useState<Department | "All">("All");
  const [status, setStatus] = useState<TaskStatus | "Open">("Open");
  const [composer, setComposer] = useState(false);

  const filtered = useMemo(
    () =>
      tasks.filter((t) => {
        const byDepartment = department === "All" || t.department === department;
        const byStatus = status === "Open" ? isOpenTask(t) : t.status === status;
        return byDepartment && byStatus && (!period || periodOf(t) === period);
      }).sort((a, b) => timestamp(b.completedAt || b.createdAt) - timestamp(a.completedAt || a.createdAt)),
    [tasks, department, status, period, periodOf],
  );

  const scopedTasks = tasks.filter(t => (!period || periodOf(t) === period) && (status === 'Open' ? isOpenTask(t) : t.status === status));
  const selectPeriod = (value?: WorkPeriod) => { setStatus('Open'); void navigate({ search: { period: value } }); };

  return (
    <AppShell title="Tasks across every department" wide>
      <div className="space-y-5">
        <div className="flex flex-wrap items-end justify-between gap-3">
          <div>
            <Eyebrow>Tasks</Eyebrow>
            <h1 className="mt-1.5 font-display text-[26px] leading-tight font-medium text-ink">One list across every department</h1>
            <p className="mt-1.5 max-w-2xl text-[13.5px] text-ink-3">
              Daily engine plans and staff or guest requests. Follow-ups holds blockers and scheduled next actions for the same work; it is not an additional task count.
            </p>
          </div>
          <HousekeepingPlanButton />
          <Button icon={Plus} onClick={() => setComposer(true)}>
            New task
          </Button>
        </div>

        <TaskWorkSummary tasks={tasks} onSelect={selectPeriod} />
        <div className="flex flex-wrap gap-2" aria-label="Work period">
          <Button size="sm" variant={!period ? 'primary' : 'outline'} onClick={() => selectPeriod()}>All periods</Button>
          {(Object.keys(workPeriodLabels) as WorkPeriod[]).map(value => <Button key={value} size="sm" variant={period === value ? 'primary' : 'outline'} onClick={() => { selectPeriod(value); if (value === 'history') setStatus('Completed'); }}>{workPeriodLabels[value]}</Button>)}
        </div>

        <div className="space-y-2">
          <div className="flex gap-1.5 overflow-x-auto pb-0.5">
            {departments.map((d) => (
              <button
                key={d}
                onClick={() => setDepartment(d)}
                className={cn(
                  "shrink-0 rounded-full border px-2.5 py-1 text-[12px] font-medium transition-colors",
                  d === department ? "border-pine-600 bg-pine-600 text-white" : "border-line bg-surface text-ink-3 hover:border-ink-4 hover:text-ink",
                )}
              >
                {d}
                <span className="tnum ml-1.5 font-mono text-[10.5px] opacity-70">
                  {d === "All" ? scopedTasks.length : scopedTasks.filter((t) => t.department === d).length}
                </span>
              </button>
            ))}
          </div>
          <div className="flex gap-1.5 overflow-x-auto pb-0.5">
            {statuses.map((s) => (
              <button
                key={s}
                onClick={() => setStatus(s)}
                className={cn(
                  "shrink-0 rounded-full px-2.5 py-1 text-[12px] font-medium transition-colors",
                  s === status ? "bg-paper-2 text-ink" : "text-ink-4 hover:text-ink",
                )}
              >
                {s}
              </button>
            ))}
          </div>
        </div>

        <GuestHandoffList />
        <p className="text-sm text-ink-3">{filtered.length} {status.toLowerCase()} tasks · {period ? workPeriodLabels[period] : 'all periods'} · {department}. Department counts use the selected period and status.</p>
        <Card pad={false}>
          {filtered.length === 0 ? (
            <div className="p-4">
              <Empty title="No tasks in this view" hint="Change the filters, or create one and send it straight to a phone." icon={ClipboardList} />
            </div>
          ) : (
            <ul>
              {filtered.map((t) => (
                <TaskRow showGuestFollowUp key={t.id} task={t} />
              ))}
            </ul>
          )}
        </Card>

        <section>
          <SectionTitle title="Where work comes from" hint="Sources the AI turns into tasks automatically" />
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
            {[
              { source: "Guest WhatsApp", note: "Requests detected in the guest's own words" },
              { source: "Guest Email", note: "Gmail, Outlook and your own mailbox" },
              { source: "AI Detection", note: "Follow-ups the AI decides are needed" },
              { source: "PMS event", note: "Arrivals, VIP flags, failed authorisations" },
            ].map((s) => (
              <Card key={s.source} className="p-4">
                <Badge tone="ai">{s.source}</Badge>
                <p className="tnum mt-2 font-display text-[22px] leading-none font-medium text-ink">
                  {tasks.filter((t) => t.source === s.source).length}
                </p>
                <p className="mt-1.5 text-[11.5px] leading-snug text-ink-3">{s.note}</p>
              </Card>
            ))}
          </div>
        </section>
      </div>

      <TaskComposer open={composer} onClose={() => setComposer(false)} source="Manager" />
    </AppShell>
  );
}
