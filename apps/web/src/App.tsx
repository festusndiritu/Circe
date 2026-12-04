import * as Dialog from "@radix-ui/react-dialog";
import { ChevronRight, Layers, LogOut, Menu, Server } from "lucide-react";
import { useEffect, useState, type ReactNode } from "react";
import { api, setUnauthorizedHandler } from "@/api";
import { AuthPage } from "@/auth";
import { Logo, ThemeToggle } from "@/components/common";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Toaster } from "@/components/ui/sonner";
import { cn } from "@/lib/utils";
import { Adopt, Dashboard, Deployment, Host, Logs, Project } from "@/pages";

interface AuthState {
  setupRequired: boolean;
  authenticated: boolean;
  username: string | null;
  version: string;
}

const ROUTES: Record<string, { crumb: string; page: (arg: string) => ReactNode }> = {
  p: { crumb: "Project", page: (id) => <Project id={id} key={id} /> },
  d: { crumb: "Deployment", page: (id) => <Deployment id={id} key={id} /> },
  l: { crumb: "Logs", page: (id) => <Logs id={id} key={id} /> },
  adopt: { crumb: "Adopt", page: () => <Adopt /> },
  host: { crumb: "This PC", page: () => <Host /> },
};

const NAV = [
  { group: "Home", items: [{ to: "", label: "Projects", icon: Layers }] },
  { group: "System", items: [{ to: "host", label: "This PC", icon: Server }] },
];

function useHash() {
  const [h, setH] = useState(location.hash);
  useEffect(() => {
    const f = () => setH(location.hash);
    addEventListener("hashchange", f);
    return () => removeEventListener("hashchange", f);
  }, []);
  return h;
}

function Sidebar({ route, auth, signOut }: { route: string; auth: AuthState; signOut: () => void }) {
  return (
    <div className="flex h-full flex-col gap-4 p-3">
      <a href="#/" className="px-2 py-1">
        <Logo />
      </a>
      <nav className="flex-1 space-y-4 overflow-y-auto">
        {NAV.map(({ group, items }) => (
          <div key={group} className="grid gap-1">
            <p className="px-3 pb-1 text-xs font-medium text-muted-foreground">{group}</p>
            {items.map(({ to, label, icon: Icon }) => (
              <a
                key={to}
                href={`#/${to}`}
                aria-current={(to === "host") === (route === "host") ? "page" : undefined}
                className="flex items-center gap-2.5 rounded-md px-3 py-2 text-sm font-medium text-muted-foreground transition-colors hover:bg-muted hover:text-foreground aria-[current=page]:bg-muted aria-[current=page]:text-foreground [&_svg]:size-4"
              >
                <Icon />
                {label}
              </a>
            ))}
          </div>
        ))}
      </nav>
      <div className="flex items-center gap-2 rounded-lg border bg-background p-2">
        <span className="grid size-8 shrink-0 place-items-center rounded-md bg-muted text-xs font-semibold uppercase">{auth.username?.[0]}</span>
        <div className="min-w-0 flex-1 leading-tight">
          <p className="truncate text-sm font-medium">{auth.username}</p>
          <p className="text-xs text-muted-foreground">v{auth.version}</p>
        </div>
        <ThemeToggle />
        <Button variant="ghost" size="icon" aria-label="Sign out" onClick={signOut}>
          <LogOut />
        </Button>
      </div>
    </div>
  );
}

export default function App() {
  const [auth, setAuth] = useState<AuthState | null>(null);
  const [offline, setOffline] = useState(false);
  const [menu, setMenu] = useState(false);
  const hash = useHash();
  const [, route = "", arg = ""] = hash.replace(/^#/, "").split("/");

  const refresh = () =>
    api<AuthState>("/api/auth/state")
      .then((a) => (setOffline(false), setAuth(a)))
      .catch(() => setOffline(true));

  useEffect(() => {
    setUnauthorizedHandler(() => setAuth((a) => (a ? { ...a, authenticated: false } : a)));
    refresh();
  }, []);
  useEffect(() => setMenu(false), [hash]);

  if (offline)
    return (
      <div className="grid min-h-dvh place-items-center p-6">
        <Alert variant="destructive" className="max-w-md">
          <p>
            Can't reach the Reploy server. Start it with <code className="font-mono">bun run dev</code> (port 7420).
          </p>
          <Button className="mt-3" size="sm" variant="outline" onClick={refresh}>
            Try again
          </Button>
        </Alert>
      </div>
    );
  if (!auth) return null;
  if (auth.setupRequired || !auth.authenticated) return <AuthPage setup={auth.setupRequired} onDone={refresh} />;

  const sidebar = (
    <Sidebar
      route={route}
      auth={auth}
      signOut={async () => {
        await api("/api/auth/logout", {});
        refresh();
      }}
    />
  );
  const current = ROUTES[route];

  return (
    <div className="flex h-dvh bg-sidebar">
      <aside className="hidden w-64 shrink-0 md:block">{sidebar}</aside>
      <Dialog.Root open={menu} onOpenChange={setMenu}>
        <Dialog.Portal>
          <Dialog.Overlay className="fixed inset-0 z-40 bg-black/50 md:hidden" />
          <Dialog.Content className="fixed inset-y-0 left-0 z-50 w-72 max-w-[85vw] bg-sidebar pb-[env(safe-area-inset-bottom)] shadow-xl outline-none transition-transform duration-200 starting:-translate-x-full md:hidden">
            <Dialog.Title className="sr-only">Navigation</Dialog.Title>
            <Dialog.Description className="sr-only">Main navigation</Dialog.Description>
            {sidebar}
          </Dialog.Content>
        </Dialog.Portal>
        <div className="flex min-w-0 flex-1 md:p-2 md:pl-0">
          <div className="flex min-w-0 flex-1 flex-col overflow-hidden bg-background md:rounded-xl md:border">
            <header className="flex h-14 shrink-0 items-center gap-2 border-b px-3 md:px-4">
              <Dialog.Trigger asChild>
                <Button variant="ghost" size="icon" className="md:hidden" aria-label="Open menu">
                  <Menu />
                </Button>
              </Dialog.Trigger>
              <nav aria-label="Breadcrumb" className="flex min-w-0 items-center gap-1.5 text-sm">
                <a href="#/" className={cn(route && route !== "host" ? "text-muted-foreground hover:text-foreground" : "font-medium")}>
                  {route === "host" ? "This PC" : "Projects"}
                </a>
                {current && route !== "host" ? (
                  <>
                    <ChevronRight className="size-4 shrink-0 text-muted-foreground" />
                    <span className="truncate font-medium">{current.crumb}</span>
                  </>
                ) : null}
              </nav>
            </header>
            <main className="flex-1 overflow-y-auto p-4 md:p-6">{(current?.page ?? (() => <Dashboard />))(arg)}</main>
          </div>
        </div>
      </Dialog.Root>
      <Toaster />
    </div>
  );
}
