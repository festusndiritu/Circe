import * as Dialog from "@radix-ui/react-dialog";
import * as Popover from "@radix-ui/react-popover";
import { Activity, Archive, ChevronDown, ChevronRight, ChevronsUpDown, Database, Globe, History, Layers, LogOut, Menu, PanelLeft, Rocket, Server, Settings, UserRound } from "lucide-react";
import { createContext, useContext, useEffect, useState, type ReactNode } from "react";
import { Logo, ThemeSwitch } from "@/components/common";
import { Button } from "@/components/ui/button";
import { DropdownContent, DropdownItem, DropdownMenu, DropdownTrigger } from "@/components/ui/dropdown";
import { cn } from "@/lib/utils";

export interface Crumb {
  label: string;
  href?: string;
  /** Siblings, shown in a switcher next to the crumb. */
  menu?: { label: string; href: string }[];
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
      { to: "", label: "Projects", icon: Layers, also: ["p", "s", "adopt"] },
      { to: "deployments", label: "Deployments", icon: Rocket, also: ["d"] },
      { to: "databases", label: "Databases", icon: Database },
      { to: "backups", label: "Backups", icon: Archive },
      { to: "domains", label: "Domains", icon: Globe },
      { to: "monitoring", label: "Monitoring", icon: Activity },
    ],
  },
  {
    group: "System",
    items: [
      { to: "host", label: "This PC", icon: Server },
      { to: "activity", label: "Activity", icon: History },
      { to: "settings", label: "Settings", icon: Settings },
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
          <a href="#/settings" onClick={() => setOpen(false)} className="flex items-center gap-2 rounded-md px-2 py-2 text-sm outline-none hover:bg-muted focus-visible:bg-muted">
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
      <a href="#/" className={cn("px-2 py-1", rail && "flex justify-center px-0 [&>span]:text-[0px] [&>span]:gap-0 [&>span>span]:text-sm")}>
        <Logo />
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
              {c.menu && c.menu.length > 1 ? (
                <DropdownMenu>
                  <DropdownTrigger asChild>
                    <Button variant="ghost" size="icon" className="size-6" aria-label={`Switch from ${c.label}`}>
                      <ChevronDown />
                    </Button>
                  </DropdownTrigger>
                  <DropdownContent align="start">
                    {c.menu.map((m) => (
                      <DropdownItem key={m.href} asChild>
                        <a href={m.href}>{m.label}</a>
                      </DropdownItem>
                    ))}
                  </DropdownContent>
                </DropdownMenu>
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
  useEffect(() => setDrawer(false), [hash]);
  const toggle = () => {
    try {
      localStorage.sidebar = rail ? "full" : "rail";
    } catch {}
    setRail(!rail);
  };

  return (
    <CrumbContext.Provider value={setCrumbs}>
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
              </header>
              <main className="flex-1 overflow-y-auto p-4 md:p-6">
                <div className="mx-auto w-full max-w-7xl">{children}</div>
              </main>
            </div>
          </div>
        </Dialog.Root>
      </div>
    </CrumbContext.Provider>
  );
}
