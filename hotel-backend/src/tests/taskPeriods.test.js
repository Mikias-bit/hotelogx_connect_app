import { test } from 'node:test';
import assert from 'node:assert/strict';
import { taskPeriod, summarizeTasks, taskDate } from '../modules/tasks/taskPeriods.js';

const today = '2026-12-30', timezone = 'Europe/Brussels';
test('work periods use hotel dates, preserve engine dates, and retain unknown dates for review', () => {
  assert.equal(taskDate('2026-12-29T23:30:00Z', timezone), today);
  assert.equal(taskDate('2026-12-30', 'America/Los_Angeles'), today);
  assert.equal(taskDate('09:30', timezone), null);
  assert.equal(taskDate('2026-12-30T09:30:00', timezone), null);
  assert.equal(taskPeriod({ status: 'New', createdAt: '2026-12-29T23:30:00Z' }, today, timezone).workPeriod, 'today');
  assert.equal(taskPeriod({ status: 'New', createdAt: '2026-12-29T22:30:00Z' }, today, timezone).workPeriod, 'unresolved');
  assert.equal(taskPeriod({ status: 'New', reportDate: '2026-12-29', carryForward: true }, today, timezone).workPeriod, 'carried-forward');
  assert.equal(taskPeriod({ status: 'New', reportDate: today, carryForward: true }, today, timezone).workPeriod, 'today');
  assert.equal(taskPeriod({ status: 'Completed', reportDate: '2026-12-29', carryForward: true }, today, timezone).workPeriod, 'history');
  assert.equal(taskPeriod({ status: 'New', createdAt: 'unavailable' }, today, timezone).workPeriod, 'unresolved');
  assert.equal(taskPeriod({ status: 'New', reportDate: '2026-12-31' }, today, timezone).workPeriod, 'upcoming');
});

test('De Jonker breakdown excludes completed tasks and reconciles to 153 open', () => {
  const rows = [];
  for (const [department, count] of [['Housekeeping', 57], ['VIP', 51], ['Billing', 44]]) {
    for (let n = 0; n < count; n++) rows.push({ department, reportDate: today, status: 'New' });
  }
  for (let n = 0; n < 13; n++) rows.push({ department: 'Housekeeping', createdAt: '2026-12-21', status: 'Completed' });
  rows.push({ department: 'Maintenance', createdAt: '2026-12-08', status: 'Completed' });
  rows.push({ department: 'Housekeeping', createdAt: '2026-12-21', status: 'Assigned' });
  const summary = summarizeTasks(rows, today, timezone);
  assert.equal(summary.totalOpen, 153);
  assert.deepEqual(summary.periods, { today: 152, 'carried-forward': 0, unresolved: 1, upcoming: 0 });
  assert.equal(summary.departments.Housekeeping.totalOpen, 58);
  assert.equal(summary.departments.Maintenance, undefined);
  assert.equal(Object.values(summary.periods).reduce((a, b) => a + b, 0), summary.totalOpen);
});

test('carried work is exclusive of unresolved and terminal statuses never count as open', () => {
  const rows = ['New', 'Waiting', 'Cancelled', 'Duplicate', 'Completed'].map(status => ({ department: 'Housekeeping', reportDate: '2026-12-29', status, carryForward: true }));
  const summary = summarizeTasks(rows, today, timezone);
  assert.equal(summary.totalOpen, 2);
  assert.equal(summary.periods['carried-forward'], 2);
  assert.equal(summary.periods.unresolved, 0);
});
