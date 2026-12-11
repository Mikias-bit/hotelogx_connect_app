import { useEffect, useState } from 'react';
import { api, type TechnicalRouting } from '@/lib/api';
import { useApp } from '@/lib/store';
import { Button, Card } from './ui';

const labels = { remote_batteries: 'Remote controls and batteries', lamp_check: 'Simple lamp checks', tv_help: 'TV setup help', wifi_help: 'Wi-Fi access help' } as const;
const departments = ['Housekeeping', 'Maintenance'] as const;
const weekdays = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
export function TechnicalRoutingSettings() {
  const [settings, setSettings] = useState<TechnicalRouting | null>(null);
  const [busy, setBusy] = useState(false), [message, setMessage] = useState('');
  const timezone = useApp(s => s.hotelProfile.timezone);
  useEffect(() => { let active = true; api.getTechnicalRouting().then(data => { if (active) { setSettings(data); if (!data) setMessage('Could not load department settings.'); } }).catch(() => { if (active) setMessage('Could not load department settings.'); }); return () => { active = false; }; }, []);
  async function save() {
    if (!settings) return;
    setBusy(true); setMessage('');
    try {
      const result = await api.saveTechnicalRouting(settings);
      if (!result) throw new Error('Could not save. Please refresh and try again.');
      setSettings(result);
      setMessage('Saved. Applies to new requests.');
    } catch (error) { setMessage(error instanceof Error ? error.message : 'Could not save.'); }
    finally { setBusy(false); }
  }
  const controls = settings && <div className="mt-3 space-y-4">
      <p className="text-sm text-ink-3">Set working hours in {timezone || 'the hotel local time zone'}. Enable each schedule when the hours are confirmed. An end time earlier than the start runs overnight; equal times mean a 24-hour shift.</p>
      {departments.map(department => {
        const hours = settings.departmentHours[department];
        const change = (patch: Partial<typeof hours>) => setSettings({ ...settings, departmentHours: { ...settings.departmentHours, [department]: { ...hours, ...patch } } });
        return <fieldset key={department} disabled={busy} className="space-y-2 rounded border border-line p-3"><legend className="px-1 font-medium">{department}</legend>
          <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={hours.enabled} onChange={e => change({ enabled: e.target.checked })} />Use working hours</label>
          <div className="flex flex-wrap gap-3"><label className="text-sm">Start <input aria-label={`${department} start`} type="time" required className="rounded border p-2" value={hours.start} onChange={e => change({ start: e.target.value })} /></label><label className="text-sm">End <input aria-label={`${department} end`} type="time" required className="rounded border p-2" value={hours.end} onChange={e => change({ end: e.target.value })} /></label></div>
          <div className="flex flex-wrap gap-3">{weekdays.map((day, index) => <label key={day} className="text-sm"><input type="checkbox" checked={hours.days.includes(index)} onChange={e => change({ days: e.target.checked ? [...hours.days, index].sort() : hours.days.filter(d => d !== index) })} /> {day}</label>)}</div>
          {!hours.enabled && <p className="text-xs text-ink-3">No automatic closing time. The department is treated as available until working hours are enabled.</p>}
        </fieldset>;
      })}
      {Object.entries(labels).map(([key, label]) => <label key={key} className="flex flex-wrap items-center justify-between gap-2 text-sm">{label}<select aria-label={label} disabled={busy} className="rounded border border-line p-2" value={settings[key as keyof typeof labels]} onChange={e => setSettings({ ...settings, [key]: e.target.value })}><option>Housekeeping</option><option>Maintenance</option><option>Front Office</option></select></label>)}
      <Button disabled={busy} onClick={() => void save()}>Save hours and routing</Button>
    <p className="text-sm text-ink-3">After working hours, simple requests also appear in Front Office. The same task stays with its responsible department. If the desk completes it, it is completed everywhere; otherwise it remains open for the department's next shift.</p>
    <p className="text-xs text-ink-3">Repairs stay with Maintenance. Front Office is alerted to off-duty repairs and safety hazards.</p>
  </div>;
  return <Card><h3 className="font-medium">Department working hours and guest requests</h3>{controls}<p role="status" className="mt-2 text-sm">{message || (!settings ? 'Loading...' : '')}</p></Card>;
}
