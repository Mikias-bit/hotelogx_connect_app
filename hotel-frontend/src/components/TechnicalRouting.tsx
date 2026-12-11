import { useEffect, useState } from 'react';
import { api, type TechnicalRouting } from '@/lib/api';
import { useApp } from '@/lib/store';
import { Button, Card } from './ui';

const labels = { remote_batteries: 'Remote controls and batteries', lamp_check: 'Simple lamp checks', tv_help: 'TV setup help', wifi_help: 'Wi-Fi access help' } as const;
const departments = ['Housekeeping', 'Maintenance'] as const;
const weekdays = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
export function TechnicalRoutingSettings({ availabilityOnly = false }: { availabilityOnly?: boolean }) {
  const [settings, setSettings] = useState<TechnicalRouting | null>(null);
  const [busy, setBusy] = useState(false), [message, setMessage] = useState('');
  const [duration, setDuration] = useState(4);
  const timezone = useApp(s => s.hotelProfile.timezone);
  useEffect(() => { let active = true; api.getTechnicalRouting().then(data => { if (active) { setSettings(data); if (!data) setMessage('Could not load department settings.'); } }).catch(() => { if (active) setMessage('Could not load department settings.'); }); return () => { active = false; }; }, []);
  async function save(overrides?: TechnicalRouting['availabilityOverrides']) {
    if (!settings) return;
    setBusy(true); setMessage('');
    try {
      const { housekeepingAvailable: _legacy, availabilityOverrides: _overrides, ...routes } = settings;
      const result = overrides ? await api.setTechnicalAvailability(overrides) : await api.saveTechnicalRouting(routes);
      if (!result) throw new Error('Could not save. Please refresh and try again.');
      // Changing availability must not discard unsaved manager schedule edits.
      setSettings(previous => overrides && previous ? { ...previous, availabilityOverrides: result.availabilityOverrides } : result);
      setMessage('Saved. Applies to new requests.');
    } catch (error) { setMessage(error instanceof Error ? error.message : 'Could not save.'); }
    finally { setBusy(false); }
  }
  const controls = settings && <div className="mt-3 space-y-4">
    {!availabilityOnly && <>
      <p className="text-sm text-ink-3">Set working hours in {timezone || 'the hotel local time zone'}. Enable each schedule when the hours are confirmed. An end time earlier than the start runs overnight; equal times mean a 24-hour shift.</p>
      {departments.map(department => {
        const hours = settings.departmentHours[department];
        const change = (patch: Partial<typeof hours>) => setSettings({ ...settings, departmentHours: { ...settings.departmentHours, [department]: { ...hours, ...patch } } });
        return <fieldset key={department} disabled={busy} className="space-y-2 rounded border border-line p-3"><legend className="px-1 font-medium">{department}</legend>
          <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={hours.enabled} onChange={e => change({ enabled: e.target.checked })} />Use working hours</label>
          <div className="flex flex-wrap gap-3"><label className="text-sm">Start <input aria-label={`${department} start`} type="time" required className="rounded border p-2" value={hours.start} onChange={e => change({ start: e.target.value })} /></label><label className="text-sm">End <input aria-label={`${department} end`} type="time" required className="rounded border p-2" value={hours.end} onChange={e => change({ end: e.target.value })} /></label></div>
          <div className="flex flex-wrap gap-3">{weekdays.map((day, index) => <label key={day} className="text-sm"><input type="checkbox" checked={hours.days.includes(index)} onChange={e => change({ days: e.target.checked ? [...hours.days, index].sort() : hours.days.filter(d => d !== index) })} /> {day}</label>)}</div>
          {!hours.enabled && <p className="text-xs text-ink-3">No automatic closing time. {department === 'Housekeeping' && !settings.housekeepingAvailable ? 'The previous unavailable setting remains active until you enable hours or set an override.' : 'Available unless temporarily overridden.'}</p>}
        </fieldset>;
      })}
      {Object.entries(labels).map(([key, label]) => <label key={key} className="flex flex-wrap items-center justify-between gap-2 text-sm">{label}<select aria-label={label} disabled={busy} className="rounded border border-line p-2" value={settings[key as keyof typeof labels]} onChange={e => setSettings({ ...settings, [key]: e.target.value })}><option>Housekeeping</option><option>Maintenance</option><option>Front Office</option></select></label>)}
      <Button disabled={busy} onClick={() => void save()}>Save hours and routing</Button>
    </>}
    <p className="text-sm text-ink-3">Deliveries go to Front Office when Housekeeping is off duty. Simple checks fall back from Maintenance to Housekeeping, then Front Office. Repairs stay with Maintenance; the desk is alerted when Maintenance is off duty. Safety hazards always alert the desk.</p>
    <label className="text-sm">Temporary override duration <select aria-label="Availability override duration" disabled={busy} className="rounded border p-2" value={duration} onChange={e => setDuration(Number(e.target.value))}>{[1, 2, 4, 8, 12].map(hours => <option key={hours} value={hours}>{hours} hours</option>)}</select></label>
    {departments.map(department => {
      const override = settings.availabilityOverrides[department];
      const active = override && +new Date(override.until) > Date.now();
      const hours = settings.departmentHours[department];
      return <div key={department} className="space-y-2 rounded border border-line p-3"><p className="font-medium">{department}</p>
        <p className="text-xs text-ink-3">{hours.enabled ? `${hours.days.map(d => weekdays[d]).join(', ')}: ${hours.start}?${hours.end} (${timezone})` : 'Automatic working hours are not enabled.'}</p>
        <p className="text-sm">{active ? `${override.available ? 'Available' : 'Unavailable'} until ${new Date(override.until).toLocaleString(undefined, { timeZone: timezone })} (${timezone})` : hours.enabled ? 'Following working hours' : department === 'Housekeeping' && !settings.housekeepingAvailable ? 'Unavailable (previous setting)' : 'Available'}</p>
        <div className="flex flex-wrap gap-2">{[true, false].map(available => <Button key={String(available)} size="sm" variant="outline" disabled={busy} onClick={() => void save({ [department]: { available, until: new Date(Date.now() + duration * 3600000).toISOString() } })}>{available ? 'Available now' : 'Unavailable now'}</Button>)}{override && <Button size="sm" variant="quiet" disabled={busy} onClick={() => void save({ [department]: null })}>Clear override</Button>}</div>
      </div>;
    })}
    <p className="text-xs text-ink-3">Managers configure hours in Settings. Overrides expire automatically. Existing tasks keep their department. Front Office can complete its own deliveries and simple checks without a separate handoff.</p>
  </div>;
  return <Card>{availabilityOnly ? <details><summary className="cursor-pointer font-medium">Department hours and temporary availability</summary>{controls}</details> : <><h3 className="font-medium">Department hours and guest request routing</h3>{controls}</>}<p role="status" className="mt-2 text-sm">{message || (!settings ? 'Loading?' : '')}</p></Card>;
}
