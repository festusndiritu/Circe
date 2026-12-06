import { ExternalLink, GitBranch, Lock, Unplug } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { ago, api, useLoad } from "@/api";
import { Blank, CopyButton, Field, PageHeader, Pending, SearchInput } from "@/components/common";
import { useCrumbs } from "@/components/shell";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Confirm } from "@/components/common";
import { useDirtyFlag } from "@/lib/dirty";
import { err } from "./shared";

interface Info {
  clientId: string;
  hasSecret: boolean;
  connected: boolean;
  login: string;
  quietHours: string;
}
export interface GhRepo {
  fullName: string;
  private: boolean;
  defaultBranch: string;
  cloneUrl: string;
  pushedAt: string | null;
  description: string | null;
}
interface Device {
  userCode: string;
  verificationUri: string;
  expiresIn: number;
  interval: number;
}

export function GitProviders() {
  const { data, error, reload } = useLoad<Info>(() => api("/api/github"), []);
  useCrumbs([{ label: "Git Providers" }]);
  if (!data) return <Pending error={error} />;
  return (
    <>
      <PageHeader title="Git Providers" sub="Connect GitHub to pick repositories, deploy private code and redeploy on every push." />
      <div className="grid gap-5">
        {data.connected ? <Connected info={data} onChange={reload} /> : <Connect info={data} onChange={reload} />}
        <QuietHours value={data.quietHours} onSaved={reload} />
      </div>
    </>
  );
}

function Connect({ info, onChange }: { info: Info; onChange: () => void }) {
  const [clientId, setClientId] = useState(info.clientId);
  const [secret, setSecret] = useState("");
  const [device, setDevice] = useState<Device | null>(null);
  const [token, setToken] = useState("");
  const [busy, setBusy] = useState(false);
  const dead = useRef(false);
  useDirtyFlag(clientId !== info.clientId || !!secret || !!token);
  useEffect(() => () => void (dead.current = true), []);
  // GitHub sends the browser back here; say what went wrong if it did.
  useEffect(() => {
    const e = new URLSearchParams(location.search).get("gh_error");
    if (e) {
      toast.error(e);
      history.replaceState(null, "", location.pathname + location.hash);
    }
  }, []);
  const web = !!secret.trim() || info.hasSecret;
  const callback = `${location.origin}/api/github/callback`;

  async function start() {
    setBusy(true);
    try {
      if (clientId !== info.clientId || secret) await api("/api/github/client-id", { clientId, clientSecret: secret });
      if (web) {
        // Off to GitHub in this window; it comes straight back here, signed in.
        location.href = "/api/github/authorize";
        return;
      }
      const d = await api<Device>("/api/github/device/start", {});
      setDevice(d);
      void poll(d.interval, Date.now() + d.expiresIn * 1000);
    } catch (e) {
      err(e);
    }
    setBusy(false);
  }
  async function poll(every: number, until: number) {
    while (!dead.current && Date.now() < until) {
      await new Promise((r) => setTimeout(r, every * 1000 + 300));
      if (dead.current) return;
      try {
        const r = await api<{ status: string; login?: string }>("/api/github/device/poll", {});
        if (r.status === "ok") return toast.success(`Connected as ${r.login}`), onChange();
        if (r.status === "denied") return toast.error("You declined on GitHub"), setDevice(null);
        if (r.status === "expired") return toast.error("The code expired. Start again."), setDevice(null);
      } catch (e) {
        return err(e), setDevice(null);
      }
    }
  }
  async function useToken() {
    setBusy(true);
    try {
      const r = await api<{ login: string }>("/api/github/token", { token });
      toast.success(`Connected as ${r.login}`);
      setToken("");
      onChange();
    } catch (e) {
      err(e);
    }
    setBusy(false);
  }

  return (
    <>
      <Card className="gap-4 p-5">
        <div>
          <h2 className="font-semibold">Sign in with GitHub</h2>
          <p className="text-sm text-muted-foreground">GitHub opens in this window, you approve, and you land back here connected. Circe never sees your GitHub password.</p>
        </div>
        {device ? (
          <div className="grid gap-3 rounded-xl border bg-muted/40 p-4">
            <p className="text-sm">Open GitHub and enter this code:</p>
            <div className="flex flex-wrap items-center gap-3">
              <code className="rounded-md border bg-background px-4 py-2 font-mono text-2xl tracking-widest">{device.userCode}</code>
              <CopyButton value={device.userCode} label="Copy code" />
              <Button asChild>
                <a href={device.verificationUri} target="_blank" rel="noreferrer">
                  Open GitHub <ExternalLink />
                </a>
              </Button>
            </div>
            <p className="text-xs text-muted-foreground">Waiting for you to approve. This page connects by itself when you do.</p>
            <Button variant="outline" className="justify-self-start" onClick={() => ((dead.current = true), setDevice(null), setTimeout(() => (dead.current = false), 0))}>
              Cancel
            </Button>
          </div>
        ) : (
          <form
            className="grid gap-3"
            onSubmit={(e) => {
              e.preventDefault();
              if (clientId.trim() && !busy) void start();
            }}
          >
            {info.clientId && info.hasSecret ? null : (
              <p className="rounded-lg bg-muted px-3 py-2 text-sm">
                One-time setup, about a minute. On GitHub open Settings, Developer settings, OAuth Apps, New OAuth App. Any name. Homepage: <code>{location.origin}</code>. Authorization callback URL:{" "}
                <code>{callback}</code> <CopyButton value={callback} label="Copy" />. Then press Generate a new client secret and paste both values below.
              </p>
            )}
            <Field label="Client ID" id="gh-client">
              <Input id="gh-client" autoComplete="off" value={clientId} onChange={(e) => setClientId(e.target.value)} placeholder="Ov23li..." />
            </Field>
            <Field label="Client secret" id="gh-secret" hint={info.hasSecret ? "Saved. Leave empty to keep it." : "Stored encrypted. Leave empty to use a code you type on GitHub instead (tick Enable Device Flow on the OAuth App for that)."}>
              <Input id="gh-secret" type="password" autoComplete="off" value={secret} onChange={(e) => setSecret(e.target.value)} placeholder={info.hasSecret ? "(saved)" : ""} />
            </Field>
            <Button type="submit" className="justify-self-start" disabled={busy || !clientId.trim()}>
              {web ? "Sign in with GitHub" : "Connect with a code"}
            </Button>
          </form>
        )}
      </Card>
      <Card className="gap-4 p-5">
        <div>
          <h2 className="font-semibold">Or use a token</h2>
          <p className="text-sm text-muted-foreground">
            Create a fine-grained token on GitHub with Contents: Read-only for the repositories you want (Settings, Developer settings, Fine-grained tokens). Paste it here. It is stored encrypted.
          </p>
        </div>
        <form
          className="flex flex-wrap gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            if (token.trim() && !busy) void useToken();
          }}
        >
          <Input className="min-w-64 flex-1" type="password" aria-label="GitHub token" autoComplete="off" value={token} onChange={(e) => setToken(e.target.value)} placeholder="github_pat_..." />
          <Button type="submit" variant="outline" disabled={busy || !token.trim()}>
            Use token
          </Button>
        </form>
      </Card>
    </>
  );
}

function Connected({ info, onChange }: { info: Info; onChange: () => void }) {
  const [q, setQ] = useState("");
  const { data, error } = useLoad<GhRepo[]>(() => api(`/api/github/repos?q=${encodeURIComponent(q)}`), [q]);
  return (
    <>
      <Card className="flex-row flex-wrap items-center justify-between gap-3 p-5">
        <div>
          <h2 className="font-semibold">Connected as {info.login}</h2>
          <p className="text-sm text-muted-foreground">Create a service from any repository below, from a project's Create Service screen.</p>
        </div>
        <Confirm title="Disconnect GitHub?" description="Services that deploy from GitHub cannot pull new commits until you connect again." action="Disconnect" destructive onConfirm={() => api("/api/github", undefined, "DELETE").then(onChange, err)}>
          <Button variant="outline">
            <Unplug /> Disconnect
          </Button>
        </Confirm>
      </Card>
      <div className="grid gap-3">
        <SearchInput value={q} onChange={setQ} placeholder="Search your repositories" />
        {!data ? <Pending error={error} /> : data.length === 0 ? <Blank>No repositories found.</Blank> : null}
        <div className="grid gap-2 lg:grid-cols-2">
          {(data ?? []).slice(0, 60).map((r) => (
            <Card key={r.fullName} className="gap-1 p-4">
              <p className="flex items-center gap-2 font-medium">
                {r.private ? <Lock className="size-3.5 text-muted-foreground" /> : null}
                {r.fullName}
              </p>
              {r.description ? <p className="truncate text-sm text-muted-foreground">{r.description}</p> : null}
              <p className="flex items-center gap-2 text-xs text-muted-foreground">
                <GitBranch className="size-3" /> {r.defaultBranch}
                {r.pushedAt ? ` · pushed ${ago(Date.parse(r.pushedAt))}` : ""}
              </p>
            </Card>
          ))}
        </div>
      </div>
    </>
  );
}

function QuietHours({ value, onSaved }: { value: string; onSaved: () => void }) {
  const [v, setV] = useState(value);
  useDirtyFlag(v !== value);
  return (
    <Card className="gap-3 p-5">
      <div>
        <h2 className="font-semibold">Automatic deploys</h2>
        <p className="text-sm text-muted-foreground">
          Services with Autodeploy on are checked every two minutes and deploy when their branch has a new commit. Nothing needs to be reachable from the internet. Optionally pause them for part of the day, for example while the shop is open.
        </p>
      </div>
      <form
        className="flex flex-wrap items-end gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          api("/api/autodeploy/quiet", { quietHours: v.trim() }).then(() => (toast.success("Saved"), onSaved()), err);
        }}
      >
        <Field label="No automatic deploys between (hours, server time)" id="gh-quiet" hint="Like 8-18, or 22-6 to cover midnight. Empty means never paused.">
          <Input id="gh-quiet" className="w-40" value={v} onChange={(e) => setV(e.target.value)} placeholder="8-18" />
        </Field>
        <Button type="submit" variant="outline" disabled={v === value}>
          Save
        </Button>
        <Button type="button" variant="outline" onClick={() => api<{ outcome: string }[]>("/api/autodeploy/check", {}).then((r) => toast.success(r.length ? `Checked ${r.length} service(s)` : "No services have Autodeploy on"), err)}>
          Check now
        </Button>
      </form>
    </Card>
  );
}
