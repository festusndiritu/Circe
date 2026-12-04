import { Layers, LogOut, Server } from "lucide-react";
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
}

const ROUTES: Record<string, (arg: string) => ReactNode> = {
  p: (id) => <Project id={id} key={id} />,
  d: (id) => <Deployment id={id} key={id} />,
  l: (id) => <Logs id={id} key={id} />,
  adopt: () => <Adopt />,
  host: () => <Host />,
};

const NAV = [
  { to: "", label: "Projects", icon: Layers },
  { to: "host", label: "This PC", icon: Server },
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

export default function App() {
  const [auth, setAuth] = useState<AuthState | null>(null);
  const [offline, setOffline] = useState(false);
  const [, route = "", arg = ""] = useHash().replace(/^#/, "").split("/");

  const refresh = () =>
    api<AuthState>("/api/auth/state")
      .then((a) => (setOffline(false), setAuth(a)))
      .catch(() => setOffline(true));

  useEffect(() => {
    setUnauthorizedHandler(() => setAuth((a) => (a ? { ...a, authenticated: false } : a)));
    refresh();
  }, []);

  if (offline)
    return (
      <div className="grid min-h-screen place-items-center p-6">
        <Alert variant="destructive" className="max-w-md">
          <p>Can't reach the Reploy server. Start it with <code className="font-mono">bun run dev</code> (port 7420).</p>
          <Button className="mt-3" size="sm" variant="outline" onClick={refresh}>Try again</Button>
        </Alert>
      </div>
    );
  if (!auth) return null;
  if (auth.setupRequired || !auth.authenticated) return <AuthPage setup={auth.setupRequired} onDone={refresh} />;

  return (
    <div className="flex min-h-screen flex-col md:flex-row">
      <aside className="flex shrink-0 flex-wrap items-center gap-x-4 gap-y-2 border-b p-3 md:sticky md:top-0 md:h-screen md:w-60 md:flex-col md:items-stretch md:gap-4 md:border-b-0 md:border-r md:p-4">
        <a href="#/" className="px-2 md:py-1">
          <Logo />
        </a>
        <nav className="flex flex-1 gap-1 md:flex-col md:flex-none">
          {NAV.map(({ to, label, icon: Icon }) => (
            <a
              key={to}
              href={`#/${to}`}
              aria-current={(to === "host") === (route === "host") ? "page" : undefined}
              className={cn("flex items-center gap-2 rounded-md px-3 py-2 text-sm font-medium text-muted-foreground transition-colors hover:bg-muted hover:text-foreground aria-[current=page]:bg-muted aria-[current=page]:text-foreground [&_svg]:size-4")}
            >
              <Icon />
              {label}
            </a>
          ))}
        </nav>
        <div className="flex items-center gap-1 md:mt-auto md:justify-between md:border-t md:pt-3">
          <span className="truncate px-2 text-sm text-muted-foreground">{auth.username}</span>
          <div className="flex">
            <ThemeToggle />
            <Button
              variant="ghost"
              size="icon"
              aria-label="Sign out"
              onClick={async () => {
                await api("/api/auth/logout", {});
                refresh();
              }}
            >
              <LogOut />
            </Button>
          </div>
        </div>
      </aside>
      <main className="mx-auto w-full max-w-5xl flex-1 p-6 md:p-8">{(ROUTES[route] ?? (() => <Dashboard />))(arg)}</main>
      <Toaster />
    </div>
  );
}
