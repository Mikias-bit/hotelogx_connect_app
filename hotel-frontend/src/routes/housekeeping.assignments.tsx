import { createFileRoute } from '@tanstack/react-router';
import { AppShell } from '@/components/AppShell';
import { OperationsBoard } from '@/components/OperationsBoard';
import { HousekeepingRequestAssignment } from '@/components/HousekeepingRequestAssignment';
import { Card, SectionTitle } from '@/components/ui';
import { selectors, useApp } from '@/lib/store';
import { useOperations } from '@/lib/useOperations';

export const Route = createFileRoute('/housekeeping/assignments')({
  component: HousekeepingAssignments,
});

function HousekeepingAssignments() {
  const operations = useOperations();
  const team = useApp(selectors.housekeepingTeam);
  const names = Array.from(new Set([...team, ...(operations.data?.workers.filter(worker => worker.active).map(worker => worker.name) || [])]));
  const requests = useApp(s => s.tasks).filter(t => t.department === 'Housekeeping' && !['Daily report', 'Operational change'].includes(t.source) && t.status !== 'Completed');
  return (
    <AppShell title="Housekeeping assignments">
      <Card>
        <SectionTitle title="Additional guest requests" hint="Assign or reassign a worker, start work and mark it complete. Assignments here are saved to the dashboard." />
        <div className="space-y-3">{requests.map(task => <HousekeepingRequestAssignment key={task.id} task={task} names={names} />)}</div>
        {!requests.length && <p className="text-sm">No additional open requests.</p>}
      </Card>
      <OperationsBoard operations={operations} />
    </AppShell>
  );
}
