export const workPeriods = ['today', 'carried-forward', 'unresolved', 'upcoming', 'history'];
export const isOpenTask = task => !['Completed', 'Cancelled', 'Duplicate'].includes(task.status);

export function taskDate(value, timezone) {
  if (!value) return null;
  // Engine dates are hotel calendar dates, not UTC timestamps.
  if (/^\d{4}-\d{2}-\d{2}$/.test(value)) return value;
  if (!/^\d{4}-\d{2}-\d{2}T.*(?:Z|[+-]\d{2}:\d{2})$/i.test(value)) return null;
  const date = new Date(value);
  return Number.isNaN(+date) ? null : new Intl.DateTimeFormat('en-CA', { timeZone: timezone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(date);
}

export function taskPeriod(task, today, timezone) {
  const date = taskDate(task.reportDate || task.createdAt, timezone);
  const workPeriod = date === today ? 'today' : date && date > today ? 'upcoming'
    : !isOpenTask(task) ? 'history' : task.carryForward && date && date < today ? 'carried-forward' : 'unresolved';
  return { ...task, taskDate: date, workPeriod, asOfDate: today };
}

export function summarizeTasks(tasks, today, timezone) {
  const summary = { today, timezone, totalOpen: 0, periods: { today: 0, 'carried-forward': 0, unresolved: 0, upcoming: 0 }, departments: {} };
  for (const task of tasks.filter(isOpenTask)) {
    const { workPeriod } = taskPeriod(task, today, timezone);
    summary.totalOpen++;
    summary.periods[workPeriod]++;
    if (!Object.hasOwn(summary.departments, task.department)) Object.defineProperty(summary.departments, task.department, { value: { totalOpen: 0, today: 0, 'carried-forward': 0, unresolved: 0, upcoming: 0 }, enumerable: true });
    const department = summary.departments[task.department];
    department.totalOpen++;
    department[workPeriod]++;
  }
  return summary;
}
