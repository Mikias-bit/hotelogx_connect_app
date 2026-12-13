import { useEffect, useState } from 'react';
import { api } from '@/lib/api';
import { knowledgeGroups, knowledgeCategories, newKnowledgeEntry, type KnowledgeCategory, type KnowledgeEntry, type KnowledgeManagementData } from '@/lib/knowledge';
import type { KnowledgeDoc } from '@/lib/types';

const input = 'w-full rounded-lg border border-line bg-surface px-3 py-2 text-sm';
const button = 'rounded-lg border border-line px-3 py-2 text-sm disabled:opacity-50';
const dateValue = (value: string | null) => value ? new Date(new Date(value).getTime() - new Date(value).getTimezoneOffset() * 60000).toISOString().slice(0, 16) : '';

export function KnowledgeManagement() {
  const [data, setData] = useState<KnowledgeManagementData>({ entries: [], gaps: [] });
  const [docs, setDocs] = useState<KnowledgeDoc[]>([]);
  const [group, setGroup] = useState<keyof typeof knowledgeGroups>('Property knowledge');
  const [category, setCategory] = useState<KnowledgeCategory>('Hotel Information');
  const [editing, setEditing] = useState<KnowledgeEntry | null>(null);
  const [gapAnswers, setGapAnswers] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  async function load() {
    const [managed, documents] = await Promise.all([api.getKnowledgeManagement(), api.getKnowledgeDocs()]);
    if (!managed || !documents) throw new Error('Knowledge could not be loaded. Please try again.');
    setData(managed); setDocs(documents); setLoaded(true);
  }
  useEffect(() => { load().catch(e => setError(e.message)); }, []);
  async function run(action: () => Promise<unknown>, message: string) {
    setBusy(true); setError(''); setNotice('');
    try { await action(); await load(); setNotice(message); }
    catch (e) { setError(e instanceof Error ? e.message : 'The change could not be saved.'); }
    finally { setBusy(false); }
  }
  const patch = (change: Partial<KnowledgeEntry>) => setEditing(e => e && ({ ...e, ...change }));
  const config = (change: KnowledgeEntry['config']) => setEditing(e => e && ({ ...e, config: { ...e.config, ...change } }));
  const entries = data.entries.filter(e => e.category === category);
  const temporary = ['Temporary announcements', 'Service disruptions', 'Seasonal information'].includes(category);
  function add() {
    const entry = { ...newKnowledgeEntry(), category };
    if (temporary) entry.kind = 'announcement';
    if (category === 'Housekeeping service catalogue') {
      entry.kind = 'service'; entry.config = { service_id: '', available: false, complimentary: true, price: 0, currency: 'EUR', department: 'Housekeeping', requires_task: true, required_fields: ['reservation_id', 'room_number'], default_quantity: 1, requires_date: false, requires_time: false, requires_confirmation: false };
    }
    if (['Standard operating procedures', 'Complaint and escalation rules'].includes(category)) {
      entry.kind = 'rule'; entry.audience = 'staff'; entry.config = { intent: 'hk.item_request', action: 'staff_review', question: '' };
    }
    setEditing(entry);
  }
  return <div className="space-y-5">
    <p className="text-sm text-ink-3">Approved knowledge supplies facts. Structured service and workflow settings control requests. Guest identity and room assignments come from verified PMS data.</p>
    {error && <p role="alert" className="rounded-lg border border-red-300 p-3 text-sm text-red-700">{error}</p>}
    {notice && <p role="status" className="rounded-lg border border-line p-3 text-sm">{notice}</p>}
    <div className="flex flex-wrap gap-2">{Object.keys(knowledgeGroups).map(key => <button key={key} className={`${button} ${group === key ? 'bg-pine-600 text-white' : ''}`} onClick={() => { const selected = key as keyof typeof knowledgeGroups; setGroup(selected); setCategory(knowledgeGroups[selected][0]); }}>{key}</button>)}</div>
    <div className="grid gap-5 lg:grid-cols-[230px_1fr]">
      <nav aria-label="Knowledge categories" className="space-y-1">{knowledgeGroups[group].map(name => <button key={name} onClick={() => setCategory(name)} className={`block w-full rounded-lg px-3 py-2 text-left text-sm ${name === category ? 'bg-pine-600 text-white' : 'hover:bg-paper'}`}>{name}</button>)}</nav>
      <section className="space-y-3 rounded-xl border border-line bg-surface p-4">
        <div className="flex flex-wrap items-center justify-between gap-3"><h3 className="font-semibold">{category}</h3><button className={button} disabled={!loaded || busy} onClick={add}>Add entry</button></div>
        {category === 'Upsells' && <p className="text-sm text-ink-3">Product availability, quotes and charges continue to use the existing Upsells catalogue and PMS workflow.</p>}
        {!loaded ? <p className="text-sm">Loading knowledge…</p> : !entries.length && !docs.some(d => d.category === category) && <p className="text-sm text-ink-3">No sources yet. Add your hotel’s approved information; sample policies are not published automatically.</p>}
        {entries.map(entry => {
          const expired = entry.validUntil && +new Date(entry.validUntil) <= Date.now();
          const scheduled = entry.validFrom && +new Date(entry.validFrom) > Date.now();
          return <div key={entry.id} className="rounded-lg border border-line p-3">
            <div className="flex flex-wrap justify-between gap-2"><strong className="text-sm">{entry.title}</strong><span className="text-xs text-ink-3">{entry.status} · {expired ? 'Expired' : scheduled ? 'Scheduled' : entry.audience === 'staff' ? 'Staff only' : 'Guest facts'} · v{entry.version}</span></div>
            <p className="mt-2 whitespace-pre-wrap text-sm text-ink-3">{entry.content}</p>
            {entry.validUntil && <p className="mt-1 text-xs">Expires {new Date(entry.validUntil).toLocaleString()}</p>}
            <button disabled={busy} className={`${button} mt-2`} onClick={() => setEditing(structuredClone(entry))}>Edit / review</button>
          </div>;
        })}
        {docs.filter(d => d.category === category).map(doc => <div key={doc.id} className="flex items-center justify-between gap-3 rounded-lg border border-line p-3 text-sm"><span>{doc.name} <span className="text-ink-3">· Document · {doc.aiReady ? 'Indexed' : 'Not ready'}</span></span><button className={button} disabled={busy} onClick={() => run(() => api.deleteKnowledgeDoc(doc.id), 'Document removed.')}>Remove</button></div>)}
        {!temporary && <label className="block rounded-lg border border-dashed border-line p-3 text-sm">Upload an approved document (PDF, DOCX, TXT or CSV; 10 MB maximum)
          <input type="file" accept=".pdf,.docx,.txt,.csv" disabled={busy || !loaded} className="mt-2 block w-full text-sm" onChange={event => {
            const file = event.target.files?.[0]; event.target.value = '';
            if (file) run(() => api.uploadKnowledgeDoc(file, category), 'Approved document indexed.');
          }} />
        </label>}
        {temporary && <p className="text-sm text-ink-3">Use a dated announcement so the AI stops using it automatically when it expires. Dates use your browser’s local timezone.</p>}
      </section>
    </div>
    {editing && <form className="space-y-3 rounded-xl border border-line bg-surface p-4" onSubmit={event => { event.preventDefault(); run(async () => { await api.saveKnowledgeEntry(editing); setEditing(null); }, 'Knowledge entry saved.'); }}>
      <h3 className="font-semibold">{editing.id ? 'Edit knowledge' : 'New knowledge entry'}</h3>
      <div className="grid gap-3 sm:grid-cols-2">
        <label className="text-sm">Type<select className={input} value={editing.kind} onChange={e => patch({ kind: e.target.value as KnowledgeEntry['kind'], config: {} })}>{['article', 'service', 'rule', 'announcement', 'faq'].map(k => <option key={k}>{k}</option>)}</select></label>
        <label className="text-sm">Category<select className={input} value={editing.category} onChange={e => patch({ category: e.target.value as KnowledgeCategory })}>{knowledgeCategories.map(k => <option key={k}>{k}</option>)}</select></label>
      </div>
      <label className="block text-sm">Title<input className={input} required maxLength={160} value={editing.title} onChange={e => patch({ title: e.target.value })} /></label>
      <label className="block text-sm">{editing.kind === 'rule' ? 'Staff procedure / explanation' : 'Approved facts or answer'}<textarea className={input} required rows={4} maxLength={15000} value={editing.content} onChange={e => patch({ content: e.target.value })} /></label>
      <label className="block text-sm">Aliases / matching phrases (one per line)<textarea className={input} rows={2} value={editing.aliases.join('\n')} onChange={e => patch({ aliases: e.target.value.split('\n') })} placeholder="duvet&#10;blanket&#10;dekbed&#10;deken" /></label>
      {editing.kind === 'service' && <fieldset className="space-y-3 rounded-lg border border-line p-3"><legend className="text-sm font-semibold">Service settings</legend>
        <div className="grid gap-3 sm:grid-cols-2">
          <label className="text-sm">Service ID<input required className={input} value={editing.config.service_id || ''} placeholder="extra_duvet" onChange={e => config({ service_id: e.target.value })} /></label>
          <label className="text-sm">Responsible department<select className={input} value={editing.config.department || ''} required onChange={e => config({ department: e.target.value as 'Housekeeping' | 'Front Office' })}><option value="">Choose department</option><option>Housekeeping</option><option>Front Office</option></select></label>
          <label className="text-sm">Price<input className={input} required type="number" step="0.01" min={0} value={editing.config.price ?? ''} onChange={e => config({ price: Number(e.target.value) })} /></label>
          <label className="text-sm">Currency<input className={input} required maxLength={3} value={editing.config.currency || 'EUR'} onChange={e => config({ currency: e.target.value.toUpperCase() })} /></label>
          <label className="text-sm">Default quantity<input className={input} type="number" required min={1} max={9} value={editing.config.default_quantity ?? 1} onChange={e => config({ default_quantity: Number(e.target.value) })} /></label>
        </div>
        {(['available', 'complimentary', 'requires_task', 'requires_date', 'requires_time', 'requires_confirmation'] as const).map(key => <label key={key} className="mr-4 inline-flex items-center gap-2 text-sm"><input type="checkbox" checked={!!editing.config[key]} onChange={e => config({ [key]: e.target.checked })} />{{ available: 'Available', complimentary: 'Complimentary', requires_task: 'Create a task', requires_date: 'Ask for a date', requires_time: 'Ask for a time', requires_confirmation: 'Staff confirmation required' }[key]}</label>)}
        <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={editing.config.required_fields?.includes('reservation_id') ?? true} onChange={e => config({ required_fields: e.target.checked ? ['reservation_id', 'room_number'] : ['room_number'] })} />Require a verified reservation (a room is always required)</label>
        <p className="text-xs text-ink-3">Chargeable and unavailable services always require staff review. Department working hours still apply. Delivery times are requests, not guarantees.</p>
      </fieldset>}
      {editing.kind === 'rule' && <fieldset className="space-y-3 rounded-lg border border-line p-3"><legend className="text-sm font-semibold">Structured workflow rule</legend>
        <label className="block text-sm">Intent code<input className={input} required placeholder="hk.item_request or maintenance.ac_not_working" value={editing.config.intent || ''} onChange={e => config({ intent: e.target.value })} /></label>
        <label className="block text-sm">Action<select className={input} value={editing.config.action || ''} required onChange={e => config({ action: e.target.value })}><option value="">Choose action</option><option value="staff_review">Require staff review</option><option value="clarify">Ask a specific question</option><option value="allow">Use the standard workflow</option></select></label>
        {editing.config.action === 'clarify' && <label className="block text-sm">Question for the guest<input className={input} required value={editing.config.question || ''} onChange={e => config({ question: e.target.value })} /></label>}
        <p className="text-xs text-ink-3">Rules can require additional review. They cannot bypass identity checks, safety escalation, working hours or payment authorization. Written procedures are staff reference material.</p>
      </fieldset>}
      <div className="grid gap-3 sm:grid-cols-2">
        <label className="text-sm">Valid from (local time)<input className={input} type="datetime-local" value={dateValue(editing.validFrom)} onChange={e => patch({ validFrom: e.target.value ? new Date(e.target.value).toISOString() : null })} /></label>
        <label className="text-sm">Valid until (local time)<input className={input} type="datetime-local" required={editing.kind === 'announcement'} value={dateValue(editing.validUntil)} onChange={e => patch({ validUntil: e.target.value ? new Date(e.target.value).toISOString() : null })} /></label>
        <label className="text-sm">Audience<select className={input} value={editing.audience} onChange={e => patch({ audience: e.target.value as KnowledgeEntry['audience'] })}><option value="guest">Guest facts</option><option value="staff">Staff only</option></select></label>
        <label className="text-sm">Approval<select className={input} value={editing.status} onChange={e => patch({ status: e.target.value as KnowledgeEntry['status'] })}><option value="draft">Draft — not used by AI</option><option value="approved">Approved — available to AI</option><option value="archived">Archived — not used by AI</option></select></label>
      </div>
      <div className="flex gap-2"><button className={`${button} bg-pine-600 text-white`} disabled={busy} type="submit">Save entry</button><button type="button" className={button} disabled={busy} onClick={() => setEditing(null)}>Cancel</button></div>
    </form>}
    <section className="space-y-3 rounded-xl border border-line bg-surface p-4">
      <h3 className="font-semibold">Knowledge gaps</h3>
      <p className="text-sm text-ink-3">Questions the AI could not answer. Only a manager-approved answer becomes hotel knowledge.</p>
      {loaded && !data.gaps.length && <p className="text-sm text-ink-3">No unanswered questions recorded.</p>}
      {data.gaps.map(gap => <div key={gap.id} className="space-y-2 border-t border-line pt-3"><p className="text-sm font-medium">{gap.question}</p><p className="text-xs text-ink-3">{gap.occurrences} occurrence{gap.occurrences === 1 ? '' : 's'} · {gap.category}</p><textarea aria-label={`Approved answer for ${gap.question}`} className={input} rows={2} placeholder="Write the approved hotel answer" value={gapAnswers[gap.id] || ''} onChange={e => setGapAnswers(s => ({ ...s, [gap.id]: e.target.value }))} /><div className="flex gap-2"><button className={button} disabled={busy || !gapAnswers[gap.id]?.trim()} onClick={() => run(() => api.approveKnowledgeGap(gap.id, gapAnswers[gap.id], gap.category), 'Answer approved and added to hotel knowledge.')}>Approve answer</button><button className={button} disabled={busy} onClick={() => run(() => api.dismissKnowledgeGap(gap.id), 'Gap dismissed.')}>Dismiss</button></div></div>)}
    </section>
  </div>;
}
