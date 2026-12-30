import { GuestHandoffProvider } from '@/lib/useGuestHandoffs';
import { useEffect, useState } from "react";
import type { ReactNode } from "react";
import { Link, useNavigate, useRouterState } from "@tanstack/react-router";
import {
  Archive,
  Bell,
  BedDouble,
  ClipboardList,
  Gauge,
  LogOut,
  Menu,
  MessageSquare,
  Settings,
  Sparkles,
  TrendingUp,
  Wrench,
  X,
} from "lucide-react";
import { roleLabel, signOut, useCurrentUser, useSession } from "@/lib/session";
import { api } from '@/lib/api';
import { initBackendSync, selectors, useApp } from "@/lib/store";
import { useRealtimeSync } from "@/lib/useRealtimeSync";
import type { Role } from "@/lib/types";
import { cn } from "@/lib/utils";
import { ActivityPanel } from "./ActivityFeed";
import { Logo, Wordmark } from "./Logo";
import { WhatsAppOps } from "./WhatsAppOps";
import { Avatar, Badge, Toaster } from "./ui";

type NavItem = { to: string; label: string; icon: React.ComponentType<{ className?: string }> };

const navByRole: Record<Role, NavItem[]> = {
  manager: [
    { to: "/manager", label: "Dashboard", icon: Gauge },
    { to: "/manager/conversations", label: "Conversations", icon: MessageSquare },
    { to: "/manager/tasks", label: "Tasks", icon: ClipboardList },
    { to: "/manager/handover", label: "Shift handover", icon: ClipboardList },
    { to: "/manager/guest-messaging", label: "Guest messaging", icon: MessageSquare },
    { to: "/manager/follow-ups", label: "Follow-ups", icon: ClipboardList },
    { to: "/manager/rooms", label: "Room readiness", icon: BedDouble },
    { to: "/manager/lost-found", label: "Lost & Found", icon: Archive },
    { to: "/manager/upsells", label: "Upsells", icon: TrendingUp },
    { to: "/manager/settings", label: "Settings", icon: Settings },
  ],
  "front-office": [
    { to: "/front-office", label: "Dashboard", icon: Gauge },
    { to: "/front-office/conversations", label: "Conversations", icon: MessageSquare },
    { to: "/front-office/tasks", label: "Tasks", icon: ClipboardList },
    { to: "/front-office/handover", label: "Shift handover", icon: ClipboardList },
    { to: "/front-office/guest-messaging", label: "Guest messaging", icon: MessageSquare },
    { to: "/front-office/follow-ups", label: "Follow-ups", icon: ClipboardList },
    { to: "/front-office/rooms", label: "Room readiness", icon: BedDouble },
    { to: "/front-office/lost-found", label: "Lost & Found", icon: Archive },
  ],
  housekeeping: [
    { to: "/housekeeping", label: "Dashboard", icon: Gauge },
    { to: "/housekeeping/assignments", label: "Assignments", icon: ClipboardList },
    { to: "/housekeeping/rooms", label: "Rooms & inspections", icon: BedDouble },
    { to: "/housekeeping/tasks", label: "Tasks", icon: ClipboardList },
    { to: "/housekeeping/follow-ups", label: "Follow-ups", icon: ClipboardList },
  ],
  maintenance: [
    { to: "/maintenance", label: "Dashboard", icon: Gauge },
    { to: "/maintenance/assignments", label: "Assignments", icon: ClipboardList },
    { to: "/maintenance/issues", label: "Issues", icon: Wrench },
    { to: "/maintenance/tasks", label: "Tasks", icon: ClipboardList },
    { to: "/maintenance/follow-ups", label: "Follow-ups", icon: ClipboardList },
  ],
};

export function AppShell({
  children,
  title,
  wide,
  flush,
}: {
  children: ReactNode;
  title?: string;
  wide?: boolean;
  flush?: boolean;
}) {
  const session = useSession();
  const user = useCurrentUser();
  const showOperationsDrawer = !!user && ["manager", "front-office"].includes(user.role);
  const navigate = useNavigate();
  const pathname = useRouterState({ select: (s) => s.location.pathname });
  const escalations = useApp(selectors.escalations).length;
  const openTasks = useApp(selectors.openTasks).length;
  const hotel = useApp((s) => s.hotelProfile);
  const [mounted, setMounted] = useState(false);
  const [mobileNav, setMobileNav] = useState(false);
  const [operatorAccess, setOperatorAccess] = useState(false);
  useEffect(() => {
    let active = true;
    setOperatorAccess(false);
    if (session.ready && user?.id) api.getAccessManagementPermission().then(result => { if (active) setOperatorAccess(result?.allowed === true); }).catch(() => {});
    return () => { active = false; };
  }, [session.ready, user?.id]);
  const conversationPage = pathname.startsWith('/front-office/conversations') || pathname.startsWith('/manager/conversations');
  const [expandedNav, setExpandedNav] = useState(false);
  const compactNav = conversationPage && !expandedNav;
  const [drawer, setDrawer] = useState<null | "activity" | "whatsapp">(null);
  const currentHotelId = (user as any)?.hotelId || hotel.name || "the-taj-hotel-mydnh7";
  useRealtimeSync(currentHotelId);

  useEffect(() => {
    setMounted(true);
  }, []);

  useEffect(() => {
    if (session.ready && !session.userId) {
      if (pathname === '/manager/access-requests') sessionStorage.setItem('hotelogx.returnTo', pathname);
      navigate({ to: "/login", replace: true });
    } else if (session.ready && session.userId) {
      if (typeof initBackendSync === "function") {
        initBackendSync();
      }
    }
  }, [session.ready, session.userId, navigate]);

  useEffect(() => {
    setMobileNav(false);
    setExpandedNav(false);
  }, [pathname]);

  if (!mounted || !user) {
    return (
      <div className="grain flex min-h-dvh items-center justify-center bg-paper">
        <p className="text-[13px] text-ink-4">Loading your workspace…</p>
      </div>
    );
  }

  const userRole = (user?.role && navByRole[user.role] ? user.role : "manager") as Role;
  const nav = [...(navByRole[userRole] || navByRole.manager), ...(operatorAccess ? [{ to: '/manager/access-requests', label: 'Access & invitations', icon: ClipboardList }] : [])];
  const counterFor = (label: string) => {
    if (label === "Conversations" && escalations) return { value: escalations, tone: "urgent" as const };
    if (label === "Tasks" && openTasks) return { value: openTasks, tone: "mute" as const };
    return null;
  };

  const navList = (
    <nav className="space-y-0.5">
      {nav.map((item) => {
        const active = item.to === pathname || (item.to !== `/${userRole}` && pathname.startsWith(item.to));
        const Icon = item.icon;
        const counter = counterFor(item.label);
        return (
          <Link
            key={item.to}
            to={item.to}
            title={item.label}
            aria-label={item.label}
            className={cn(
              "relative flex items-center gap-2.5 rounded-[9px] px-2.5 py-2 text-[13.5px] transition-colors",
              active ? "bg-pine-50 font-medium text-pine-700" : "text-ink-2 hover:bg-paper-2",
            )}
          >
            {active && <span className="absolute top-1/2 -left-2.5 h-4 w-[3px] -translate-y-1/2 rounded-full bg-pine-600" />}
            <Icon className={cn("size-4 shrink-0", active ? "text-pine-600" : "text-ink-4")} />
            <span className={cn("flex-1", compactNav && "lg:hidden")}>{item.label}</span>
            {counter && (
              <span
                className={cn(
                  "tnum rounded-full px-1.5 py-px font-mono text-[10.5px]",
                  compactNav && "lg:absolute lg:-right-1 lg:-top-1",
                  counter.tone === "urgent" ? "bg-urgent-bg text-urgent" : "bg-paper-2 text-ink-3",
                )}
              >
                {counter.value}
              </span>
            )}
          </Link>
        );
      })}
    </nav>
  );

  return (
    <div className="grain min-h-dvh bg-paper">
      <div className="flex">
        {/* sidebar */}
        <aside className={cn("sticky top-0 hidden h-dvh shrink-0 flex-col border-r border-line bg-surface/70 py-5 lg:flex", compactNav ? "w-[72px] px-3" : "w-[236px] px-5")}>
          <Link to={nav[0].to} aria-label="Hotelogx dashboard" className="flex items-center gap-2.5">
            <Logo />
            {!compactNav && <Wordmark className="text-[17px]" />}
          </Link>

          {conversationPage && <button type="button" aria-label={compactNav ? 'Expand navigation' : 'Collapse navigation'} title={compactNav ? 'Expand navigation' : 'Collapse navigation'} aria-expanded={!compactNav} onClick={() => setExpandedNav(!expandedNav)} className="mt-4 flex items-center justify-center gap-2 rounded-lg p-2 text-sm text-ink-3 hover:bg-paper-2"><Menu className="size-4" />{!compactNav && 'Collapse menu'}</button>}
          <div className="mt-7 min-h-0 flex-1 overflow-y-auto">{navList}</div>

          {showOperationsDrawer && <div className="space-y-2">
            <button
              onClick={() => setDrawer("whatsapp")}
              title="WhatsApp ops layer"
              aria-label="WhatsApp ops layer"
              className="flex w-full items-center gap-2 rounded-[9px] border border-line bg-paper px-2.5 py-2 text-left text-[12.5px] text-ink-2 transition-colors hover:border-ink-4"
            >
              <MessageSquare className="size-3.5 text-wa" />
              {!compactNav && 'WhatsApp ops layer'}
            </button>
            <p className={cn("flex items-start gap-1.5 px-1 text-[10.5px] leading-snug text-ink-4", compactNav && "hidden")}>
              <Sparkles className="mt-px size-3 shrink-0 text-ai" />
              The AI is watching every channel. You only see what needs you.
            </p>
          </div>}
        </aside>

        {/* main */}
        <div className="min-w-0 flex-1">
          <header className="sticky top-0 z-30 border-b border-line bg-paper/85 backdrop-blur-md">
            <div className="flex h-14 items-center gap-3 px-4 sm:px-6">
              <button onClick={() => setMobileNav(true)} className="text-ink-3 lg:hidden">
                <Menu className="size-5" />
              </button>
              <div className="min-w-0 flex-1">
                <p className="truncate text-[14px] font-semibold text-ink">
                  {hotel.name}
                  <span className="ml-2 hidden text-[12px] font-normal text-ink-4 sm:inline">
                    {hotel.city} · {hotel.rooms} rooms
                  </span>
                </p>
                {title && <p className="truncate text-[11.5px] text-ink-4">{title}</p>}
              </div>

              <Badge tone="pine" className="hidden sm:inline-flex">
                {roleLabel[user.role]}
              </Badge>

              {showOperationsDrawer && <button
                aria-label="Open activity and staff WhatsApp"
                onClick={() => setDrawer("activity")}
                className="relative inline-flex size-9 items-center justify-center rounded-full border border-line bg-surface text-ink-3 transition-colors hover:text-ink"
              >
                <Bell className="size-4" />
                {escalations > 0 && (
                  <span className="tnum absolute -top-1 -right-1 inline-flex min-w-4 items-center justify-center rounded-full bg-urgent px-1 font-mono text-[9.5px] text-white">
                    {escalations}
                  </span>
                )}
              </button>}

              <div className="flex items-center gap-2 rounded-full border border-line bg-surface py-1 pr-1 pl-1.5">
                <Avatar initials={user.initials} size={26} />
                <span className="hidden text-[12.5px] font-medium text-ink-2 sm:inline">{user.name.split(" ")[0]}</span>
                <button
                  onClick={() => {
                    signOut();
                    navigate({ to: "/login", replace: true });
                  }}
                  title="Sign out"
                  className="inline-flex size-7 items-center justify-center rounded-full text-ink-4 transition-colors hover:bg-paper-2 hover:text-ink"
                >
                  <LogOut className="size-3.5" />
                </button>
              </div>
            </div>
          </header>

          <main className={cn(flush ? "" : "px-4 py-5 sm:px-6 sm:py-7", !wide && !flush && "mx-auto max-w-[1180px]")}>
            <GuestHandoffProvider>{children}</GuestHandoffProvider>
          </main>
        </div>
      </div>

      {/* mobile nav */}
      {mobileNav && (
        <div className="fixed inset-0 z-50 lg:hidden">
          <button className="absolute inset-0 bg-ink/25" onClick={() => setMobileNav(false)} aria-label="Close menu" />
          <div className="slide-in-right absolute inset-y-0 left-0 w-[262px] border-r border-line bg-surface px-5 py-5">
            <div className="mb-6 flex items-center justify-between">
              <Link to={nav[0].to} className="flex items-center gap-2.5">
                <Logo size={28} />
                <Wordmark className="text-[16px]" />
              </Link>
              <button onClick={() => setMobileNav(false)} className="text-ink-4">
                <X className="size-4.5" />
              </button>
            </div>
            {navList}
            {showOperationsDrawer && <button
              onClick={() => {
                setMobileNav(false);
                setDrawer("whatsapp");
              }}
              className="mt-4 flex w-full items-center gap-2 rounded-[9px] border border-line bg-paper px-2.5 py-2 text-[12.5px] text-ink-2"
            >
              <MessageSquare className="size-3.5 text-wa" />
              WhatsApp ops layer
            </button>}
          </div>
        </div>
      )}

      {/* right drawer */}
      {showOperationsDrawer && drawer && (
        <div className="fixed inset-0 z-50">
          <button className="absolute inset-0 bg-ink/20" onClick={() => setDrawer(null)} aria-label="Close panel" />
          <aside className="slide-in-right absolute inset-y-0 right-0 flex w-[min(420px,100vw)] flex-col border-l border-line bg-surface">
            <div className="flex items-center gap-1 border-b border-line px-4 py-3">
              {(["activity", "whatsapp"] as const).map((tab) => (
                <button
                  key={tab}
                  onClick={() => setDrawer(tab)}
                  className={cn(
                    "rounded-full px-2.5 py-1 text-[12.5px] font-medium transition-colors",
                    drawer === tab ? "bg-pine-50 text-pine-700" : "text-ink-3 hover:text-ink",
                  )}
                >
                  {tab === "activity" ? "AI activity" : "WhatsApp ops"}
                </button>
              ))}
              <button onClick={() => setDrawer(null)} className="ml-auto text-ink-4 transition-colors hover:text-ink">
                <X className="size-4" />
              </button>
            </div>
            <div className={cn("min-h-0 flex-1 p-4", drawer === "activity" ? "overflow-y-auto" : "overflow-hidden")}>
              {drawer === "activity" ? <ActivityPanel /> : <WhatsAppOps />}
            </div>
          </aside>
        </div>
      )}

      <Toaster />
    </div>
  );
}
