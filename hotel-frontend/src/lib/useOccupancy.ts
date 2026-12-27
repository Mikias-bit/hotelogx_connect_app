import { useCallback, useEffect, useRef, useState } from 'react';
import { api } from './api';
import { useCurrentUser } from './session';

export interface OccupancySummary {
  today: string; timezone: string; unit: 'stays'; stale: boolean;
  status: 'current' | 'stale' | 'unavailable'; generatedAt: string | null;
  receivedAt: string | null; latestRunFailed: boolean; refreshIntervalSeconds: number;
  counts: { arrivals: number; departures: number; inHouse: number } | null;
}

export function useOccupancy() {
  const user = useCurrentUser();
  const [data, setData] = useState<OccupancySummary | null>(null);
  const [error, setError] = useState('');
  const sequence = useRef(0);
  const load = useCallback(async () => {
    if (!user?.id) return;
    const request = ++sequence.current, token = localStorage.getItem('token');
    try {
      const result = await api.getOccupancySummary();
      if (!result) throw new Error('Dashboard counts are unavailable');
      if (request === sequence.current && token === localStorage.getItem('token')) { setData(result); setError(''); }
    } catch (err) {
      if (request === sequence.current) setError(err instanceof Error ? err.message : 'Dashboard counts are unavailable');
    }
  }, [user?.id]);
  useEffect(() => {
    setData(null); setError(''); void load();
    const refresh = () => { void load(); };
    const events = ['focus', 'hotelogx:occupancy-updated'];
    events.forEach(event => window.addEventListener(event, refresh));
    const timer = window.setInterval(refresh, 60000);
    return () => { sequence.current++; clearInterval(timer); events.forEach(event => window.removeEventListener(event, refresh)); };
  }, [load]);
  const today = data && new Intl.DateTimeFormat('en-CA', { timeZone: data.timezone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
  const counts = data?.today === today ? data.counts : null;
  const stale = !!error || !data || data.stale || !counts || !data.generatedAt || Date.now() - Date.parse(data.generatedAt) > 600000;
  const updated = data?.generatedAt ? new Date(data.generatedAt).toLocaleTimeString([], { timeZone: data.timezone, hour: '2-digit', minute: '2-digit' }) : null;
  const statusText = !counts ? error || 'Awaiting current engine counts' : `${stale ? 'Delayed data' : 'Engine updated'} ${updated} (hotel time)`;
  return { counts, stale, statusText, load };
}
