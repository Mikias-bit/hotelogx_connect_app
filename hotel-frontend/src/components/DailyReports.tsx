import { useCallback, useEffect, useRef, useState } from 'react';
import { Link } from '@tanstack/react-router';
import { api } from '@/lib/api';
import { useCurrentUser } from '@/lib/session';
import { Button, Card, SectionTitle } from './ui';
const titles: Record<string, string> = { housekeeping: 'Housekeeping list', vip: 'VIP list', departure_bills: 'Departure bills checklist' };
const tasks: Record<string, string> = { departure_clean_required: 'Departure cleaning', linen_change: 'Stayover - linen change', stayover_no_cleaning: 'Stayover - no cleaning', baby_bed_requested: 'Prepare baby bed', make_sofa_bed: 'Prepare sofa bed', late_checkout: 'Late checkout', extension: 'Extension', extension_with_room_change: 'Extension with room move', room_move: 'Room move' };
function useReports(date?: string) {
  const user = useCurrentUser();
  const [data, setData] = useState<any>(null), [error, setError] = useState(''), [loading, setLoading] = useState(true);
  const sequence = useRef(0);
  const load = useCallback(async () => {
    const requestId = ++sequence.current;
    if (!user?.id) { setLoading(false); return; }
    setLoading(true); setError('');
    try { const value = await api.getDailyReports(date); if (requestId === sequence.current) setData(value); }
    catch (err) { if (requestId === sequence.current) setError(err instanceof Error ? err.message : 'Unable to load reports'); }
    finally { if (requestId === sequence.current) setLoading(false); }
  }, [user?.id, date]);
  useEffect(() => {
    setData(null); void load();
    const timer = window.setInterval(() => void load(), 60000);
    return () => { sequence.current++; window.clearInterval(timer); };
  }, [load]);
  return { data, error, loading, load };
}
export function DailyReportSummary() {
  const user = useCurrentUser(); const { data, error, loading } = useReports();
  if (!user || !['manager', 'front-office', 'housekeeping'].includes(user.role)) return null;
  return <Card><SectionTitle title="Daily engine reports" hint="Morning lists from your hotel reporting engine" />
    {error ? <p role="alert">{error}</p> : loading ? <p>Loading reports...</p> : <div className="flex flex-wrap gap-4">{data?.reports.map((report: any) => <div key={report.kind}><p className="font-medium">{titles[report.kind]}</p><p className="text-sm">{report.status === 'complete' ? `${report.rows.length} items | ${report.reportDate}${report.stale ? ' | Previous report' : ''}${report.latestRunFailed ? ' | Latest run failed' : ''}` : report.status === 'failed' ? 'Report failed - needs attention' : 'Awaiting first report'}</p></div>)}</div>}
    <Link to={`/${user.role}/reports` as any} className="mt-3 inline-block text-sm font-semibold underline">Open daily reports</Link>
  </Card>;
}
function ReportHealthNotice({ health }: { health: any }) {
  if (health?.status !== 'overdue') return null;
  return <div role="alert" className="rounded-card border border-amber-300 bg-amber-50 p-4 text-sm text-amber-950">
    <p className="font-semibold">Today's reports need attention</p>
    <p className="mt-1">Missing or incomplete: {health.missing.map((kind: string) => titles[kind] || kind).join(', ')}. Expected by {health.expectedBy} in the hotel's time zone.</p>
    <p className="mt-1">Automatic recovery checks every 15 minutes, with longer waits after repeated failures. If this warning persists, ask support to check the reporting job. Previous reports are not today's cleaning plan.</p>
  </div>;
}
export function ManagerReportHealth() {
  const { data, error } = useReports();
  if (error) return <p role="alert" className="rounded-card border border-amber-300 p-4 text-sm">Unable to check today's reports. Open Daily reports to retry.</p>;
  return <ReportHealthNotice health={data?.health} />;
}
export function DailyReports() {
  const [date, setDate] = useState(''); const { data, error, loading, load } = useReports(date || undefined);
  const [filter, setFilter] = useState('all'); const user = useCurrentUser();
  return <div className="space-y-5">
    <ReportHealthNotice health={data?.health} />
    <Card><SectionTitle title="Daily reports" hint="Source history for audit; execution is managed on the dashboard" />
      <div className="flex flex-wrap items-center gap-3"><label>Report date <input aria-label="Report date" type="date" value={date} onChange={e => setDate(e.target.value)} className="rounded border p-2" /></label><Button variant="outline" onClick={() => setDate('')}>Latest available</Button><Button variant="outline" disabled={loading} onClick={() => void load()}>Refresh</Button></div>
      <p className="mt-2 text-sm">Reports are snapshots, not live PMS balances. Checklist updates do not charge, refund, or change a room PMS status.</p>
      {error && <p role="alert" className="mt-2 text-red-700">{error}</p>}{loading && <p>Loading...</p>}
    </Card>
    {data?.reports.map((report: any) => <Card key={report.kind}>
      <SectionTitle title={titles[report.kind]} hint={report.reportDate ? `Report date: ${report.reportDate} | ${report.generatedAt ? 'Generated ' + new Date(report.generatedAt).toLocaleString() : ''}` : 'Awaiting the first report from the engine'} />
      {report.stale && <p className="mb-3 text-amber-800">This is a previous report, not data for today.</p>}
      {report.latestRunFailed && <p role="alert" className="mb-3 text-red-700">The latest run failed. Showing the last successful report.</p>}
      {report.status !== 'complete' ? <p>{report.status === 'failed' ? 'The engine could not complete this report. No all-clear result is available.' : 'No report has been received for this selection.'}</p> : <>
        {report.kind === 'departure_bills' && <div className="mb-3"><label>Show <select value={filter} onChange={e => setFilter(e.target.value)} className="rounded border p-1"><option value="all">All exceptions</option><option value="unpaid balance">Open balances</option><option value="overpayment">Overpayments</option><option value="overcharge">Reported overcharges</option></select></label><p className="mt-2 text-sm">Overpayments are credit balances, not proof of an incorrect charge. Reviewed records a staff check, not payment settlement.</p></div>}
        {!report.rows.length ? <p>{report.kind === 'departure_bills' ? 'No balance exceptions reported in this completed snapshot.' : 'No items reported in this completed snapshot.'}</p> : <div className="overflow-x-auto"><table className="w-full text-left text-sm"><thead><tr>{(report.kind === 'housekeeping' ? ['Room', 'Task', 'Details', 'Checklist'] : report.kind === 'vip' ? ['Guest / reservation', 'VIP reason', 'Benefits', 'Checklist'] : ['Guest / reservation', 'Balance', 'Bill details', 'Checklist']).map(label => <th className="border-b p-3" key={label}>{label}</th>)}</tr></thead><tbody>
          {report.rows.filter((row: any) => report.kind !== 'departure_bills' || filter === 'all' || row.reason === filter).map((row: any) => <tr key={row.itemKey}>
            <td className="border-b p-3 align-top">{report.kind === 'housekeeping' ? row.room : <><p>{row.guest || 'Unnamed guest'}</p><p>{row.confirmation}</p>{row.room && <p>Room {row.room}</p>}{row.additionalGuests && <p>Also: {row.additionalGuests}</p>}</>}</td>
            <td className="border-b p-3 align-top">{report.kind === 'housekeeping' ? tasks[row.task] || row.task : report.kind === 'vip' ? <>{row.type.replaceAll('_', ' ')}{row.nights && <p>{row.nights} nights</p>}</> : <><p className="font-semibold">{row.amount} {row.currency}</p><p>{row.reason}</p></>}</td>
            <td className="max-w-md whitespace-pre-wrap border-b p-3 align-top">{report.kind === 'vip' ? row.benefits : report.kind === 'housekeeping' ? <>{row.comment}{row.oldRoom && <p>Move: {row.oldRoom} to {row.newRoom}</p>}{row.checkoutTime && <p>Checkout: {row.checkoutTime}</p>}</> : <><p>{row.channel} | {row.billOwner}</p><p>{row.amountFor}</p></>}</td>
            <td className="border-b p-3 align-top"><p className="text-xs">Manage preparation and follow-up from the operational dashboard.</p></td>
          </tr>)}
        </tbody></table></div>}
      </>}
    </Card>)}
    {user?.role === 'manager' && <ReportSource />}
  </div>;
}
export function ReportSource() {
  const [source, setSource] = useState<{ enabled: boolean; automatic: boolean; pmsConnected: boolean; provisioningStatus?: string; lastReceivedAt?: string; lastReportStatus?: string } | null>(null);
  const [error, setError] = useState('');
  useEffect(() => {
    let active = true;
    const load = () => api.getReportSource().then(value => { if (active) { setSource(value); setError(''); } }).catch(() => { if (active) setError('Reporting status is temporarily unavailable.'); });
    void load();
    const timer = setInterval(() => void load(), 30000);
    return () => { active = false; clearInterval(timer); };
  }, []);
  const status = !source ? 'Checking connection' : !source.pmsConnected ? 'Connect Mews to enable reporting' : source.provisioningStatus === 'retrying' ? 'Connection setup retrying' : source.enabled ? 'Connected' : source.automatic ? 'Connection setup in progress' : 'Awaiting reporting service setup';
  return <Card>
    <h3 className="font-semibold">Automatic reports</h3>
    <p className="mt-2 text-sm">{status}</p>
    <p className="mt-2 text-sm text-ink-3">Your Mews connection is used to set up nightly reporting. Housekeeping, VIP and departure balance reports appear here after the engine sends them.</p>
    {source?.lastReceivedAt && <p className="mt-2 text-sm">Last report received: {new Date(source.lastReceivedAt).toLocaleString()}{source.lastReportStatus === 'failed' ? ' ? generation failed; check the report for the last available results.' : ''}</p>}
    {source?.enabled && !source.lastReceivedAt && <p className="mt-2 text-sm text-ink-3">Waiting for the first report.</p>}
    {error && <p role="alert" className="mt-2 text-sm text-red-700">{error}</p>}
  </Card>;
}
