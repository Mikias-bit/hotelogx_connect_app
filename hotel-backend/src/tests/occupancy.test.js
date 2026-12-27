import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizeRows, validateEnvelope } from '../modules/reports/reportService.js';
import { readOccupancy } from '../modules/reports/occupancyService.js';

const now = new Date('2026-12-27T10:00:00Z');
const user = { hotelId: 'hotel-a', role: 'manager' };
const record = { hotelId: 'hotel-a', kind: 'occupancy', reportDate: '2026-12-27', generatedAt: new Date('2026-12-27T09:58:00Z'), receivedAt: now, status: 'complete', rows: [{ arrivals: 0, departures: 3, inHouse: 12 }] };
function fixture(records = [record]) {
  return {
    hotel: { findUnique: async () => ({ timezone: 'Europe/Brussels' }) },
    dailyReportSource: { findUnique: async () => ({ enabled: true }) },
    dailyReport: { findFirst: async ({ where }) => records.filter(r => r.hotelId === where.hotelId && r.kind === where.kind && r.reportDate <= where.reportDate.lte && (!where.status || r.status === where.status)).sort((a,b) => b.reportDate.localeCompare(a.reportDate) || +b.generatedAt - +a.generatedAt)[0] || null },
  };
}
test('summary ingestion accepts only aggregate whole-number counts', () => {
  assert.equal(normalizeRows('occupancy', [record.rows[0]])[0].arrivals, 0);
  for (const patch of [{ arrivals: -1 }, { departures: 1.5 }, { inHouse: '12' }, { guestNames: ['private'] }]) {
    assert.throws(() => normalizeRows('occupancy', [{ ...record.rows[0], ...patch }]));
  }
  assert.throws(() => normalizeRows('occupancy', []));
  const body = { schema_version: 1, hotel_id: 'engine-a', run_id: 'summary-run-1', generated_at: '2026-01-01T10:00:00Z', reports: [{ kind: 'occupancy', date: '2026-12-27', status: 'complete', rows: record.rows }] };
  assert.equal(validateEnvelope(body, { hotelId: user.hotelId, engineHotelId: 'engine-a' })[0].kind, 'occupancy');
  assert.throws(() => validateEnvelope(body, { hotelId: user.hotelId, engineHotelId: 'engine-b' }));
});
test('current counts preserve zero and enforce hotel and role scope', async () => {
  assert.deepEqual((await readOccupancy(fixture(), user, now)).counts, record.rows[0]);
  assert.equal((await readOccupancy(fixture(), user, now)).stale, false);
  assert.equal((await readOccupancy(fixture(), { ...user, hotelId: 'hotel-b' }, now)).counts, null);
  for (const role of ['housekeeping', 'maintenance', 'guest']) await assert.rejects(readOccupancy({}, { ...user, role }, now), { status: 403 });
});
test('failures and late snapshots show stale counts, never a false zero', async () => {
  const failed = { ...record, generatedAt: now, status: 'failed', rows: [] };
  const value = await readOccupancy(fixture([record, failed]), user, now);
  assert.equal(value.stale, true); assert.equal(value.latestRunFailed, true); assert.equal(value.counts.departures, 3);
  assert.equal((await readOccupancy(fixture(), user, new Date(+now + 11 * 60000))).stale, true);
  const disconnected = fixture(); disconnected.dailyReportSource.findUnique = async () => ({ enabled: false });
  assert.equal((await readOccupancy(disconnected, user, now)).stale, true);
});
test('hotel midnight never relabels yesterday counts as today', async () => {
  const value = await readOccupancy(fixture(), user, new Date('2026-12-27T23:01:00Z'));
  assert.equal(value.today, '2026-12-28'); assert.equal(value.counts, null); assert.equal(value.stale, true);
});
