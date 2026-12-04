import { ArrowLeft, RefreshCw, Search } from "lucide-react";
import { useEffect, useState } from "react";
import { toast } from "sonner";
import { ago, api, useLoad, useStatusFeed, type DeploymentView, type ProjectSummary, type ProjectView, type ServiceView, type StatusSnapshot } from "@/api";
import { Confirm, Dot, Empty, Field, LogView, Mono, PageHeader, Pending, StatusBadge } from "@/components/common";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";

const go = (hash: string) => (location.hash = hash);
const err = (e: unknown) => toast.error((e as Error).message);

/* ------------------------------------------------------------------ Dashboard */

export function Dashboard() {
  const { data, error, reload } = useLoad<ProjectSummary[]>(() => api("/api/projects"));
  const [live, setLive] = useState<Record<string, StatusSnapshot>>({});
  const [q, setQ] = useState("");
  useStatusFeed((list) => setLive(Object.fromEntries(list.map((p) => [p.id, p]))));
  if (!data) return <Pending error={error} />;
  const shown = data.filter((p) => p.name.toLowerCase().includes(q.toLowerCase()));

  return (
    <>
      <PageHeader title="Projects" sub="Everything Reploy manages on this PC.">
        <Button asChild>
          <a href="#/adopt">Adopt a running project</a>
        </Button>
      </PageHeader>
      {data.length === 0 ? (
        <Empty title="Nothing here yet">
          <p>Reploy can take over a compose project that is already running, without restarting it. Your apps keep running the whole time.</p>
          <Button asChild>
            <a href="#/adopt">Find running projects</a>
          </Button>
        </Empty>
      ) : (
        <div className="grid gap-4">
          <div className="flex items-center gap-2">
            <div className="relative max-w-sm flex-1">
              <Search className="absolute left-3 top-2.5 size-4 text-muted-foreground" />
              <Input className="pl-9" placeholder="Filter projects..." value={q} onChange={(e) => setQ(e.target.value)} />
            </div>
            <Button variant="outline" size="icon" onClick={reload} aria-label="Refresh">
              <RefreshCw />
            </Button>
          </div>
          <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
          {shown.map((p) => {
            const l = live[p.id];
            return (
              <a key={p.id} href={`#/p/${p.id}`} className="group">
                <Card className="h-full gap-3 transition-colors group-hover:border-foreground/30">
                  <CardHeader className="flex-row items-center justify-between gap-2">
                    <CardTitle className="truncate text-base">{p.name}</CardTitle>
                    <StatusBadge status={l?.deploying ? "building" : (l?.status ?? p.status)} />
                  </CardHeader>
                  <CardContent className="grid gap-3">
                    <Mono className="truncate">{p.workdir}</Mono>
                    <div className="flex flex-wrap gap-x-3 gap-y-1 text-xs text-muted-foreground">
                      {p.services.map((s) => (
                        <span key={s.id} className="inline-flex items-center gap-1.5">
                          <Dot status={l?.services.find((x) => x.id === s.id)?.status ?? s.status} />
                          {s.name}
                        </span>
                      ))}
                    </div>
                    <p className="text-xs text-muted-foreground">
                      {p.lastDeployment ? `Last deploy ${ago(p.lastDeployment.startedAt)}: ${p.lastDeployment.status.replace("_", " ")}` : "No deployments yet"}
                    </p>
                  </CardContent>
                </Card>
              </a>
            );
          })}
          </div>
          {shown.length === 0 ? <p className="text-sm text-muted-foreground">No project matches “{q}”.</p> : null}
        </div>
      )}
    </>
  );
}

/* ---------------------------------------------------------------------- Adopt */

interface Discovered {
  name: string;
  workdir: string;
  adopted: boolean;
  services: { name: string }[];
}

export function Adopt() {
  const { data, error } = useLoad<Discovered[]>(() => api("/api/discover"));
  const [backup, setBackup] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState<string | null>(null);

  async function adopt(name: string) {
    setBusy(name);
    try {
      go(`#/p/${(await api<{ id: string }>("/api/projects/adopt", { name, backupCmd: backup[name] ?? "" })).id}`);
    } catch (e) {
      err(e);
      setBusy(null);
    }
  }

  if (!data) return <Pending error={error} />;
  return (
    <>
      <PageHeader title="Adopt a running project" sub="Reploy reads the project from Podman and starts managing it. No container is stopped, rebuilt or recreated." />
      {data.length === 0 ? (
        <Empty title="No compose projects found">
          <p>Start your project with compose first (for example `podman compose up -d`), then come back.</p>
        </Empty>
      ) : (
        <div className="grid gap-4">
          {data.map((p) => (
            <Card key={p.name}>
              <CardHeader className="flex-row items-start justify-between gap-2">
                <div className="grid gap-1.5">
                  <CardTitle>{p.name}</CardTitle>
                  <Mono>{p.workdir || "folder unknown"}</Mono>
                </div>
                {p.adopted ? <StatusBadge status="running" /> : null}
              </CardHeader>
              <CardContent className="grid gap-4">
                <p className="text-sm text-muted-foreground">{p.services.map((s) => s.name).join(", ")}</p>
                {p.adopted ? (
                  <p className="text-sm text-muted-foreground">Already managed.</p>
                ) : (
                  <>
                    <Field
                      label="Command to run before each deploy (optional)"
                      id={`b-${p.name}`}
                      hint="Runs in the project folder. If it fails, the deploy stops before anything changes. Use it for your database backup."
                    >
                      <Input id={`b-${p.name}`} placeholder=".\deploy\backup-pava.ps1" value={backup[p.name] ?? ""} onChange={(e) => setBackup({ ...backup, [p.name]: e.target.value })} />
                    </Field>
                    <Button className="justify-self-start" disabled={busy === p.name} onClick={() => adopt(p.name)}>
                      {busy === p.name ? "Adopting..." : "Adopt"}
                    </Button>
                  </>
                )}
              </CardContent>
            </Card>
          ))}
        </div>
      )}
    </>
  );
}

/* -------------------------------------------------------------------- Project */

type Run = (key: string, path: string, body?: unknown, method?: string) => Promise<unknown>;

export function Project({ id }: { id: string }) {
  const { data: p, error, reload } = useLoad<ProjectView>(() => api(`/api/projects/${id}`), [id]);
  const [busy, setBusy] = useState<string | null>(null);

  // Refresh when the live feed says something changed for this project.
  useStatusFeed((list) => {
    const mine = list.find((x) => x.id === id);
    if (!mine || !p) return;
    const sig = (x: { status: string; services: { status: string }[] }) => x.status + x.services.map((s) => s.status).join(",");
    if (sig(mine) !== sig(p)) reload();
  });

  const run: Run = async (key, path, body, method) => {
    setBusy(key);
    try {
      const r = await api(path, body ?? (method ? undefined : {}), method);
      reload();
      return r;
    } catch (e) {
      err(e);
    } finally {
      setBusy(null);
    }
  };
  const open = async (key: string, path: string, body: unknown) => {
    const r = (await run(key, path, body)) as { id: string } | undefined;
    if (r?.id) go(`#/d/${r.id}`);
  };

  if (!p) return <Pending error={error} />;
  const latestLive = p.deployments.find((d) => d.status === "live");
  const off = !!busy || p.deploying;

  return (
    <>
      <PageHeader title={<>{p.name} <StatusBadge status={p.deploying ? "building" : p.status} /></>} sub={<Mono>{p.workdir}</Mono>}>
        <Button disabled={off} onClick={() => open("deploy", `/api/projects/${id}/deploy`, {})}>
          {p.deploying ? "Deploying..." : "Deploy"}
        </Button>
        <Button variant="outline" disabled={!!busy} onClick={() => run("restart", `/api/projects/${id}/restart`)}>
          Restart all
        </Button>
        {p.status === "stopped" ? (
          <Button variant="outline" disabled={!!busy} onClick={() => run("start", `/api/projects/${id}/start`)}>
            Start all
          </Button>
        ) : (
          <Confirm title={`Stop ${p.name}?`} description="Every service in this project will be stopped." action="Stop all" destructive onConfirm={() => run("stop", `/api/projects/${id}/stop`)}>
            <Button variant="outline" className="text-destructive" disabled={!!busy}>
              Stop all
            </Button>
          </Confirm>
        )}
      </PageHeader>

      <Tabs defaultValue="services">
        <TabsList>
          <TabsTrigger value="services">Services</TabsTrigger>
          <TabsTrigger value="deployments">Deployments</TabsTrigger>
          <TabsTrigger value="settings">Settings</TabsTrigger>
        </TabsList>

        <TabsContent value="services">
          <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
            {p.services.map((s) => (
              <ServiceCard key={s.id} s={s} busy={busy} run={run} />
            ))}
          </div>
          <p className="mt-4 text-xs text-muted-foreground">Services with “Rebuild on deploy” ticked are rebuilt from source on each deploy. Everything else is left alone.</p>
        </TabsContent>

        <TabsContent value="deployments">
          <Card>
            <CardContent>
              {p.deployments.length === 0 ? (
                <p className="text-sm text-muted-foreground">No deployments yet. Press Deploy to pull, build and replace the ticked services.</p>
              ) : (
                <Table>
                  <TableHeader>
                    <TableRow>
                      {["When", "Result", "What"].map((h) => (
                        <TableHead key={h}>{h}</TableHead>
                      ))}
                      <TableHead />
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {p.deployments.map((d) => (
                      <TableRow key={d.id}>
                        <TableCell>
                          <a className="font-medium hover:underline" href={`#/d/${d.id}`}>
                            {ago(d.startedAt)}
                          </a>
                        </TableCell>
                        <TableCell>
                          <StatusBadge status={d.status} />
                        </TableCell>
                        <TableCell>
                          {d.kind === "rollback" ? "Rollback" : "Deploy"} {d.services.join(", ")}
                          {d.commitAfter ? <Mono> {d.commitAfter.slice(0, 8)}</Mono> : null}
                          {d.error ? <div className="text-xs text-muted-foreground">{d.error}</div> : null}
                        </TableCell>
                        <TableCell className="text-right">
                          {d.kind === "deploy" && d.status === "live" && d.id !== latestLive?.id ? (
                            <Confirm
                              title="Roll back?"
                              description={`Switch back to the version from deployment ${d.id.slice(-6)}.\n\nThis does not undo database migrations that ran since then.`}
                              action="Roll back"
                              onConfirm={() => open("rollback", `/api/projects/${id}/rollback`, { targetDeployId: d.id })}
                            >
                              <Button size="sm" variant="outline" disabled={off}>
                                Roll back to this
                              </Button>
                            </Confirm>
                          ) : null}
                        </TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              )}
            </CardContent>
          </Card>
        </TabsContent>

        <TabsContent value="settings">
          <ProjectSettings p={p} onSaved={reload} />
        </TabsContent>
      </Tabs>
    </>
  );
}

function ServiceCard({ s, busy, run }: { s: ServiceView; busy: string | null; run: Run }) {
  const c = s.containers[0];
  const ports = c?.ports.filter((x) => x.hostPort).map((x) => `:${x.hostPort}`) ?? [];
  const stopped = s.status === "stopped" || s.status === "missing";
  const act = (verb: string, label: string) => (
    <Button size="sm" variant="outline" disabled={!!busy} onClick={() => run(`${verb}-${s.id}`, `/api/services/${s.id}/${verb}`)}>
      {label}
    </Button>
  );
  return (
    <Card className="gap-3">
      <CardHeader className="flex-row items-center justify-between gap-2">
        <CardTitle className="truncate">{s.name}</CardTitle>
        <StatusBadge status={s.status} />
      </CardHeader>
      <CardContent className="grid gap-3">
        <Mono className="truncate">
          {c?.image.replace(/^docker\.io\/(library\/)?/, "") ?? "No container"}
          {ports.length ? ` · ${ports.join(", ")}` : ""}
        </Mono>
        <Label className="font-normal">
          <Checkbox checked={s.deployable} onCheckedChange={(v) => run(`dep-${s.id}`, `/api/services/${s.id}`, { deployable: v === true }, "PATCH")} />
          Rebuild on deploy
        </Label>
        <div className="flex flex-wrap gap-1.5">
          <Button size="sm" variant="ghost" asChild>
            <a href={`#/l/${s.id}`}>Logs</a>
          </Button>
          {stopped ? act("start", "Start") : (
            <>
              {act("restart", "Restart")}
              {act("stop", "Stop")}
            </>
          )}
        </div>
      </CardContent>
    </Card>
  );
}

function ProjectSettings({ p, onSaved }: { p: ProjectView; onSaved: () => void }) {
  const [backup, setBackup] = useState(p.backupCmd ?? "");
  const [gitPull, setGitPull] = useState(p.gitPull);
  const dirty = backup !== (p.backupCmd ?? "") || gitPull !== p.gitPull;

  const call = (fn: () => Promise<unknown>, done: () => void) => fn().then(done, err);

  return (
    <Card>
      <CardHeader>
        <CardTitle>Deploy settings</CardTitle>
      </CardHeader>
      <CardContent className="grid gap-5">
        <Label className="font-normal">
          <Checkbox checked={gitPull} onCheckedChange={(v) => setGitPull(v === true)} />
          <span>
            Run <code className="font-mono text-xs">git pull</code> in the project folder before building
          </span>
        </Label>
        <Field label="Run before each deploy" id="backup" hint="If this fails, the deploy stops and nothing is changed.">
          <Input id="backup" value={backup} placeholder="Nothing" onChange={(e) => setBackup(e.target.value)} />
        </Field>
        <div className="flex items-center justify-between gap-2">
          <Button disabled={!dirty} onClick={() => call(() => api(`/api/projects/${p.id}`, { backupCmd: backup, gitPull }, "PATCH"), () => (toast.success("Saved"), onSaved()))}>
            Save
          </Button>
          <Confirm
            title="Stop managing this project?"
            description={`${p.name}'s containers keep running.`}
            action="Stop managing"
            destructive
            onConfirm={() => call(() => api(`/api/projects/${p.id}`, undefined, "DELETE"), () => go("#/"))}
          >
            <Button variant="link">Stop managing this project</Button>
          </Confirm>
        </div>
      </CardContent>
    </Card>
  );
}

/* ----------------------------------------------------------------- Deployment */

type Line = { ts?: number; text: string };

export function Deployment({ id }: { id: string }) {
  const [lines, setLines] = useState<Line[]>([]);
  const [status, setStatus] = useState("queued");
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState(false);
  const { data } = useLoad<DeploymentView>(() => api(`/api/deployments/${id}`), [id, done]);

  useEffect(() => {
    setLines([]);
    setDone(false);
    const es = new EventSource(`/api/deployments/${id}/stream`);
    es.onmessage = (e) => {
      const m = JSON.parse(e.data);
      if (m.type === "line") return setLines((l) => [...l, { ts: m.ts, text: m.line }]);
      setStatus(m.status);
      setError(m.error ?? null);
      if (m.done) (setDone(true), es.close());
    };
    es.onerror = () => es.close();
    return () => es.close();
  }, [id]);

  return (
    <>
      <PageHeader
        title={<>Deployment <StatusBadge status={status} /></>}
        sub={data ? `${data.kind === "rollback" ? "Rollback" : "Deploy"} of ${data.services.join(", ")}, started ${ago(data.startedAt)}` : undefined}
      >
        {data ? (
          <Button variant="outline" asChild>
            <a href={`#/p/${data.projectId}`}>
              <ArrowLeft /> Back to project
            </a>
          </Button>
        ) : null}
      </PageHeader>
      {error ? <Alert className="mb-4" variant={status === "rolled_back" ? "warning" : "destructive"}>{error}</Alert> : null}
      <LogView lines={lines} />
    </>
  );
}

/* ------------------------------------------------------------------- Logs */

export function Logs({ id }: { id: string }) {
  const [lines, setLines] = useState<Line[]>([]);
  const [follow, setFollow] = useState(true);
  const [note, setNote] = useState<string | null>(null);

  useEffect(() => {
    setLines([]);
    setNote(null);
    const es = new EventSource(`/api/services/${id}/logs?follow=${follow ? 1 : 0}&tail=300`);
    let buf: Line[] = [];
    const flush = setInterval(() => {
      if (!buf.length) return;
      const add = buf;
      buf = [];
      setLines((l) => [...l, ...add].slice(-3000));
    }, 250);
    es.onmessage = (e) => buf.push({ text: e.data });
    es.addEventListener("end", (e) => {
      setNote((e as MessageEvent).data || null);
      es.close();
    });
    es.addEventListener("error", (e) => (e as MessageEvent).data && setNote((e as MessageEvent).data));
    return () => (clearInterval(flush), es.close());
  }, [id, follow]);

  return (
    <>
      <PageHeader title="Logs" sub="Last 300 lines, then live.">
        <Label className="font-normal">
          <Checkbox checked={follow} onCheckedChange={(v) => setFollow(v === true)} /> Follow
        </Label>
        <Button variant="outline" onClick={() => history.back()}>
          <ArrowLeft /> Back
        </Button>
      </PageHeader>
      {note ? <Alert className="mb-4">{note}</Alert> : null}
      <LogView lines={lines} />
    </>
  );
}

/* ------------------------------------------------------------------- Host */

interface HostInfo {
  checks: { id: string; label: string; status: string; detail: string; fix?: string }[];
}

export function Host() {
  const { data, error, reload } = useLoad<HostInfo>(() => api("/api/host?refresh=1"));
  return (
    <>
      <PageHeader title="This PC" sub="Is this machine ready to be a server?">
        <Button variant="outline" onClick={reload}>
          <RefreshCw /> Check again
        </Button>
      </PageHeader>
      {!data ? (
        <Pending error={error} />
      ) : (
        <Card className="gap-0 py-0">
          {data.checks.map((c) => (
            <div key={c.id} className="grid gap-1 border-b p-5 last:border-0 sm:grid-cols-[100px_1fr] sm:gap-4">
              <div>
                <StatusBadge status={c.status} />
              </div>
              <div className="grid gap-1 text-sm">
                <strong>{c.label}</strong>
                <span className="text-muted-foreground">{c.detail}</span>
                {c.fix && c.status !== "pass" ? <span>{c.fix}</span> : null}
              </div>
            </div>
          ))}
        </Card>
      )}
    </>
  );
}
