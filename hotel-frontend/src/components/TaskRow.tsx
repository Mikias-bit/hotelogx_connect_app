import { dateLabel } from '@/lib/timeline';
import { hotelDay, workDate, workPeriod, workPeriodLabels } from '@/lib/taskPeriods';
import { useState } from 'react';
import { Link } from '@tanstack/react-router';
import { transferTechnicalTask } from '@/lib/store';
import { useApp } from '@/lib/store';
import { GuestHandoffWork } from './GuestHandoffs';
import {
  Bot,
  CalendarClock,
  ClipboardList,
  Mail,
  MessageCircle,
  Server,
  UserRound,
} from "lucide-react";
import { setTaskStatus } from "@/lib/store";
import { useCurrentUser } from '@/lib/session';
import type { Task } from "@/lib/types";
import { cn } from "@/lib/utils";
import { Badge, Button, priorityTone, statusTone } from "./ui";

const DefaultSourceIcon = ClipboardList;

const sourceIcon: Record<string, React.ComponentType<{ className?: string }>> = {
  "Guest WhatsApp": MessageCircle,
  "Guest Email": Mail,
  "AI Detection": Bot,
  ai: Bot,
  whatsapp: MessageCircle,
  email: Mail,
  Manager: UserRound,
  manager: UserRound,
  "Front Office": ClipboardList,
  "front-office": ClipboardList,
  Housekeeping: ClipboardList,
  housekeeping: ClipboardList,
  "PMS event": Server,
  pms: Server,
};

export function TaskRow({ task, onOpen, showDepartment = true, showGuestFollowUp = false, managing = false }: { task: Task; onOpen?: (task: Task) => void; showDepartment?: boolean; showGuestFollowUp?: boolean; managing?: boolean }) {
  const user = useCurrentUser();
  const [transferOpen, setTransferOpen] = useState(false);
  const [findings, setFindings] = useState('');
  const [transferring, setTransferring] = useState(false);
  const [transferError, setTransferError] = useState('');
  const canTransfer = !!task.technicalCategory && ['remote_batteries', 'lamp_check', 'tv_help', 'wifi_help'].includes(task.technicalCategory) && ['Housekeeping', 'Front Office'].includes(task.department) && task.status !== 'Completed' && (['manager', 'front-office'].includes(user?.role || '') || (user?.role === 'housekeeping' && task.department === 'Housekeeping'));
  async function transfer() {
    setTransferring(true); setTransferError('');
    try { await transferTechnicalTask(task, findings); setTransferOpen(false); }
    catch (error) { setTransferError(error instanceof Error ? error.message : 'Transfer failed'); }
    finally { setTransferring(false); }
  }
  const timezone = useApp(s => s.hotelProfile.timezone);
  const sharedRequest = !!task.frontOfficeAssist && ['guest_delivery', 'remote_batteries', 'lamp_check', 'tv_help', 'wifi_help'].includes(task.technicalCategory || '');
  const deskAssisting = sharedRequest && user?.role === 'front-office';
  const canUpdate = !(task.upsellOfferId && (!task.room || (user?.role === "housekeeping" && task.department !== "Housekeeping"))) && (task.department !== "Maintenance" || deskAssisting) && !task.stale && !task.carryReviewRequired && !task.blockers?.length && !task.sourceReviewRequired && !(task.notBefore && +new Date(task.notBefore) > Date.now()) && !(['Daily report', 'Operational change'].includes(task.source) && task.department === 'Housekeeping' && user?.role === 'front-office');
  const SourceIcon = (task?.source ? sourceIcon[task.source] : undefined) ?? DefaultSourceIcon;
  const done = task?.status === "Completed";
  const housekeepingManage = task.department === 'Housekeeping' && !['Daily report', 'Operational change'].includes(task.source) && ['manager', 'housekeeping'].includes(user?.role || '');
  return (
    <li
      className={cn(
        "group flex flex-col gap-3 border-t border-line-soft px-4 py-3.5 transition-colors first:border-t-0 hover:bg-paper sm:flex-row sm:items-center",
        done && "opacity-60",
      )}
    >
      <div className="flex min-w-0 flex-1 items-start gap-3">
        {task.room ? (
          <span className="tnum mt-0.5 inline-flex h-7 min-w-11 shrink-0 items-center justify-center rounded-[7px] border border-line bg-paper-2 px-1.5 font-mono text-[12px] font-medium text-ink-2">
            {task.room}
          </span>
        ) : (
          <span className="mt-0.5 inline-flex h-7 min-w-11 shrink-0 items-center justify-center rounded-[7px] border border-dashed border-line font-mono text-[11px] text-ink-4">
            —
          </span>
        )}

        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <button
              onClick={() => onOpen?.(task)}
              className={cn("text-left text-[14px] font-medium text-ink", onOpen && "hover:text-pine-600", done && "line-through decoration-ink-4")}
            >
              {task.title}
            </button>
            <Badge tone={priorityTone(task.priority)}>{task.priority}</Badge>
            {showDepartment && <Badge tone="mute">{task.department}</Badge>}
            <Badge tone="mute">{workPeriodLabels[workPeriod(task, hotelDay(timezone || 'Europe/Amsterdam'), timezone || 'Europe/Amsterdam')]}</Badge>
            {!workDate(task, timezone || 'Europe/Amsterdam') && <span className="text-xs text-ink-3">Date unavailable</span>}
          </div>
          {showGuestFollowUp && !(task.department === 'Front Office' && ['guest_delivery', 'remote_batteries', 'lamp_check', 'tv_help', 'wifi_help'].includes(task.technicalCategory || '')) && (!task.id.startsWith('rt-') || task.department === 'Housekeeping') && <GuestHandoffWork kind={task.id.startsWith('rt-') ? 'report' : 'task'} id={task.id} conversationId={task.conversationId} />}
          {sharedRequest && !done && <p className="mt-1 text-xs text-ink-3">Front Office can help after hours. If not handled, leave open for {task.department}'s next shift. Completing this task updates both departments.</p>}
          {task.upsellOfferId && !task.room && <p className="text-sm text-amber-700">Waiting for reservation room assignment</p>}
          {task.intentEntities?.item && <p className="mt-1 text-[12.5px] font-medium text-ink-2">Requested: {task.intentEntities.quantity ?? 1} × {task.intentEntities.item}{task.intentEntities.requested_date || task.intentEntities.requested_time_text ? ` · ${[task.intentEntities.requested_date, task.intentEntities.requested_time_text].filter(Boolean).join(' ')} (timing not confirmed)` : ''}</p>}
          {task.detail && <p className={cn("mt-1 text-[12.5px] text-ink-3", task.upsellOfferId || task.technicalCategory ? "whitespace-pre-line" : "line-clamp-1")}>{task.detail}</p>}
          {done && <p className="mt-1 text-xs text-ink-3">Completed {dateLabel(task.completedAt, timezone)}</p>}
          {canTransfer && <div className="mt-2">
            <Button size="sm" variant="outline" disabled={transferring} onClick={() => setTransferOpen(!transferOpen)}>Needs Maintenance</Button>
            {transferOpen && <div className="mt-2 space-y-2">
              <label className="block text-sm">Checks performed and remaining problem<textarea className="mt-1 block w-full rounded border border-line p-2" maxLength={2000} value={findings} disabled={transferring} onChange={e => setFindings(e.target.value)} /></label>
              <Button size="sm" disabled={transferring || !findings.trim()} onClick={transfer}>Transfer task</Button>
              {transferError && <p role="alert" className="text-sm text-red-700">{transferError}</p>}
            </div>}
          </div>}
          <p className="tnum mt-1.5 flex flex-wrap items-center gap-x-2.5 gap-y-1 font-mono text-[10.5px] text-ink-4">
            <span className="inline-flex items-center gap-1">
              <SourceIcon className="size-3" />
              <span className="font-sans">{task.source}</span>
            </span>
            <span>· {dateLabel(task.createdAt, timezone)}</span>
            {task.due && (
              <span className="inline-flex items-center gap-1">
                · <CalendarClock className="size-3" /> due {task.due}
              </span>
            )}
            {task.guest && <span className="font-sans">· {task.guest}</span>}
            <span className="font-sans">· {task.assignee ?? "Unassigned"}</span>
          </p>
        </div>
      </div>

      <div className="flex shrink-0 items-center gap-2 sm:justify-end">
        <Badge tone={statusTone(task.status)} dot>
          {task.executionStatus || task.status}
        </Badge>
        {!done && housekeepingManage && !managing && (
          <Link to="/housekeeping/assignments" hash={`request-${task.id}`} className="rounded border border-line px-3 py-1.5 text-sm font-medium">Manage</Link>
        )}
        {!done && canUpdate && (!housekeepingManage || managing) && (
          <div className={cn("flex gap-1.5", !managing && "sm:opacity-0 sm:transition-opacity sm:group-hover:opacity-100")}>
            {task.status !== "In Progress" && !deskAssisting && (
              <Button size="sm" variant="quiet" onClick={() => setTaskStatus(task.id, "In Progress")}>
                Start
              </Button>
            )}
            <Button size="sm" variant="outline" onClick={() => setTaskStatus(task.id, "Completed")}>
              Complete
            </Button>
          </div>
        )}
      </div>
    </li>
  );
}
