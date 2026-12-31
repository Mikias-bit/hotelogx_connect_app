import { useState } from 'react';
import { BedDouble, ChevronDown, Search } from 'lucide-react';

export function NoCleaningRooms({ rooms, date, stale }: { rooms: string[]; date?: string | null; stale?: boolean }) {
  const [query, setQuery] = useState('');
  const unique = [...new Set(rooms)].sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
  if (!unique.length) return null;
  const filtered = unique.filter(room => room.toLowerCase().includes(query.trim().toLowerCase()));
  return <details className="group mb-4 rounded-xl border border-line bg-paper">
    <summary className="flex cursor-pointer list-none items-center gap-3 px-4 py-3 [&::-webkit-details-marker]:hidden">
      <BedDouble className="size-4 shrink-0 text-ink-3" />
      <div className="min-w-0 flex-1"><p className="text-sm font-medium">{unique.length} rooms with no scheduled cleaning</p><p className="text-xs text-ink-3">{stale ? 'Previous report' : 'Report'}{date ? ` · ${date}` : ''} · View rooms</p></div>
      <ChevronDown className="size-4 shrink-0 text-ink-3 transition-transform group-open:rotate-180" />
    </summary>
    <div className="space-y-3 border-t border-line px-4 py-3">
      <p className="text-xs text-ink-3">No routine cleaning was scheduled in this report. Guest requests and other room tasks may still need attention.</p>
      <label className="flex items-center gap-2 rounded-lg border border-line bg-surface px-3 py-2"><Search className="size-4 text-ink-3" /><input aria-label="Find a room with no scheduled cleaning" placeholder="Find room…" className="min-w-0 flex-1 bg-transparent text-sm outline-none" value={query} onChange={event => setQuery(event.target.value)} /></label>
      <ul aria-label="Rooms with no scheduled cleaning" className="flex max-h-40 flex-wrap gap-2 overflow-y-auto overscroll-contain">{filtered.map(room => <li className="rounded-md border border-line bg-surface px-2.5 py-1 font-mono text-xs" key={room}>{room}</li>)}</ul>
      {!filtered.length && <p className="text-xs text-ink-3">No matching rooms.</p>}
    </div>
  </details>;
}
