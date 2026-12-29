import { useEffect, useState } from 'react';
import { api } from '@/lib/api';
import { Button, Card, SectionTitle } from './ui';

type Rules = {
  linenDays: number; cleaningDays: number; honorDnd: boolean; checkoutHour: number;
  sofaMinGuests: number; babyKeywords: string[]; sofaKeywords: string[];
  vipEnabled: boolean; longStayNights: number; longStayPlusBalance: number; repeatGuestEnabled: boolean;
  longStayBenefits: string[]; longStayPlusBenefits: string[]; repeatGuestBenefits: string[];
};
type View = { rules: Rules; version: number; publishedVersion: number; status: string; timezone: string; currency: string;
  history: { version: number; action: string; actor: string; createdAt: string; changedFields: string[] }[] };
const labels: Record<keyof Rules, string> = {
  linenDays: 'Linen change interval', cleaningDays: 'Stayover cleaning interval', honorDnd: 'Respect Do Not Disturb', checkoutHour: 'Standard checkout hour',
  sofaMinGuests: 'Minimum guests for sofa-bed preparation', babyKeywords: 'Baby-bed request keywords', sofaKeywords: 'Sofa-bed request keywords',
  vipEnabled: 'VIP reporting enabled', longStayNights: 'Long-stay minimum nights', longStayPlusBalance: 'Long-stay plus balance threshold', repeatGuestEnabled: 'Repeat-guest recognition',
  longStayBenefits: 'Long-stay benefits', longStayPlusBenefits: 'Long-stay plus benefits', repeatGuestBenefits: 'Repeat-guest benefits',
};
const listKeys = ['babyKeywords', 'sofaKeywords', 'longStayBenefits', 'longStayPlusBenefits', 'repeatGuestBenefits'] as const;
export function ReportingRules() {
  const [view, setView] = useState<View | null>(null), [draft, setDraft] = useState<Rules | null>(null);
  const [busy, setBusy] = useState(false), [error, setError] = useState(''), [notice, setNotice] = useState('');
  const apply = (value: View) => { setView(value); setDraft(structuredClone(value.rules)); setError(''); };
  useEffect(() => {
    let active = true;
    api.getReportingRules().then(value => { if (active) apply(value); }).catch(err => { if (active) setError(err.message || 'Unable to load reporting rules'); });
    return () => { active = false; };
  }, []);
  useEffect(() => {
    if (!view || !['pending', 'retrying'].includes(view.status)) return;
    let active = true;
    const timer = setInterval(() => {
      api.getReportingRules().then(value => { if (active && value.version === view.version) setView(value); }).catch(() => {});
    }, 30000);
    return () => { active = false; clearInterval(timer); };
  }, [view?.version, view?.status]);
  const number = (key: 'linenDays' | 'cleaningDays' | 'checkoutHour' | 'sofaMinGuests' | 'longStayNights' | 'longStayPlusBalance', min: number, max: number, help: string) => <label className="block text-sm" key={key}>
    <span className="font-medium">{labels[key]}</span><input type="number" required min={min} max={max} step={key === 'longStayPlusBalance' ? 'any' : 1} value={draft?.[key] ?? ''} disabled={busy}
      onChange={event => setDraft(value => value && ({ ...value, [key]: Number(event.target.value) }))} className="mt-1 block w-full rounded border border-line p-2" />
    <span className="mt-1 block text-xs text-ink-3">{help}</span>
  </label>;
  const toggle = (key: 'honorDnd' | 'vipEnabled' | 'repeatGuestEnabled') => <label className="flex items-center gap-2 text-sm" key={key}>
    <input type="checkbox" checked={!!draft?.[key]} disabled={busy} onChange={event => setDraft(value => value && ({ ...value, [key]: event.target.checked }))} />{labels[key]}
  </label>;
  const list = (key: typeof listKeys[number]) => <label className="block text-sm" key={key}><span className="font-medium">{labels[key]}</span>
    <textarea rows={3} value={draft?.[key].join('\n') || ''} disabled={busy} onChange={event => setDraft(value => value && ({ ...value, [key]: event.target.value.split('\n') }))} className="mt-1 block w-full rounded border border-line p-2" />
    <span className="text-xs text-ink-3">One entry per line; leave blank for none.</span>
  </label>;
  return <div className="space-y-4">
    <Card><SectionTitle title="Reporting rules" hint="Housekeeping and VIP rules for this hotel" />
      <p className="text-sm text-ink-3">Changes apply to the next report generated. They do not regenerate today's plan or change assigned and completed work. VIP benefits are preparation instructions, not automatic charges or bookings.</p>
      {view && <p role="status" className="mt-3 text-sm">{view.status === 'published' ? `Version ${view.publishedVersion} published to the report engine.` : view.status === 'draft' ? 'Default suggestions — review and save to activate.' : view.status === 'conflict' ? 'The bucket rules changed outside Connect. Import that version before editing to avoid overwriting it.' : `Version ${view.version} saved. Publication is ${view.status === 'retrying' ? 'retrying automatically' : 'pending'}; the engine keeps using the last published rules.`}</p>}
      {notice && <p role="status" className="mt-2 text-sm">{notice}</p>}
      {error && <p role="alert" className="mt-2 text-sm text-red-700">{error}</p>}
      {!view && !error && <p className="mt-2 text-sm">Loading existing hotel rules...</p>}
      <div className="mt-3 flex flex-wrap gap-2"><Button size="sm" variant="quiet" disabled={busy} onClick={async () => {
        if (draft && !window.confirm('Reload the saved rules and discard unsaved changes?')) return;
        setBusy(true); try { apply(await api.getReportingRules()); } catch (err) { setError(err instanceof Error ? err.message : 'Unable to load rules'); } finally { setBusy(false); }
      }}>Reload saved rules</Button>
      {view?.status === 'conflict' && <Button size="sm" disabled={busy} onClick={async () => {
        if (!window.confirm('Import the current bucket rules? This discards unpublished Connect changes and records the import in history.')) return;
        setBusy(true); try { apply(await api.importReportingRules(view.version)); setNotice('Current bucket rules imported.'); } catch (err) { setError(err instanceof Error ? err.message : 'Import failed'); } finally { setBusy(false); }
      }}>Import current bucket rules</Button>}</div>
    </Card>
    {draft && view && <form className="space-y-4" onSubmit={async event => {
      event.preventDefault(); setBusy(true); setError(''); setNotice('');
      const rules = structuredClone(draft);
      for (const key of listKeys) rules[key] = rules[key].map(value => value.trim()).filter(Boolean);
      try { apply(await api.saveReportingRules(view.version, rules)); setNotice('Rules saved. Check the publication status above.'); }
      catch (err) { setError(err instanceof Error ? err.message : 'Rules could not be saved'); }
      finally { setBusy(false); }
    }}>
      <Card><SectionTitle title="Housekeeping" />
        <div className="grid gap-4 sm:grid-cols-2">
          {number('linenDays', 1, 30, 'Days since check-in between linen changes.')}
          {number('cleaningDays', 0, 30, '0 keeps the existing linen-only stayover schedule; 1 means daily cleaning.')}
          {number('checkoutHour', 0, 23, `Whole hour in ${view.timezone || 'the hotel time zone'}; 11 means 11:00.`)}
          {number('sofaMinGuests', 1, 20, 'Also requires a matching request keyword in the reservation notes.')}
          {toggle('honorDnd')}
        </div>
        <div className="mt-4 grid gap-4 sm:grid-cols-2">{list('babyKeywords')}{list('sofaKeywords')}</div>
        <p className="mt-3 text-xs text-ink-3">Baby-bed suggestions require more than two guests, at least one child, and a matching request keyword in the notes.</p>
      </Card>
      <Card><SectionTitle title="VIP definitions" />
        <div className="mb-4 flex flex-wrap gap-4">{toggle('vipEnabled')}{toggle('repeatGuestEnabled')}</div>
        <div className="grid gap-4 sm:grid-cols-2">{number('longStayNights', 1, 365, 'Minimum reservation nights for long-stay recognition.')}
          {number('longStayPlusBalance', 0, 10000000, `Threshold on the PMS reservation balance, in the hotel's currency (${view.currency || 'PMS currency'}). This is not lifetime spending.`)}</div>
        <p className="mt-3 text-xs text-ink-3">Repeat guests use the engine's PMS classification/history check. Long-stay recognition takes precedence over repeat-guest benefits.</p>
        <div className="mt-4 grid gap-4 lg:grid-cols-3">{list('longStayBenefits')}{list('longStayPlusBenefits')}{list('repeatGuestBenefits')}</div>
      </Card>
      <Card><SectionTitle title="Preview" />
        <p className="text-sm">Change linen every {draft.linenDays} days. {draft.cleaningDays ? `Schedule stayover cleaning every ${draft.cleaningDays} days; linen changes take precedence when both are due.` : 'No additional stayover cleaning is scheduled between linen changes.'}</p>
        <p className="mt-2 text-sm">{draft.vipEnabled ? `Recognize stays of at least ${draft.longStayNights} nights; use long-stay plus benefits when their reservation balance is at least ${draft.longStayPlusBalance} ${view.currency || ''}.` : 'VIP report generation is disabled.'}</p>
        <Button type="submit" className="mt-4" disabled={busy || view.status === 'conflict'}>{busy ? 'Saving...' : 'Save reporting rules'}</Button>
      </Card>
    </form>}
    {!!view?.history.length && <Card><SectionTitle title="Change history" hint="Latest 20 versions" /><ul className="space-y-3">{view.history.map(item => <li key={item.version} className="border-b border-line pb-3 text-sm">
      <p>Version {item.version} · {item.actor} · {new Date(item.createdAt).toLocaleString()}</p>
      <p className="text-xs text-ink-3">{item.action === 'save' ? 'Changed' : item.action === 'defaults' ? 'Default suggestions' : 'Imported existing rules'}: {item.changedFields.map(key => labels[key as keyof Rules] || key).join(', ') || 'No rule values changed'}</p>
    </li>)}</ul></Card>}
  </div>;
}
