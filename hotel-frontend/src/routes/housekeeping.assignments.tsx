import { createFileRoute } from '@tanstack/react-router';
import { AppShell } from '@/components/AppShell';
import { OperationsBoard } from '@/components/OperationsBoard';
import { HousekeepingRequestAssignment } from '@/components/HousekeepingRequestAssignment';
import { Card, SectionTitle } from '@/components/ui';
import { useApp } from '@/lib/store';
import { useOperations } from '@/lib/useOperations';

export const Route = createFileRoute('/housekeeping/assignments')({
  component: HousekeepingAssignments,
});

function HousekeepingAssignments() {
  const operations = useOperations();
  const workers = operations.data?.workers.filter(worker => worker.active && worker.whatsappEnabled) || [];
  const requests = useApp(s => s.tasks).filter(t => t.department === 'Housekeeping' && !['Daily report', 'Operational change'].includes(t.source) && t.status !== 'Completed');
  return (
    <AppShell title="Housekeeping assignments">
      <Card>
        <SectionTitle title="Additional guest requests" hint="Assign a registered worker and send the request to WhatsApp. Workers can accept, start and complete their tasks from their phone." />
        <div className="space-y-3">{requests.map(task => <HousekeepingRequestAssignment key={task.id} task={task} workers={workers} />)}</div>
        {!requests.length && <p className="text-sm">No additional open requests.</p>}
      </Card>
      <OperationsBoard operations={operations} />
    </AppShell>
  );
}
