import { useEffect, useState } from 'react';
import { useApp } from './store';
import type { Task } from './types';

export type WorkPeriod = 'today' | 'carried-forward' | 'unresolved' | 'upcoming' | 'history';
export const workPeriodLabels: Record<WorkPeriod, string> = { today: 'Today', 'carried-forward': 'Carried forward', unresolved: 'Older unresolved', upcoming: 'Future dated', history: 'History' };
export const isOpenTask = (task: Task) => !['Completed', 'Cancelled', 'Duplicate'].includes(task.status);
export const hotelDay = (timezone: string) => new Intl.DateTimeFormat('en-CA', { timeZone: timezone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
export function workDate(task: Task, timezone: string): string | null {
  const value = task.reportDate || task.createdAt;
  if (/^\d{4}-\d{2}-\d{2}$/.test(value || '')) return value;
  if (!/^\d{4}-\d{2}-\d{2}T.*(?:Z|[+-]\d{2}:\d{2})$/i.test(value || '')) return null;
  const date = new Date(value);
  return Number.isNaN(+date) ? null : new Intl.DateTimeFormat('en-CA', { timeZone: timezone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(date);
}
export function workPeriod(task: Task, today: string, timezone: string): WorkPeriod {
  const date = workDate(task, timezone);
  return date === today ? 'today' : date && date > today ? 'upcoming' : !isOpenTask(task) ? 'history'
    : task.carryForward && date && date < today ? 'carried-forward' : 'unresolved';
}
export function useTaskPeriods() {
  const timezone = useApp(s => s.hotelProfile.timezone) || 'Europe/Amsterdam';
  const [, tick] = useState(0);
  useEffect(() => { const timer = window.setInterval(() => tick(n => n + 1), 60000); return () => window.clearInterval(timer); }, []);
  const today = hotelDay(timezone);
  return { today, timezone, periodOf: (task: Task) => workPeriod(task, today, timezone) };
}
