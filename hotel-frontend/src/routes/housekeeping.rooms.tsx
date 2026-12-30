import { createFileRoute } from '@tanstack/react-router';
import { readinessFilters, RoomReadinessPage } from '@/components/RoomReadinessPage';
export const Route = createFileRoute('/housekeeping/rooms')({
  validateSearch: (search: Record<string, unknown>): { filter?: string } => ({ filter: typeof search.filter === 'string' && readinessFilters.includes(search.filter) ? search.filter : undefined }),
  component: HousekeepingRooms,
});
function HousekeepingRooms() {
  const { filter } = Route.useSearch();
  const navigate = Route.useNavigate();
  return <RoomReadinessPage filter={filter || 'All'} onFilterChange={value => { void navigate({ search: { filter: value } }); }} />;
}
