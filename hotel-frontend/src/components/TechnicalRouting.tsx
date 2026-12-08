import { useEffect, useState } from 'react';
import { api, type TechnicalRouting } from '@/lib/api';
import { Button, Card } from './ui';

const labels = { remote_batteries: 'Remote controls and batteries', lamp_check: 'Simple lamp checks', tv_help: 'TV setup help', wifi_help: 'Wi-Fi access help' } as const;
export function TechnicalRoutingSettings({ availabilityOnly = false }: { availabilityOnly?: boolean }) {
  const [settings, setSettings] = useState<TechnicalRouting | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  useEffect(() => { let active = true; api.getTechnicalRouting().then(data => { if (active) { setSettings(data); if (!data) setMessage('Could not load technical routing.'); } }).catch(() => { if (active) setMessage('Could not load technical routing.'); }); return () => { active = false; }; }, []);
  async function save(availability?: boolean) {
    if (!settings) return;
    setBusy(true); setMessage('');
    try {
      const { housekeepingAvailable, ...routes } = settings;
      const result = availability === undefined ? await api.saveTechnicalRouting(routes) : await api.setTechnicalAvailability(availability);
      if (!result) throw new Error('Could not save. Please refresh and try again.');
      setSettings(previous => availability !== undefined && previous ? { ...previous, housekeepingAvailable: result.housekeepingAvailable } : result); setMessage('Saved. Applies to new requests.');
    } catch (error) { setMessage(error instanceof Error ? error.message : 'Could not save.'); }
    finally { setBusy(false); }
  }
  return <Card>
    <h3 className="font-medium">{availabilityOnly ? 'Housekeeping availability for technical checks' : 'Simple technical requests'}</h3>
    <p className="mt-1 text-sm text-ink-3">When Housekeeping is unavailable, new simple checks assigned to them go to Front Office. Repairs and safety hazards go to Maintenance.</p>
    {settings && <div className="mt-3 space-y-3">
      {!availabilityOnly && Object.entries(labels).map(([key, label]) => <label key={key} className="flex flex-wrap items-center justify-between gap-2 text-sm">{label}<select aria-label={label} disabled={busy} className="rounded border border-line p-2" value={settings[key as keyof typeof labels]} onChange={e => setSettings({ ...settings, [key]: e.target.value })}><option>Housekeeping</option><option>Front Office</option></select></label>)}
      {!availabilityOnly && <Button disabled={busy} onClick={() => save()}>Save routing</Button>}
      <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={settings.housekeepingAvailable} disabled={busy} onChange={e => save(e.target.checked)} />Housekeeping available for simple technical checks</label>
      <p className="text-xs text-ink-3">The desk manages this availability setting. Existing tasks keep their department.</p>
    </div>}
    <p role="status" className="mt-2 text-sm">{message || (!settings ? 'Loading…' : '')}</p>
  </Card>;
}
