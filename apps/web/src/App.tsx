import { useEffect, useRef, useState, type ReactNode } from "react";
import { api, setUnauthorizedHandler } from "@/api";
import { AuthPage } from "@/auth";
import { Shell } from "@/components/shell";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Toaster } from "@/components/ui/sonner";
import { GitProviders } from "@/pages/github";
import { Setup } from "@/pages/setup";
import { AuditLogs, Containers, Deployments, Domains, Host, Monitoring, Profile, SshKeys } from "@/pages/system";
import { Adopt, Deployment, Home, Projects } from "@/pages/projects";
import { Project } from "@/pages/project";
import { Service } from "@/pages/service";
import { holdHashChange, installLeaveGuards } from "@/lib/dirty";

interface AuthState {
  setupRequired: boolean;
  authenticated: boolean;
  username: string | null;
  version: string;
}

const ROUTES: Record<string, (arg: string, sub: string, tab: string) => ReactNode> = {
  "": () => <Home />,
  projects: () => <Projects />,
  p: (id, env) => <Project id={id} env={env} key={id} />,
  s: (pid, sid, tab) => <Service projectId={pid} id={sid} tab={tab} key={sid} />,
  d: (id) => <Deployment id={id} key={id} />,
  adopt: () => <Adopt />,
  deployments: () => <Deployments />,
  domains: () => <Domains />,
  monitoring: () => <Monitoring />,
  containers: () => <Containers />,
  host: () => <Host />,
  profile: () => <Profile />,
  audit: () => <AuditLogs />,
  "ssh-keys": () => <SshKeys />,
  github: () => <GitProviders />,
  setup: () => <Setup />,
};

function useHash() {
  const [h, setH] = useState(location.hash);
  const last = useRef(location.hash);
  useEffect(() => installLeaveGuards(), []);
  useEffect(() => {
    const f = () => {
      // With unsaved changes the move is held, the address is put back, and the shell asks what to do.
      if (holdHashChange(location.hash, last.current)) return;
      last.current = location.hash;
      setH(location.hash);
    };
    addEventListener("hashchange", f);
    return () => removeEventListener("hashchange", f);
  }, []);
  return h;
}

export default function App() {
  const [auth, setAuth] = useState<AuthState | null>(null);
  const [offline, setOffline] = useState(false);
  const hash = useHash();
  const [, route = "", arg = "", sub = "", tab = ""] = hash.replace(/^#/, "").split("/");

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
      <div className="grid min-h-dvh place-items-center p-6">
        <Alert variant="destructive" className="max-w-md">
          <p>
            Can't reach the Circe server. Start it with <code className="font-mono">bun run dev</code> (port 7420).
          </p>
          <Button className="mt-3" size="sm" variant="outline" onClick={refresh}>
            Try again
          </Button>
        </Alert>
      </div>
    );
  if (!auth) return null;
  if (auth.setupRequired || !auth.authenticated) return <AuthPage setup={auth.setupRequired} onDone={refresh} />;

  return (
    <>
      <Shell
        route={route}
        hash={hash}
        user={{
          username: auth.username ?? "",
          version: auth.version,
          signOut: async () => {
            await api("/api/auth/logout", {});
            refresh();
          },
        }}
      >
        {(ROUTES[route] ?? (() => <Home />))(arg, sub, tab)}
      </Shell>
      <Toaster />
    </>
  );
}
