import { Eye, EyeOff, Globe, Play, Plus, RefreshCw, Rocket, Square, Trash2 } from "lucide-react";
import { useEffect, useState } from "react";
import { toast } from "sonner";
import { ago, api, bytes, useLoad, type BackupJob, type BackupRun, type Domain, type ProjectView, type ServiceView } from "@/api";
import { Blank, Confirm, Field, IconButton, LogView, Mono, Pending, SearchInput, Section, StatusBadge } from "@/components/common";
import { JobDialog, JobList, RunHistory } from "@/components/backups";
import { DeploymentTable } from "@/components/deployments";
import { AddDomain, DomainCard } from "@/components/domains";
import { useCrumbs } from "@/components/shell";
import { Alert } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { FormDialog } from "@/components/ui/dialog";
import { FilterMenu, Select } from "@/components/ui/dropdown";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { KIND_ICON, useProject } from "./project";
import { err, go, matches, options, passes } from "./shared";

export function Service({ projectId, id, tab }: { projectId: string; id: string; tab: string }) {
  const { p, error, busy, act, deploy, projectCrumb } = useProject(projectId);
  const s = p?.services.find((x) => x.id === id);
  useCrumbs([
    { label: "Projects", href: "#/" },
    projectCrumb,
    { label: s?.name ?? "...", menu: p?.services.map((x) => ({ label: x.name, href: `#/s/${projectId}/${x.id}` })) },
  ]);
  if (!p) return <Pending error={error} />;
  if (!s) return <Alert variant="destructive">That service is not part of this project.</Alert>;

  const web = s.kind === "app" || s.kind === "proxy";
  const tabs = [
    ["general", "General"],
    ["environment", "Environment"],
    ...(web ? [["domains", "Domains"]] : []),
    ["deployments", "Deployments"],
    ["logs", "Logs"],
    ["monitoring", "Monitoring"],
    ...(s.kind === "database" ? [["backups", "Backups"]] : []),
  ] as [string, string][];
  const current = tabs.some(([v]) => v === tab) ? tab : "general";
  const Icon = KIND_ICON[s.kind];
  const off = busy || p.deploying;

  return (
    <div className="grid gap-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex min-w-0 items-center gap-3">
          <Icon className="size-6 shrink-0" />
          <div className="min-w-0">
            <h1 className="flex items-center gap-3 text-2xl font-semibold tracking-tight">
              <span className="truncate">{s.name}</span>
              <StatusBadge status={s.status} />
            </h1>
            <Mono>{s.containers[0]?.name ?? "No container"}</Mono>
          </div>
        </div>
        <Badge className="capitalize">{s.kind}</Badge>
      </div>
      <Tabs value={current} onValueChange={(t) => go(`#/s/${projectId}/${id}/${t}`)}>
        <TabsList className="w-full justify-start">
          {tabs.map(([v, label]) => (
            <TabsTrigger key={v} value={v}>
              {label}
            </TabsTrigger>
          ))}
        </TabsList>
        <TabsContent value="general">
          <General p={p} s={s} off={off} act={act} deploy={() => deploy("deploy", { services: [s.name] })} />
        </TabsContent>
        <TabsContent value="environment">
          <Environment s={s} />
        </TabsContent>
        <TabsContent value="domains">
          <ServiceDomains s={s} />
        </TabsContent>
        <TabsContent value="deployments">
          <Section title="Deployments" sub={`Deploys that included ${s.name}.`}>
            <DeploymentTable rows={p.deployments.filter((d) => d.services.includes(s.name))} disabled={off} onRollback={(targetDeployId) => deploy("rollback", { targetDeployId })} />
          </Section>
        </TabsContent>
        <TabsContent value="logs">
          <Logs id={s.id} />
        </TabsContent>
        <TabsContent value="monitoring">
          <ServiceStats id={s.id} />
        </TabsContent>
        <TabsContent value="backups">
          <ServiceBackups s={s} />
        </TabsContent>
      </Tabs>
    </div>
  );
}

function General({ p, s, off, act, deploy }: { p: ProjectView; s: ServiceView; off: boolean; act: ReturnType<typeof useProject>["act"]; deploy: () => void }) {
  const stopped = s.status === "stopped" || s.status === "missing";
  const verb = (v: string, done: string) => act(() => api(`/api/services/${s.id}/${v}`, {}), done);
  const c = s.containers[0];
  const facts: [string, string][] = [
    ["Image", c?.image ?? "None"],
    ["State", c ? `${c.state}${c.health !== "none" ? `, ${c.health}` : ""}` : "Missing"],
    ["Started", c && c.startedAt > 1e9 ? ago(c.startedAt * 1000) : "Unknown"],
    ["Published ports", c?.ports.filter((x) => x.hostPort).map((x) => `${x.hostPort} → ${x.containerPort}`).join(", ") || "None"],
    ["Depends on", s.dependsOn.join(", ") || "Nothing"],
    ["Project folder", p.workdir],
  ];
  return (
    <div className="grid gap-4">
      <Section title="Deploy settings">
        <div className="flex flex-wrap items-center gap-2">
          <Button disabled={off || !s.deployable} title={s.deployable ? undefined : "Turn on Rebuild on deploy first"} onClick={deploy}>
            <Rocket /> Deploy
          </Button>
          {stopped ? (
            <Button variant="outline" disabled={off} onClick={() => verb("start", "Started")}>
              <Play /> Start
            </Button>
          ) : (
            <>
              <Button variant="outline" disabled={off} onClick={() => verb("restart", "Restarted")}>
                <RefreshCw /> Restart
              </Button>
              <Confirm title={`Stop ${s.name}?`} description="It stays stopped until you start it again." action="Stop" destructive onConfirm={() => verb("stop", "Stopped")}>
                <Button variant="outline" className="text-destructive" disabled={off}>
                  <Square /> Stop
                </Button>
              </Confirm>
            </>
          )}
          <Label className="ml-auto h-9 rounded-md border px-3 font-normal">
            Rebuild on deploy
            <Switch checked={s.deployable} disabled={off} onCheckedChange={(deployable) => act(() => api(`/api/services/${s.id}`, { deployable }, "PATCH"))} />
          </Label>
        </div>
      </Section>
      <Section title="Container">
        <dl className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {facts.map(([k, v]) => (
            <div key={k} className="min-w-0">
              <dt className="text-xs font-medium text-muted-foreground">{k}</dt>
              <dd className="break-words text-sm">{v}</dd>
            </div>
          ))}
        </dl>
      </Section>
    </div>
  );
}

interface EnvInfo {
  vars: { key: string; scope: "runtime" | "build"; updatedAt: number }[];
  dirty: boolean;
}

function Environment({ s }: { s: ServiceView }) {
  const { data, error, reload } = useLoad<EnvInfo>(() => api(`/api/services/${s.id}/env`), [s.id]);
  const [q, setQ] = useState("");
  const [scopes, setScopes] = useState<string[]>([]);
  const [adding, setAdding] = useState(false);
  const [text, setText] = useState("");
  const [scope, setScope] = useState("runtime");
  const [revealing, setRevealing] = useState<EnvInfo["vars"][number] | null>(null);
  const [password, setPassword] = useState("");
  const [shown, setShown] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  if (!data) return <Pending error={error} />;
  const rows = data.vars.filter((v) => matches(q, v.key) && passes(scopes, v.scope));
  const idOf = (v: { key: string; scope: string }) => `${v.scope}:${v.key}`;
  const run = async (fn: () => Promise<unknown>) => {
    setBusy(true);
    try {
      await fn();
    } catch (e) {
      err(e);
    }
    setBusy(false);
    reload();
  };
  const closeReveal = () => (setRevealing(null), setPassword(""));

  return (
    <Section
      title="Environment"
      sub="Encrypted on disk. These override the same names in your compose file."
      actions={
        <Button onClick={() => setAdding(true)}>
          <Plus /> Add variables
        </Button>
      }
    >
      {data.dirty ? (
        <Alert variant="warning">
          <p>Changes are saved but not running yet. Runtime variables apply when the container is recreated; build variables need a deploy.</p>
          <Button size="sm" variant="outline" className="mt-2" disabled={busy} onClick={() => run(async () => (await api(`/api/services/${s.id}/apply`, {}), toast.success("Applied")))}>
            Recreate container now
          </Button>
        </Alert>
      ) : null}
      {data.vars.length === 0 ? (
        <Blank>No variables stored in Reploy. The service uses what its compose file defines.</Blank>
      ) : (
        <>
          <div className="flex flex-wrap gap-2">
            <SearchInput value={q} onChange={setQ} placeholder="Filter variables..." />
            <FilterMenu label="scopes" options={options(data.vars.map((v) => v.scope))} selected={scopes} onChange={setScopes} />
          </div>
          <Table>
            <TableHeader>
              <TableRow>
                {["Name", "Value", "Scope"].map((h) => (
                  <TableHead key={h}>{h}</TableHead>
                ))}
                <TableHead />
              </TableRow>
            </TableHeader>
            <TableBody>
              {rows.map((v) => (
                <TableRow key={idOf(v)}>
                  <TableCell className="font-mono text-xs">{v.key}</TableCell>
                  <TableCell className="max-w-64 break-all font-mono text-xs">{shown[idOf(v)] ?? "••••••••"}</TableCell>
                  <TableCell className="capitalize">{v.scope}</TableCell>
                  <TableCell className="whitespace-nowrap text-right">
                    {idOf(v) in shown ? (
                      <IconButton label={`Hide ${v.key}`} onClick={() => setShown(({ [idOf(v)]: _, ...rest }) => rest)}>
                        <EyeOff />
                      </IconButton>
                    ) : (
                      <IconButton label={`Reveal ${v.key}`} onClick={() => setRevealing(v)}>
                        <Eye />
                      </IconButton>
                    )}
                    <Confirm title={`Delete ${v.key}?`} description="The value cannot be recovered." action="Delete" destructive onConfirm={() => run(() => api(`/api/services/${s.id}/env`, v, "DELETE"))}>
                      <IconButton label={`Delete ${v.key}`}>
                        <Trash2 />
                      </IconButton>
                    </Confirm>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
          {rows.length === 0 ? <Blank>No variable matches.</Blank> : null}
        </>
      )}
      <FormDialog
        open={adding}
        onClose={() => (setAdding(false), setText(""))}
        title="Add variables"
        description="Paste one or many KEY=value lines. Existing names are overwritten."
        submit="Save variables"
        busy={busy}
        disabled={!text.trim()}
        onSubmit={() =>
          run(async () => {
            await api(`/api/services/${s.id}/env`, { text, scope });
            setAdding(false);
            setText("");
          })
        }
      >
        <Field label="Variables" id="env-text">
          <textarea
            id="env-text"
            rows={8}
            spellCheck={false}
            value={text}
            onChange={(e) => setText(e.target.value)}
            placeholder={"DATABASE_URL=postgres://...\nJWT_SECRET=..."}
            className="w-full resize-y rounded-md border bg-muted/50 p-3 font-mono text-xs outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50"
          />
        </Field>
        <Field label="Used" id="env-scope">
          <Select id="env-scope" value={scope} onChange={setScope} options={[{ value: "runtime", label: "While running" }, { value: "build", label: "While building (build argument)" }]} />
        </Field>
      </FormDialog>
      <FormDialog
        open={!!revealing}
        onClose={closeReveal}
        title={`Reveal ${revealing?.key ?? ""}`}
        description="Enter your password to show this value."
        submit="Reveal"
        busy={busy}
        disabled={!password}
        onSubmit={() =>
          run(async () => {
            const r = await api<{ value: string }>(`/api/services/${s.id}/env/reveal`, { ...revealing, password });
            setShown((x) => ({ ...x, [idOf(revealing!)]: r.value }));
            closeReveal();
          })
        }
      >
        <Field label="Password" id="env-pw">
          <Input id="env-pw" type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} />
        </Field>
      </FormDialog>
    </Section>
  );
}

function ServiceDomains({ s }: { s: ServiceView }) {
  const { data, error, reload } = useLoad<Domain[]>(() => api(`/api/domains?service=${s.id}`), [s.id]);
  const [adding, setAdding] = useState(false);
  if (!data) return <Pending error={error} />;
  return (
    <Section
      title="Domains"
      sub="Public addresses for this service, through your Cloudflare tunnel."
      actions={
        <Button onClick={() => setAdding(true)}>
          <Globe /> Add domain
        </Button>
      }
    >
      {data.length === 0 ? <Blank>No domains yet.</Blank> : null}
      <div className="grid gap-3 lg:grid-cols-2">
        {data.map((d) => (
          <DomainCard key={d.id} d={d} onChange={reload} />
        ))}
      </div>
      <AddDomain open={adding} onClose={() => setAdding(false)} services={[{ id: s.id, label: s.name }]} onSaved={reload} />
    </Section>
  );
}

function ServiceBackups({ s }: { s: ServiceView }) {
  const { data, error, reload } = useLoad<{ jobs: BackupJob[]; runs: BackupRun[] }>(() => api(`/api/backups?service=${s.id}`), [s.id]);
  const [editing, setEditing] = useState<BackupJob | "new" | null>(null);
  if (!data) return <Pending error={error} />;
  const postgres = /postgres|postgis|pgvector|timescale/.test(s.containers[0]?.image ?? "");
  if (!postgres) return <Alert>Built-in backups support PostgreSQL only for now.</Alert>;
  return (
    <div className="grid gap-4">
      <Section
        title="Backups"
        sub="Scheduled dumps of the databases in this service."
        actions={
          <Button onClick={() => setEditing("new")}>
            <Plus /> Create backup
          </Button>
        }
      >
        <JobList jobs={data.jobs} onChange={reload} onEdit={setEditing} />
      </Section>
      <Section title="History" sub="Restore any successful run.">
        <RunHistory runs={data.runs} onChange={reload} />
      </Section>
      {editing ? <JobDialog job={editing === "new" ? null : editing} services={[{ id: s.id, label: s.name }]} onClose={() => setEditing(null)} onSaved={reload} /> : null}
    </div>
  );
}

function Logs({ id }: { id: string }) {
  const [lines, setLines] = useState<{ text: string }[]>([]);
  const [follow, setFollow] = useState(true);
  const [q, setQ] = useState("");
  const [note, setNote] = useState<string | null>(null);
  useEffect(() => {
    setLines([]);
    setNote(null);
    const es = new EventSource(`/api/services/${id}/logs?follow=${follow ? 1 : 0}&tail=300`);
    let buf: { text: string }[] = [];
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
  const shown = q ? lines.filter((l) => matches(q, l.text)) : lines;
  const download = () => {
    const url = URL.createObjectURL(new Blob([shown.map((l) => l.text).join("\n")], { type: "text/plain" }));
    Object.assign(document.createElement("a"), { href: url, download: "service.log" }).click();
    URL.revokeObjectURL(url);
  };
  return (
    <Section title="Logs" sub="Last 300 lines, then live.">
      <div className="flex flex-wrap items-center gap-2">
        <SearchInput value={q} onChange={setQ} placeholder="Search logs..." />
        <Label className="h-9 rounded-md border px-3 font-normal">
          Follow <Switch checked={follow} onCheckedChange={setFollow} />
        </Label>
        <Button variant="outline" onClick={download} disabled={!shown.length}>
          Download
        </Button>
      </div>
      {note ? <Alert>{note}</Alert> : null}
      <LogView lines={shown} />
    </Section>
  );
}

export interface MonitorRow {
  projectId: string;
  projectName: string;
  serviceId: string;
  serviceName: string;
  state: string;
  stats: { cpu: number; memBytes: number; memLimitBytes: number; net: string; disk: string } | null;
}

export function useMonitoring() {
  const r = useLoad<MonitorRow[]>(() => api("/api/monitoring"));
  const reload = r.reload;
  useEffect(() => {
    const t = setInterval(() => document.visibilityState === "visible" && reload(), 5000);
    return () => clearInterval(t);
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  return r;
}

export const Stat = ({ label, value, sub }: { label: string; value: string; sub?: string }) => (
  <Card className="gap-1 p-4">
    <p className="text-xs font-medium text-muted-foreground">{label}</p>
    <p className="text-2xl font-semibold tabular-nums">{value}</p>
    {sub ? <p className="text-xs text-muted-foreground">{sub}</p> : null}
  </Card>
);

function ServiceStats({ id }: { id: string }) {
  const { data, error } = useMonitoring();
  if (!data) return <Pending error={error} />;
  const st = data.find((r) => r.serviceId === id)?.stats;
  if (!st) return <Blank>No live numbers: the container is not running.</Blank>;
  return (
    <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
      <Stat label="CPU" value={`${st.cpu.toFixed(1)}%`} />
      <Stat label="Memory" value={bytes(st.memBytes)} sub={`of ${bytes(st.memLimitBytes)}`} />
      <Stat label="Network in / out" value={st.net.split("/")[0]!.trim()} sub={`out ${st.net.split("/")[1]?.trim() ?? ""}`} />
      <Stat label="Disk read / write" value={st.disk.split("/")[0]!.trim()} sub={`write ${st.disk.split("/")[1]?.trim() ?? ""}`} />
    </div>
  );
}
