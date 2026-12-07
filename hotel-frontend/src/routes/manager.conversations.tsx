import { createFileRoute } from "@tanstack/react-router";
import { AppShell } from "@/components/AppShell";
import { Inbox } from "@/components/Inbox";
import { useCurrentUser } from "@/lib/session";

export const Route = createFileRoute("/manager/conversations")({
  validateSearch: (search: Record<string, unknown>): { filter?: 'escalated' } => ({ filter: search.filter === 'escalated' ? 'escalated' : undefined }),
  component: ManagerConversations,
});

function ManagerConversations() {
  const user = useCurrentUser();
  const { filter } = Route.useSearch();
  return (
    <AppShell title="Every guest conversation, every channel" flush>
      <div className="px-4 py-4 sm:px-6">
        <Inbox initialFilter={filter === "escalated" ? "Escalated" : "All"} variant="manager" staffName={user?.name ?? "Manager"} />
      </div>
    </AppShell>
  );
}
