import { useCallback, useEffect, useRef, useState } from 'react';
import { Smartphone } from 'lucide-react';
import { api } from '@/lib/api';
import { useCurrentUser } from '@/lib/session';
import type { WaThread } from '@/lib/types';
import { cn } from '@/lib/utils';
import { Button, Eyebrow } from './ui';

export function WhatsAppOps({ department }: { department?: 'Housekeeping' | 'Maintenance' }) {
  const user = useCurrentUser();
  const leadership = user?.role === 'manager';
  const [threads, setThreads] = useState<WaThread[]>([]), [loading, setLoading] = useState(true), [error, setError] = useState('');
  const [activeId, setActiveId] = useState(''), [sending, setSending] = useState(false), [notice, setNotice] = useState('');
  const [drafts, setDrafts] = useState<Record<string, { text: string; requestId: string }>>({});
  const sequence = useRef(0), scrollRef = useRef<HTMLDivElement>(null);
  const load = useCallback(async () => {
    if (!user?.id) return;
    const request = ++sequence.current, token = localStorage.getItem('token');
    try {
      const rows = await api.getWaThreads();
      if (!Array.isArray(rows)) throw new Error('Staff conversations could not be loaded');
      if (request === sequence.current && token === localStorage.getItem('token')) { setThreads(rows); setError(''); }
    } catch (err) { if (request === sequence.current) setError(err instanceof Error ? err.message : 'Staff conversations unavailable'); }
    finally { if (request === sequence.current) setLoading(false); }
  }, [user?.id]);
  useEffect(() => {
    setThreads([]); setDrafts({}); setNotice(''); setLoading(true); void load();
    const refresh = () => { void load(); };
    window.addEventListener('hotelogx:whatsapp-updated', refresh); window.addEventListener('focus', refresh);
    const timer = setInterval(refresh, 30000);
    return () => { sequence.current++; clearInterval(timer); window.removeEventListener('hotelogx:whatsapp-updated', refresh); window.removeEventListener('focus', refresh); };
  }, [load]);
  const visible = department ? threads.filter(t => t.department === department) : threads;
  const thread = visible.find(t => t.id === activeId) || visible[0];
  const count = thread?.messages.length ?? 0;
  useEffect(() => { if (scrollRef.current) scrollRef.current.scrollTop = scrollRef.current.scrollHeight; }, [count, thread?.id]);
  const draft = thread ? drafts[thread.id] : undefined;
  return <section className="flex h-full min-h-0 min-w-0 flex-col overflow-y-auto overscroll-contain" aria-label="Staff WhatsApp conversations">
    <div className="mb-3 flex shrink-0 items-start justify-between gap-2"><div><Eyebrow>Staff WhatsApp</Eyebrow>
      <p className="mt-1 text-[12.5px] text-ink-3">{leadership ? 'Communicate with Front Office and your housekeeping and maintenance managers or supervisors.' : 'Communicate with your workers and follow their assignments and replies.'}</p>
    </div><Button size="sm" variant="quiet" disabled={loading} onClick={() => void load()}>Refresh</Button></div>
    {error && <p role="alert" className="mb-2 text-sm text-red-700">{error}</p>}
    {notice && <p role="status" className="mb-2 text-sm">{notice}</p>}
    {!thread ? <div className="flex flex-1 flex-col items-center justify-center gap-3 p-5 text-center text-sm text-ink-3">
      <Smartphone className="size-8 text-wa" />
      <p>{loading ? 'Loading staff conversations...' : error ? 'Refresh to try loading conversations again.' : leadership ? 'No leadership contacts are configured. Add Front Office staff or department managers and supervisors in Settings ? Users & Roles ? Contact details, with their job title, phone number and WhatsApp enabled.' : 'No WhatsApp-enabled workers are registered for this department yet. Add workers and their WhatsApp numbers in Assignments.'}</p>
    </div> : <>
      <label className="mb-3 shrink-0 text-xs text-ink-3">{leadership ? 'Team contact' : 'Worker'}<select aria-label={leadership ? 'Team conversation' : 'Worker conversation'} value={thread.id} className="mt-1 w-full rounded border border-line bg-surface p-2 text-sm text-ink" onChange={e => { setActiveId(e.target.value); setNotice(''); }}>
        {visible.map(t => <option key={t.id} value={t.id}>{t.contact} â€” {t.department}{t.activeWorker === false ? ' (inactive)' : ''}</option>)}
      </select></label>
      <div className="flex min-h-[340px] flex-1 flex-col overflow-hidden rounded-card border border-line">
        <header className="shrink-0 bg-paper-2 px-3 py-2"><p className="text-sm font-semibold">{thread.contact}</p><p className="text-xs text-ink-3">+{thread.phone.replace(/^\+/, '')} Â· {thread.department}</p></header>
        <div ref={scrollRef} className="max-h-[65vh] min-h-0 flex-1 space-y-3 overflow-y-auto bg-[#efeae2] p-3">
          {!count && <p className="p-4 text-center text-sm text-ink-3">{leadership ? 'No messages yet. Messages and replies from this team contact will appear here.' : 'No messages yet. New assignments and worker replies will appear here.'}</p>}
          {thread.messages.map(message => <div key={message.id} className={cn('max-w-[92%] rounded-lg p-2.5 shadow-sm', message.from === 'staff' ? 'bg-white' : 'ml-auto bg-[#d9fdd3]')}>
            <p className="text-[10px] font-semibold text-wa">{message.from === 'staff' ? thread.contact : message.authorId ? 'Dashboard message' : 'Hotelogx assignment'}</p>
            <p className="mt-1 whitespace-pre-wrap break-words text-[12.5px]">{message.body}</p>
            {!!message.buttons?.length && <div className="mt-2 flex flex-wrap gap-1">{message.buttons.map((button, index) => <span key={index} className="rounded border border-line px-2 py-1 text-xs text-ink-3">{typeof button === 'string' ? button : button.label}</span>)}<p className="w-full text-[10px] text-ink-3">Action buttons are used by the worker on WhatsApp.</p></div>}
            <p className="mt-1 text-right text-[10px] text-ink-3">{Number.isNaN(Date.parse(message.at)) ? message.at : new Date(message.at).toLocaleString()} {message.from !== 'staff' && `Â· ${message.deliveryStatus || 'status unavailable'}`}</p>
            {message.deliveryError && <p className="mt-1 text-xs text-red-700">{message.deliveryError}</p>}
          </div>)}
          {count >= 100 && <p className="text-center text-xs text-ink-3">Showing the latest 100 messages.</p>}
        </div>
        <footer className="shrink-0 border-t border-line bg-paper-2 p-3">
          {thread.canReply ? <form className="space-y-2" onSubmit={async e => {
            e.preventDefault(); if (!draft?.text.trim() || sending || error) return;
            const selectedId = thread.id, submitted = draft, token = localStorage.getItem('token'); setSending(true); setNotice('');
            try {
              const result = await api.replyToWhatsAppThread(selectedId, submitted.text, submitted.requestId);
              if (token !== localStorage.getItem('token')) return;
              if (!result?.saved) throw new Error('Reply could not be confirmed. Retry uses the same request ID.');
              setDrafts(values => values[selectedId]?.requestId === submitted.requestId ? { ...values, [selectedId]: { text: '', requestId: crypto.randomUUID() } } : values);
              setNotice(result.deliveryStatus === 'accepted' ? 'WhatsApp accepted the message. Delivery updates appear below it.' : `Message status: ${result.deliveryStatus}. Check the conversation before sending again.`);
              await load();
            } catch (err) { if (token === localStorage.getItem('token')) setNotice(err instanceof Error ? err.message : 'Sending failed; retry to check this message.'); }
            finally { setSending(false); }
          }}>
            <textarea aria-label={leadership ? 'Message to team contact' : 'Message to worker'} placeholder={leadership ? 'Message your team contact...' : 'Message your worker...'} rows={2} maxLength={4096} className="max-h-32 w-full resize-none overflow-y-auto rounded border border-line bg-surface p-2 text-sm" disabled={sending} value={draft?.text || ''} onChange={e => setDrafts(values => ({ ...values, [thread.id]: { text: e.target.value, requestId: crypto.randomUUID() } }))} />
            <Button type="submit" size="sm" disabled={sending || !!error || !draft?.text.trim()}>{sending ? 'Sending...' : 'Send WhatsApp message'}</Button>
          </form> : <p className="text-xs text-ink-3">{thread.replyUnavailableReason || 'This conversation is read-only.'}</p>}
        </footer>
      </div>
    </>}
  </section>;
}
