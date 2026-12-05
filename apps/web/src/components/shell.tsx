import * as Dialog from "@radix-ui/react-dialog";
import * as Popover from "@radix-ui/react-popover";
import { GitBranch, Wrench, Activity, Box, Check, ChevronDown, ChevronRight, ChevronsUpDown, ClipboardList, House, KeyRound, Layers, LogOut, Menu, PanelLeft, Rocket, Search, Server, UserRound, X } from "lucide-react";
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Logo, ThemeSwitch } from "@/components/common";
import { Button } from "@/components/ui/button";
import { PanelContext, type PanelHost } from "@/components/ui/panel";
import { discardAndLeave, keepEditing, usePendingLeave } from "@/lib/dirty";
import { api } from "@/api";
import { cn } from "@/lib/utils";

export interface Crumb {
  label: string;
  href?: string;
  /** Siblings, shown in a searchable switcher next to the crumb. */
  menu?: { label: string; href: string; current?: boolean }[];
  /** Name of what the switcher finds, for its search box: "Find {find}..." */
  find?: string;
  /** Adds a close button after the crumb that goes here. */
  close?: string;
}

const CrumbContext = createContext<(c: Crumb[]) => void>(() => {});

/** Pages call this to describe where they are. */
export function useCrumbs(crumbs: Crumb[]) {
  const set = useContext(CrumbContext);
  const key = JSON.stringify(crumbs);
  useEffect(() => set(crumbs), [key]); // eslint-disable-line react-hooks/exhaustive-deps
}

const NAV = [
  {
    group: "Home",
    items: [
      { to: "", label: "Home", icon: House },
      { to: "projects", label: "Projects", icon: Layers, also: ["p", "s", "adopt"] },
      { to: "deployments", label: "Deployments", icon: Rocket, also: ["d"] },
      { to: "monitoring", label: "Monitoring", icon: Activity },
      { to: "containers", label: "Containers", icon: Box },
    ],
  },
  {
    group: "Settings",
    items: [
      { to: "host", label: "This PC", icon: Server },
      { to: "setup", label: "Set up this PC", icon: Wrench },
      { to: "profile", label: "Profile", icon: UserRound },
      { to: "audit", label: "Audit Logs", icon: ClipboardList },
      { to: "github", label: "Git Providers", icon: GitBranch },
      { to: "ssh-keys", label: "SSH Keys", icon: KeyRound },
    ],
  },
];

export interface User {
  username: string;
  version: string;
  signOut: () => void;
}

const Avatar = ({ name }: { name: string }) => <span className="grid size-8 shrink-0 place-items-center rounded-full bg-muted text-xs font-semibold uppercase ring-1 ring-border">{name[0]}</span>;

function AccountMenu({ user, rail }: { user: User; rail: boolean }) {
  const [open, setOpen] = useState(false);
  return (
    <Popover.Root open={open} onOpenChange={setOpen}>
      <Popover.Trigger asChild>
        <button
          type="button"
          aria-label="Account menu"
          className={cn("flex w-full items-center gap-2.5 rounded-lg p-2 text-left outline-none transition-colors hover:bg-muted focus-visible:ring-[3px] focus-visible:ring-ring/50 data-[state=open]:bg-muted", rail && "justify-center p-1")}
        >
          <Avatar name={user.username} />
          {rail ? null : (
            <>
              <span className="min-w-0 flex-1 leading-tight">
                <span className="block text-sm font-medium">Account</span>
                <span className="block truncate text-xs text-muted-foreground">{user.username}</span>
              </span>
              <ChevronsUpDown className="size-4 shrink-0 text-muted-foreground" />
            </>
          )}
        </button>
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content side={rail ? "right" : "top"} align={rail ? "end" : "center"} sideOffset={8} collisionPadding={8} className="z-[60] w-64 rounded-xl border bg-card p-2 shadow-xl outline-none">
          <div className="flex items-center gap-3 p-2">
            <Avatar name={user.username} />
            <div className="min-w-0 leading-tight">
              <p className="truncate text-sm font-semibold">{user.username}</p>
              <p className="text-xs text-muted-foreground">Administrator</p>
            </div>
          </div>
          <div className="my-1 h-px bg-border" />
          <a href="#/profile" onClick={() => setOpen(false)} className="flex items-center gap-2 rounded-md px-2 py-2 text-sm outline-none hover:bg-muted focus-visible:bg-muted">
            <UserRound className="size-4" /> Profile and password
          </a>
          <div className="my-1 h-px bg-border" />
          <p className="px-2 py-1.5 text-xs font-medium text-muted-foreground">Theme</p>
          <ThemeSwitch />
          <div className="my-1 h-px bg-border" />
          <button type="button" onClick={user.signOut} className="flex w-full items-center gap-2 rounded-md px-2 py-2 text-sm text-destructive outline-none hover:bg-destructive/10 focus-visible:bg-destructive/10">
            <LogOut className="size-4" /> Sign out
          </button>
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}

function Sidebar({ route, user, rail }: { route: string; user: User; rail: boolean }) {
  return (
    <div className="flex h-full flex-col gap-3 p-3">
      <a href="#/" title={rail ? "Circe home" : undefined} className={cn("rounded-md px-2 py-1", rail && "flex justify-center px-0")}>
        <Logo iconOnly={rail} className={cn(rail && "gap-0")} />
      </a>
      <nav className="flex-1 space-y-4 overflow-y-auto" aria-label="Main">
        {NAV.map(({ group, items }) => (
          <div key={group} className="grid gap-0.5">
            {rail ? <div className="mx-2 h-px bg-border" /> : <p className="px-3 pb-1 text-xs font-medium text-muted-foreground">{group}</p>}
            {items.map(({ to, label, icon: Icon, also }) => (
              <a
                key={to}
                href={`#/${to}`}
                title={rail ? label : undefined}
                aria-label={label}
                aria-current={route === to || also?.includes(route) ? "page" : undefined}
                className={cn("flex items-center gap-2.5 rounded-md px-3 py-2 text-sm font-medium text-muted-foreground outline-none transition-colors hover:bg-muted hover:text-foreground focus-visible:ring-[3px] focus-visible:ring-ring/50 aria-[current=page]:bg-muted aria-[current=page]:text-foreground [&_svg]:size-4 [&_svg]:shrink-0", rail && "justify-center px-0")}
              >
                <Icon />
                {rail ? null : label}
              </a>
            ))}
          </div>
        ))}
      </nav>
      <div className="border-t pt-2">
        <AccountMenu user={user} rail={rail} />
        {rail ? null : <p className="pt-1 text-center text-xs text-muted-foreground">Version v{user.version}</p>}
      </div>
    </div>
  );
}

/** Chevron next to a crumb: opens a box that searches the siblings and ticks the current one. */
function CrumbMenu({ crumb }: { crumb: Crumb }) {
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState("");
  const rows = (crumb.menu ?? []).filter((m) => m.label.toLowerCase().includes(q.trim().toLowerCase()));
  return (
    <Popover.Root open={open} onOpenChange={(o) => (setOpen(o), setQ(""))}>
      <Popover.Trigger asChild>
        <Button variant="ghost" size="icon" className="size-6" aria-label={`Switch from ${crumb.label}`}>
          <ChevronDown />
        </Button>
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content align="start" sideOffset={8} collisionPadding={8} className="z-[60] w-72 rounded-xl border bg-card p-1.5 shadow-xl outline-none">
          <div className="relative mb-1">
            <Search aria-hidden className="pointer-events-none absolute left-2.5 top-2.5 size-4 text-muted-foreground" />
            <input
              autoFocus
              value={q}
              onChange={(e) => setQ(e.target.value)}
              placeholder={`Find ${crumb.find ?? "item"}...`}
              aria-label={`Find ${crumb.find ?? "item"}`}
              className="h-9 w-full rounded-md bg-muted/60 pl-8 pr-10 text-sm outline-none placeholder:text-muted-foreground focus-visible:ring-[3px] focus-visible:ring-ring/50"
            />
            <kbd className="pointer-events-none absolute right-2 top-2 rounded border bg-background px-1.5 text-[10px] leading-5 text-muted-foreground">Esc</kbd>
          </div>
          <div className="max-h-64 overflow-y-auto">
            {rows.map((m) => (
              <a key={m.href} href={m.href} onClick={() => setOpen(false)} className={cn("flex items-center justify-between gap-2 rounded-md px-2.5 py-2 text-sm outline-none hover:bg-muted focus-visible:bg-muted", m.current && "bg-muted font-medium")}>
                <span className="truncate">{m.label}</span>
                {m.current ? <Check className="size-4 shrink-0" /> : null}
              </a>
            ))}
            {rows.length === 0 ? <p className="px-2.5 py-2 text-sm text-muted-foreground">Nothing matches.</p> : null}
          </div>
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}

/** Time on the machine that runs Circe, which is what schedules and logs use. */
function ServerClock() {
  const [skew, setSkew] = useState<{ offset: number; tz: number } | null>(null);
  const [, tick] = useState(0);
  useEffect(() => {
    api<{ now: number; tzOffsetMin: number }>("/api/ping")
      .then((p) => setSkew({ offset: p.now - Date.now(), tz: p.tzOffsetMin }))
      .catch(() => {});
    const t = setInterval(() => tick((n) => n + 1), 1000);
    return () => clearInterval(t);
  }, []);
  if (!skew) return null;
  const d = new Date(Date.now() + skew.offset + skew.tz * 60_000);
  const two = (n: number) => String(n).padStart(2, "0");
  const zone = `UTC${skew.tz < 0 ? "-" : "+"}${two(Math.floor(Math.abs(skew.tz) / 60))}:${two(Math.abs(skew.tz) % 60)}`;
  return (
    <div className="ml-auto hidden shrink-0 items-center gap-2 rounded-full border px-3 py-1 text-xs sm:flex" title="Time on the machine running Circe">
      <span>
        Server Time: <span className="tabular-nums">{`${two(d.getUTCHours())}:${two(d.getUTCMinutes())}:${two(d.getUTCSeconds())}`}</span>
      </span>
      <span className="text-muted-foreground">{zone}</span>
    </div>
  );
}

function Breadcrumbs({ crumbs }: { crumbs: Crumb[] }) {
  return (
    <nav aria-label="Breadcrumb" className="min-w-0 flex-1">
      <ol className="flex items-center gap-1 text-sm">
        {crumbs.map((c, i) => {
          const last = i === crumbs.length - 1;
          return (
            <li key={i} className={cn("flex min-w-0 items-center gap-1", i < crumbs.length - 2 && "max-sm:hidden")}>
              {i ? <ChevronRight aria-hidden className={cn("size-4 shrink-0 text-muted-foreground", i === crumbs.length - 2 && "max-sm:hidden")} /> : null}
              {c.href && !last ? (
                <a href={c.href} className="truncate rounded px-1 text-muted-foreground hover:text-foreground">
                  {c.label}
                </a>
              ) : (
                <span aria-current={last ? "page" : undefined} className="truncate px-1 font-medium">
                  {c.label}
                </span>
              )}
              {c.menu && c.menu.length > 0 ? <CrumbMenu crumb={c} /> : null}
              {c.close ? (
                <a href={c.close} aria-label={`Close ${c.label}`} title="Close" className="ml-1 rounded p-1 text-muted-foreground hover:bg-muted hover:text-foreground">
                  <X className="size-4" />
                </a>
              ) : null}
            </li>
          );
        })}
      </ol>
    </nav>
  );
}

export function Shell({ route, hash, user, children }: { route: string; hash: string; user: User; children: ReactNode }) {
  const [drawer, setDrawer] = useState(false);
  const [rail, setRail] = useState(() => {
    try {
      return localStorage.sidebar === "rail";
    } catch {
      return false;
    }
  });
  const [crumbs, setCrumbs] = useState<Crumb[]>([]);
  const [slot, setSlot] = useState<HTMLElement | null>(null);
  const [panels, setPanels] = useState(0);
  const mainRef = useRef<HTMLElement>(null);
  const savedScroll = useRef(0);
  const pending = usePendingLeave();
  const openPanel = useCallback(() => {
    setPanels((n) => {
      if (n === 0 && mainRef.current) {
        savedScroll.current = mainRef.current.scrollTop;
        mainRef.current.scrollTop = 0;
      }
      return n + 1;
    });
    return () => setPanels((n) => Math.max(0, n - 1));
  }, []);
  const host = useMemo<PanelHost>(() => ({ slot, open: openPanel }), [slot, openPanel]);
  useEffect(() => {
    if (panels === 0 && mainRef.current) mainRef.current.scrollTop = savedScroll.current;
  }, [panels]);
  useEffect(() => setDrawer(false), [hash]);
  const toggle = () => {
    try {
      localStorage.sidebar = rail ? "full" : "rail";
    } catch {}
    setRail(!rail);
  };

  return (
    <CrumbContext.Provider value={setCrumbs}>
      <PanelContext.Provider value={host}>
      <div className="flex h-dvh bg-sidebar">
        <aside className={cn("hidden shrink-0 md:block", rail ? "w-16" : "w-60")}>
          <Sidebar route={route} user={user} rail={rail} />
        </aside>
        <Dialog.Root open={drawer} onOpenChange={setDrawer}>
          <Dialog.Portal>
            <Dialog.Overlay className="fixed inset-0 z-40 bg-black/50 md:hidden" />
            <Dialog.Content aria-describedby={undefined} className="fixed inset-y-0 left-0 z-50 w-72 max-w-[85vw] bg-sidebar pb-[env(safe-area-inset-bottom)] shadow-xl outline-none transition-transform duration-200 starting:-translate-x-full md:hidden">
              <Dialog.Title className="sr-only">Navigation</Dialog.Title>
              <Sidebar route={route} user={user} rail={false} />
            </Dialog.Content>
          </Dialog.Portal>
          <div className="flex min-w-0 flex-1 md:p-2 md:pl-0">
            <div className="flex min-w-0 flex-1 flex-col overflow-hidden bg-background md:rounded-xl md:border">
              <header className="flex h-14 shrink-0 items-center gap-2 border-b px-3">
                <Dialog.Trigger asChild>
                  <Button variant="ghost" size="icon" className="md:hidden" aria-label="Open menu">
                    <Menu />
                  </Button>
                </Dialog.Trigger>
                <Button variant="ghost" size="icon" className="hidden md:inline-flex" aria-label={rail ? "Expand sidebar" : "Collapse sidebar"} onClick={toggle}>
                  <PanelLeft />
                </Button>
                <div className="h-5 w-px bg-border" />
                <Breadcrumbs crumbs={crumbs} />
                <ServerClock />
              </header>
              {pending ? (
                <div role="alert" className="flex flex-wrap items-center justify-between gap-3 border-b border-warning/40 bg-warning/10 px-4 py-2.5 text-sm">
                  <span>You have changes that are not saved. Leave this page and lose them?</span>
                  <span className="flex gap-2">
                    <Button size="sm" variant="outline" onClick={keepEditing}>
                      Keep editing
                    </Button>
                    <Button size="sm" variant="destructive" onClick={discardAndLeave}>
                      Discard and leave
                    </Button>
                  </span>
                </div>
              ) : null}
              <main ref={mainRef} className="flex-1 overflow-y-auto p-4 md:p-6">
                <div className="mx-auto w-full max-w-7xl">
                  <div hidden={panels > 0}>{children}</div>
                  <div ref={setSlot} className="[&>*:not(:last-child)]:hidden" />
                </div>
              </main>
            </div>
          </div>
        </Dialog.Root>
      </div>
      </PanelContext.Provider>
    </CrumbContext.Provider>
  );
}
