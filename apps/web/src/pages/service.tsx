import { Clock, Download, ExternalLink, Eye, EyeOff, Globe, Pause, Play, Plus, RefreshCw, Rocket, RotateCw, SquareTerminal, Square, Trash2, Hammer, GitBranch, Container as Box, Database as Db, Lock } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { ago, api, bytes, took, useLoad, useQueue, type BackupJob, type BackupRun, type DeploymentView, type Domain, type ProjectView, type ServiceView } from "@/api";
import { RestoreDialog, JobDialog, JobList, RunHistory } from "@/components/backups";
import { useDirtyFlag } from "@/lib/dirty";
import { AreaChart, Blank, Confirm, CopyButton, Dot, Field, IconButton, LOG_LEVELS, LogView, Mono, PasswordPrompt, Pending, SearchInput, Section, ServiceIcon, levelOf, type LogLevel } from "@/components/common";
import { Patches, Previews, Schedules, VolumeBackups } from "@/components/extras";
import { DeploymentDialog } from "@/components/deployments";
import { AddDomain, DomainCard } from "@/components/domains";
import { useCrumbs } from "@/components/shell";
import { Alert } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { FormPanel } from "@/components/ui/panel";
import { FilterMenu, Select } from "@/components/ui/dropdown";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { EnvEditor, envOf, useProject } from "./project";
import { err, go, matches } from "./shared";

type Act = ReturnType<typeof useProject>["act"];

export function Service({ projectId, id, tab }: { projectId: string; id: string; tab: string }) {
  const { p, error, busy, act, deploy, projectCrumb, reload } = useProject(projectId);
  const s = p?.services.find((x) => x.id === id);
  const env = p && s ? (p.environments.find((e) => e.id === s.environmentId) ?? envOf(p, "")) : null;
  useCrumbs([
    { label: "Projects", href: "#/projects" },
    projectCrumb,
    { label: env?.name ?? "...", find: "environment", href: env ? `#/p/${projectId}/${env.name}` : undefined, menu: p?.environments.map((e) => ({ label: e.name, href: `#/p/${projectId}/${e.name}`, current: e.id === env?.id })) },
    { label: s?.name ?? "...", find: "service", close: env ? `#/p/${projectId}/${env.name}` : `#/p/${projectId}`, menu: p?.services.map((x) => ({ label: x.name, href: `#/s/${projectId}/${x.id}`, current: x.id === id })) },
  ]);
  const [deleting, setDeleting] = useState(false);
  if (!p) return <Pending error={error} />;
  if (!s) return <Alert variant="destructive">That service is not part of this project.</Alert>;

  const web = s.kind === "app" || s.kind === "proxy";
  const db = s.kind === "database";
  const tabs: [string, string][] = [
    ["general", "General"],
    ["environment", "Environment"],
    ...(web ? [["domains", "Domains"] as [string, string], ["deployments", "Deployments"] as [string, string]] : []),
    ...(web && s.spec?.source === "git" ? ([["patches", "Patches"]] as [string, string][]) : []),
    ...(web && s.spec?.github && !s.spec.previewOf ? ([["previews", "Preview Deployments"]] as [string, string][]) : []),
    ...(web || db ? ([["schedules", "Schedules"], ["volumes", "Volume Backups"]] as [string, string][]) : []),
    ["logs", "Logs"],
    ["monitoring", "Monitoring"],
    ...(db ? [["backups", "Backups"] as [string, string]] : []),
    ["advanced", "Advanced"],
  ];
  const current = tabs.some(([v]) => v === tab) ? tab : "general";
  const off = busy || p.deploying;

  return (
    <div className="grid gap-4">
      <div className="flex flex-wrap items-start justify-between gap-3 rounded-xl">
        <div className="flex min-w-0 items-center gap-3">
          <span className="relative">
            <ServiceIcon kind={s.kind} engine={s.engine} className="size-8" />
            <span className="absolute -right-1 -top-1 flex rounded-full bg-background p-0.5" title={s.status}>
              <span className="flex scale-125">
                <Dot status={s.status} />
              </span>
            </span>
          </span>
          <div className="min-w-0">
            <h1 className="truncate text-2xl font-semibold tracking-tight">{s.name}</h1>
            <Mono>{s.containers[0]?.name ?? `${p.name}-${s.name}`}</Mono>
          </div>
        </div>
        <div className="flex items-center gap-2">
          <Badge className="bg-foreground text-background">This PC</Badge>
          <IconButton label={s.created ? "Delete service" : "This service comes from your compose file"} disabled={!s.created || off} onClick={() => setDeleting(true)}>
            <Trash2 />
          </IconButton>
        </div>
      </div>
      <Confirm
        open={deleting}
        onOpenChange={setDeleting}
        title={`Delete ${s.name}?`}
        description="Its container is stopped and removed, and its variables, domains and backup schedules are forgotten. Volumes stay on disk."
        action="Delete service"
        destructive
        onConfirm={() => api(`/api/services/${s.id}`, undefined, "DELETE").then(() => (toast.success("Service deleted"), go(`#/p/${projectId}/${env?.name ?? ""}`)), err)}
      />
      <Tabs value={current} onValueChange={(t) => go(`#/s/${projectId}/${id}/${t}`)}>
        <TabsList className="w-full justify-start">
          {tabs.map(([v, label]) => (
            <TabsTrigger key={v} value={v}>
              {label}
            </TabsTrigger>
          ))}
        </TabsList>
        {current === "general" ? <General p={p} s={s} off={off} act={act} deploy={deploy} onChanged={reload} /> : null}
        {current === "environment" ? <Environment s={s} /> : null}
        {current === "domains" ? <ServiceDomains s={s} /> : null}
        {current === "deployments" ? <ServiceDeployments p={p} s={s} off={off} deploy={deploy} onChanged={reload} /> : null}
        {current === "patches" ? <Patches s={s} /> : null}
        {current === "previews" ? <Previews s={s} /> : null}
        {current === "schedules" ? <Schedules s={s} /> : null}
        {current === "volumes" ? <VolumeBackups s={s} /> : null}
        {current === "logs" ? <Logs s={s} /> : null}
        {current === "monitoring" ? <ServiceStats id={s.id} /> : null}
        {current === "backups" ? <ServiceBackups s={s} /> : null}
        {current === "advanced" ? <Advanced p={p} s={s} act={act} onDelete={() => setDeleting(true)} /> : null}
      </Tabs>
    </div>
  );
}

/* ---- General -------------------------------------------------------------- */

function General({ p, s, off, act, deploy, onChanged }: { p: ProjectView; s: ServiceView; off: boolean; act: Act; deploy: ReturnType<typeof useProject>["deploy"]; onChanged: () => void }) {
  const [terminal, setTerminal] = useState(false);
  const stopped = s.status === "stopped" || s.status === "missing";
  const web = s.kind === "app" || s.kind === "proxy";
  const verb = (v: string, done: string) => act(() => api(`/api/services/${s.id}/${v}`, {}), done);
  const patch = (body: object) => act(() => api(`/api/services/${s.id}`, body, "PATCH"));
  const canDeploy = s.deployable;
  const c = s.containers[0];
  const facts: [string, string][] = [
    ["Image", c?.image ?? s.spec?.image ?? "None"],
    ["State", c ? `${c.state}${c.health !== "none" ? `, ${c.health}` : ""}` : "Not running"],
    ["Started", c && c.startedAt > 1e9 ? ago(c.startedAt * 1000) : "Unknown"],
    ["Published ports", c?.ports.filter((x) => x.hostPort).map((x) => `${x.hostPort} → ${x.containerPort}`).join(", ") || "None"],
    ["Depends on", s.dependsOn.join(", ") || "Nothing"],
    ["Project folder", p.workdir],
  ];
  return (
    <div className="grid gap-4">
      <Section title="Deploy Settings">
        <div className="flex flex-wrap items-center gap-2">
          <Button disabled={off || !canDeploy} title={canDeploy ? "Fetch the code, build and replace the container" : "Turn on Rebuild on deploy under Advanced first"} onClick={() => deploy("deploy", { services: [s.name] })}>
            <Rocket /> Deploy
          </Button>
          {stopped ? (
            <Button variant="outline" disabled={off} onClick={() => verb("start", "Started")}>
              <Play /> Start
            </Button>
          ) : (
            <Button variant="outline" disabled={off} title="Restart the container" onClick={() => verb("restart", "Reloaded")}>
              <RefreshCw /> Reload
            </Button>
          )}
          {web ? (
            <Button variant="outline" disabled={off || !canDeploy} title="Build again from the code already on disk" onClick={() => deploy("deploy", { services: [s.name], pull: false })}>
              <Hammer /> Rebuild
            </Button>
          ) : null}
          {stopped ? null : (
            <Confirm title={`Stop ${s.name}?`} description="It stays stopped until you start it again." action="Stop" destructive onConfirm={() => verb("stop", "Stopped")}>
              <Button variant="outline" className="border-destructive/40 bg-destructive/10 text-destructive hover:bg-destructive/20" disabled={off}>
                <Square /> Stop
              </Button>
            </Confirm>
          )}
          <Button variant="outline" disabled={stopped} title={stopped ? "Start the service first" : "Run a command inside the container"} onClick={() => setTerminal(true)}>
            <SquareTerminal /> Open Terminal
          </Button>
          {web ? (
            <>
              <Label className="h-9 rounded-md border px-3 font-normal" title="Redeploy when your Git provider calls the webhook on the Deployments tab">
                Autodeploy <Switch checked={s.autodeploy} disabled={off} onCheckedChange={(autodeploy) => patch({ autodeploy })} />
              </Label>
              <Label className="h-9 rounded-md border px-3 font-normal" title="Build without reusing earlier layers">
                Clean Cache <Switch checked={s.cleanCache} disabled={off} onCheckedChange={(cleanCache) => patch({ cleanCache })} />
              </Label>
            </>
          ) : null}
        </div>
      </Section>
      {s.created && s.spec?.kind === "app" ? <Provider s={s} onSaved={onChanged} /> : null}
      {s.created && s.spec?.kind === "database" ? <Credentials s={s} onSaved={onChanged} /> : null}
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
      {terminal ? <Terminal s={s} onClose={() => setTerminal(false)} /> : null}
    </div>
  );
}

/** Where an application's code comes from. */
function Provider({ s, onSaved }: { s: ServiceView; onSaved: () => void }) {
  const sp = s.spec!;
  const keys = useLoad<{ id: string; name: string }[]>(() => api("/api/ssh-keys"));
  const [source, setSource] = useState(sp.source);
  const [f, setF] = useState({ repo: sp.repo ?? "", branch: sp.branch ?? "main", buildPath: sp.buildPath ?? ".", sshKeyId: sp.sshKeyId ?? "", image: sp.image ?? "", port: sp.port ? String(sp.port) : "", watch: "" });
  const [watchPaths, setWatchPaths] = useState<string[]>(sp.watchPaths ?? []);
  const [submodules, setSubmodules] = useState(!!sp.submodules);
  const [busy, setBusy] = useState(false);
  const set = (patch: Partial<typeof f>) => setF({ ...f, ...patch });
  const input = (k: keyof typeof f) => ({ id: `pv-${k}`, value: f[k], onChange: (e: { target: { value: string } }) => set({ [k]: e.target.value } as Partial<typeof f>) });
  useDirtyFlag(
    source !== sp.source ||
      f.repo !== (sp.repo ?? "") ||
      f.branch !== (sp.branch ?? "main") ||
      f.buildPath !== (sp.buildPath ?? ".") ||
      f.sshKeyId !== (sp.sshKeyId ?? "") ||
      f.image !== (sp.image ?? "") ||
      f.port !== (sp.port ? String(sp.port) : "") ||
      f.watch !== "" ||
      JSON.stringify(watchPaths) !== JSON.stringify(sp.watchPaths ?? []) ||
      submodules !== !!sp.submodules,
  );
  const addWatch = () => f.watch.trim() && (setWatchPaths([...new Set([...watchPaths, f.watch.trim()])]), set({ watch: "" }));

  async function save() {
    setBusy(true);
    try {
      const body = source === "git" ? { type: "git", repo: f.repo, branch: f.branch, buildPath: f.buildPath, sshKeyId: f.sshKeyId || null, watchPaths, submodules, port: f.port } : { type: "docker", image: f.image, port: f.port };
      await api(`/api/services/${s.id}`, { source: body }, "PATCH");
      toast.success("Saved. Deploy to use it.");
      onSaved();
    } catch (e) {
      err(e);
    }
    setBusy(false);
  }
  return (
    <Section title="Provider" sub="Select the source of your code">
      <Tabs value={source} onValueChange={(v) => setSource(v as typeof source)}>
        <TabsList className="bg-transparent">
          <TabsTrigger value="git">
            <GitBranch className="mr-1.5 size-4" /> Git
          </TabsTrigger>
          <TabsTrigger value="docker">
            <Box className="mr-1.5 size-4" /> Docker
          </TabsTrigger>
        </TabsList>
      </Tabs>
      {source === "git" ? (
        <div className="grid gap-4">
          <div className="grid gap-4 md:grid-cols-[1fr_16rem]">
            <Field label="Repository URL" id="pv-repo">
              <Input {...input("repo")} autoComplete="off" placeholder="https://github.com/you/shop.git" />
            </Field>
            <Field label="SSH Key" id="pv-key">
              <Select id="pv-key" value={f.sshKeyId} onChange={(v) => set({ sshKeyId: v })} placeholder="Select a key" options={[{ value: "", label: "None" }, ...(keys.data ?? []).map((k) => ({ value: k.id, label: k.name }))]} />
            </Field>
          </div>
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="Branch" id="pv-branch">
              <Input {...input("branch")} />
            </Field>
            <Field label="Build Path" id="pv-buildPath" hint="Folder with the Dockerfile, relative to the repository.">
              <Input {...input("buildPath")} />
            </Field>
          </div>
          <Field label="Watch Paths" id="pv-watch" hint="Only deploy from a webhook when a changed file matches one of these, for example src/** or Dockerfile. Empty means every push.">
            <div className="flex gap-2">
              <Input {...input("watch")} placeholder="src/**" onKeyDown={(e) => e.key === "Enter" && (e.preventDefault(), addWatch())} />
              <Button type="button" variant="outline" onClick={addWatch}>
                Add
              </Button>
            </div>
            {watchPaths.length ? (
              <div className="flex flex-wrap gap-1.5">
                {watchPaths.map((w) => (
                  <Badge key={w} className="gap-1.5 font-mono">
                    {w}
                    <button type="button" aria-label={`Remove ${w}`} onClick={() => setWatchPaths(watchPaths.filter((x) => x !== w))}>
                      ×
                    </button>
                  </Badge>
                ))}
              </div>
            ) : null}
          </Field>
          <Label className="font-normal">
            <Switch checked={submodules} onCheckedChange={setSubmodules} /> Enable Submodules
          </Label>
        </div>
      ) : (
        <Field label="Image" id="pv-image">
          <Input {...input("image")} autoComplete="off" placeholder="nginx:1.27" />
        </Field>
      )}
      <Field label="Port" id="pv-port" hint="The port the app listens on. Used as the default for new domains.">
        <Input {...input("port")} inputMode="numeric" className="max-w-40" />
      </Field>
      <Button className="justify-self-end" disabled={busy || (source === "git" ? !f.repo.trim() : !f.image.trim())} onClick={save}>
        Save
      </Button>
    </Section>
  );
}

interface Creds {
  engine: string;
  user: string;
  database: string;
  host: string;
  port: number;
  externalPort: number | null;
}

/** A read-only value with an optional eye and a copy button, like the credential rows of a database. */
function Secret({ label, value, shown, onToggle, copyable = true }: { label: string; value: string; shown?: boolean; onToggle?: () => void; copyable?: boolean }) {
  const hidden = onToggle && !shown;
  return (
    <Field label={label}>
      <div className="flex gap-2">
        <div className="relative min-w-0 flex-1">
          <Input readOnly aria-label={label} className="bg-muted/40 pr-10 font-mono text-xs" value={hidden ? "•".repeat(Math.min(48, Math.max(12, value.length || 16))) : value} />
          {onToggle ? (
            <IconButton label={shown ? `Hide ${label}` : `Show ${label}`} className="absolute right-0.5 top-0.5 size-8" onClick={onToggle}>
              {shown ? <Eye /> : <EyeOff />}
            </IconButton>
          ) : null}
        </div>
        {copyable ? <CopyButton value={value} label={`Copy ${label}`} /> : null}
      </div>
    </Field>
  );
}

function Credentials({ s, onSaved }: { s: ServiceView; onSaved: () => void }) {
  const { data, error } = useLoad<Creds>(() => api(`/api/services/${s.id}/credentials`), [s.id, s.spec?.externalPort]);
  const [secret, setSecret] = useState<{ password: string; internalUrl: string; externalUrl: string | null } | null>(null);
  const [shown, setShown] = useState(false);
  const [asking, setAsking] = useState(false);
  const [port, setPort] = useState(s.spec?.externalPort ? String(s.spec.externalPort) : "");
  const [busy, setBusy] = useState(false);
  useDirtyFlag(port !== (s.spec?.externalPort ? String(s.spec.externalPort) : ""));
  if (!data) return <Pending error={error} />;
  const redis = data.engine === "redis";
  const toggle = () => (shown ? setShown(false) : secret ? setShown(true) : setAsking(true));
  async function reveal(password: string) {
    setBusy(true);
    try {
      setSecret(await api(`/api/services/${s.id}/credentials/reveal`, { password }));
      setShown(true);
      setAsking(false);
    } catch (e) {
      err(e);
    }
    setBusy(false);
  }
  async function savePort() {
    setBusy(true);
    try {
      await api(`/api/services/${s.id}`, { externalPort: port.trim() ? Number(port) : null }, "PATCH");
      setSecret(null);
      setShown(false);
      // A restart keeps the old port mapping, so a running database is recreated with the new one.
      if (s.status === "running") await api(`/api/services/${s.id}/apply`, {});
      toast.success(s.status === "running" ? "Saved. The database was recreated with the new port." : "Saved. The port applies when you deploy or start it.");
      onSaved();
    } catch (e) {
      err(e);
    }
    setBusy(false);
  }
  return (
    <>
      <Section title="Internal Credentials">
        <div className="grid gap-4 sm:grid-cols-2">
          {redis ? null : <Secret label="User" value={data.user} />}
          {redis ? null : <Secret label="Database Name" value={data.database} />}
          <Secret label="Password" value={secret?.password ?? ""} shown={shown} onToggle={toggle} copyable={!!secret} />
          <Field label="Internal Port (Container)">
            <Input readOnly className="bg-muted/40 font-mono text-xs" value={data.port} />
          </Field>
          <Secret label="Internal Host" value={data.host} />
          <Secret label="Internal Connection URL" value={secret?.internalUrl ?? ""} shown={shown} onToggle={toggle} copyable={!!secret} />
        </div>
      </Section>
      <Section title="External Credentials" sub="In order to make the database reachable from other devices, set a port. Make sure no other application or database uses it.">
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="External Port (Internet)" hint="Between 1024 and 65535. Leave empty to keep the database private. A running database is recreated when you save.">
            <div className="flex gap-2">
              <Input inputMode="numeric" aria-label="External Port" value={port} placeholder="Not published" onChange={(e) => setPort(e.target.value)} />
              <Button disabled={busy || port === (s.spec?.externalPort ? String(s.spec.externalPort) : "")} onClick={savePort}>
                Save
              </Button>
            </div>
          </Field>
          {data.externalPort ? <Secret label="External Host" value="localhost" /> : null}
          {data.externalPort ? <Secret label="External Connection URL" value={secret?.externalUrl ?? ""} shown={shown} onToggle={toggle} copyable={!!secret} /> : null}
        </div>
      </Section>
      {asking ? <PasswordPrompt title="Show credentials" description="Enter your password to show the database password and connection URLs." busy={busy} onSubmit={reveal} onCancel={() => setAsking(false)} /> : null}
    </>
  );
}

/** One command at a time inside the container. Not an interactive shell. */
function Terminal({ s, onClose }: { s: ServiceView; onClose: () => void }) {
  const [cmd, setCmd] = useState("");
  const [log, setLog] = useState<{ cmd: string; out: string; ok: boolean }[]>([]);
  const [busy, setBusy] = useState(false);
  const end = useRef<HTMLDivElement>(null);
  useEffect(() => end.current?.scrollIntoView({ block: "end" }), [log]);
  async function run() {
    const command = cmd.trim();
    setBusy(true);
    try {
      const r = await api<{ output: string; ok: boolean }>(`/api/services/${s.id}/exec`, { command });
      setLog((l) => [...l, { cmd: command, out: r.output, ok: r.ok }]);
      setCmd("");
    } catch (e) {
      err(e);
    }
    setBusy(false);
  }
  return (
    <FormPanel open onClose={onClose} title={`Terminal: ${s.name}`} description="Runs one command at a time with sh -c inside the container. Every command is written to the audit log." submit="Run" guard={false} busy={busy} disabled={!cmd.trim()} onSubmit={run}>
      <div className="h-64 overflow-auto rounded-lg border bg-zinc-950 p-3 font-mono text-xs text-zinc-200">
        {log.length === 0 ? <span className="text-zinc-500">Try: ls, env, or cat /etc/os-release</span> : null}
        {log.map((l, i) => (
          <div key={i} className="mb-2">
            <div className="text-emerald-400">$ {l.cmd}</div>
            <pre className={`whitespace-pre-wrap break-words ${l.ok ? "" : "text-red-400"}`}>{l.out || "(no output)"}</pre>
          </div>
        ))}
        <div ref={end} />
      </div>
      <Input aria-label="Command" autoFocus autoComplete="off" spellCheck={false} className="font-mono" placeholder="Command" value={cmd} onChange={(e) => setCmd(e.target.value)} />
    </FormPanel>
  );
}

/* ---- Environment ------------------------------------------------------------ */

function Environment({ s }: { s: ServiceView }) {
  const { data, reload } = useLoad<{ dirty: boolean }>(() => api(`/api/services/${s.id}/env`), [s.id]);
  const [scope, setScope] = useState<"runtime" | "build">("runtime");
  const [busy, setBusy] = useState(false);
  const buildable = s.kind === "app" || s.kind === "proxy";
  return (
    <Section
      title="Environment Settings"
      sub="You can add environment variables to your resource."
      actions={
        buildable ? (
          <Tabs value={scope} onValueChange={(v) => setScope(v as typeof scope)}>
            <TabsList>
              <TabsTrigger value="runtime">Runtime</TabsTrigger>
              <TabsTrigger value="build">Build</TabsTrigger>
            </TabsList>
          </Tabs>
        ) : undefined
      }
    >
      {data?.dirty ? (
        <Alert variant="warning">
          <p>Changes are saved but not running yet. Runtime variables apply when the container is recreated; build variables need a deploy.</p>
          <Button
            size="sm"
            variant="outline"
            className="mt-2"
            disabled={busy}
            onClick={async () => {
              setBusy(true);
              try {
                await api(`/api/services/${s.id}/apply`, {});
                toast.success("Applied");
              } catch (e) {
                err(e);
              }
              setBusy(false);
              reload();
            }}
          >
            Recreate container now
          </Button>
        </Alert>
      ) : null}
      <EnvEditor owner={{ service: s.id }} scope={scope} onSaved={reload} hint="Encrypted on disk. These override the same names in your compose file and the project's shared variables." />
    </Section>
  );
}

/* ---- Domains ------------------------------------------------------------------ */

function ServiceDomains({ s }: { s: ServiceView }) {
  const { data, error, reload } = useLoad<Domain[]>(() => api(`/api/domains?service=${s.id}`), [s.id]);
  const [adding, setAdding] = useState(false);
  if (!data) return <Pending error={error} />;
  return (
    <Section
      title="Domains"
      sub="Domains are used to access the application"
      actions={
        <Button onClick={() => setAdding(true)}>
          <Globe /> Add Domain
        </Button>
      }
    >
      {data.length === 0 ? <Blank>No domains yet.</Blank> : null}
      <div className="grid gap-3 lg:grid-cols-2">
        {data.map((d) => (
          <DomainCard key={d.id} d={d} onChange={reload} />
        ))}
      </div>
      <AddDomain open={adding} onClose={() => setAdding(false)} services={[{ id: s.id, label: s.name }]} defaultPort={s.spec?.port} onSaved={reload} />
    </Section>
  );
}

/* ---- Deployments -------------------------------------------------------------- */

const RESULT: Record<string, string> = { live: "Done", failed: "Error", rolled_back: "Rolled back", health_check: "Checking health", cancelled: "Cancelled" };
const resultLabel = (s: string) => RESULT[s] ?? s.charAt(0).toUpperCase() + s.slice(1).replace(/_/g, " ");

function ServiceDeployments({ p, s, off, deploy, onChanged }: { p: ProjectView; s: ServiceView; off: boolean; deploy: ReturnType<typeof useProject>["deploy"]; onChanged: () => void }) {
  const hook = useLoad<{ path: string; enabled: boolean }>(() => api(`/api/services/${s.id}/webhook`), [s.id]);
  const [viewing, setViewing] = useState<string | null>(null);
  const [rollbacks, setRollbacks] = useState(false);
  const [keep, setKeep] = useState(String(p.retention));
  const [all, setAll] = useState(false);
  const mine = p.deployments.filter((d) => d.services.includes(s.name));
  const rows = all ? mine : mine.slice(0, 10);
  const latestLive = mine.find((d) => d.status === "live");
  const url = hook.data ? `${location.origin}${hook.data.path}` : "";
  const run = (fn: () => Promise<unknown>, done: string) => fn().then(() => (toast.success(done), onChanged()), err);
  const queue = useQueue().filter((q) => q.projectId === p.id);
  const building = queue.find((q) => q.state === "building");
  const waiting = queue.filter((q) => q.state === "queued");
  const position = (id: string) => queue.find((q) => q.deploymentId === id)?.position ?? 0;
  const stop = (what: "running" | "queued", done: string) =>
    api<{ stopped: number; refused: string[] }>(`/api/projects/${p.id}/cancel`, { what }).then((r) => (r.refused.length ? toast.error(r.refused[0]) : toast.success(done), onChanged()), err);

  return (
    <Section
      title="Deployments"
      sub="See the last 10 deployments for this application"
      actions={
        <>
          <Confirm title="Kill this build?" description="The build is stopped. The version that is running now is not touched." action="Kill build" destructive onConfirm={() => stop("running", "Build killed")}>
            <Button variant="outline" disabled={!building}>
              Kill Build <Hammer />
            </Button>
          </Confirm>
          <Confirm title="Cancel the queue?" description="Deployments of this project that are still waiting for their turn are removed. A build already running is left alone." action="Cancel queue" destructive onConfirm={() => stop("queued", "Queue cleared")}>
            <Button variant="outline" disabled={waiting.length === 0}>
              Cancel Queues <Clock />
            </Button>
          </Confirm>
          <Confirm title="Clear deployments?" description={`Removes the finished deployments of ${s.name} from the list. Running ones and your images stay.`} action="Clear" destructive onConfirm={() => run(() => api(`/api/projects/${p.id}/deployments/clear`, { service: s.name }), "Cleared")}>
            <Button variant="outline" disabled={mine.length === 0}>
              Clear deployments <Trash2 />
            </Button>
          </Confirm>
          <Button variant="outline" onClick={() => setRollbacks(true)}>
            Configure Rollbacks <RotateCw />
          </Button>
        </>
      }
    >
      <div className="grid gap-2">
        <p className="text-sm">If you want to re-deploy this application use this URL in the config of your git provider.</p>
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-sm font-medium">Webhook URL:</span>
          <code className="max-w-full truncate rounded-md border bg-muted/40 px-2.5 py-1 font-mono text-xs">{url || "..."}</code>
          <CopyButton value={url} label="Copy webhook URL" />
          <Confirm title="Create a new URL?" description="The old URL stops working. Update it in your Git provider." action="Create new URL" onConfirm={() => run(() => api(`/api/services/${s.id}/webhook`, {}).then(hook.reload), "New URL created")}>
            <IconButton label="Create a new URL">
              <RefreshCw />
            </IconButton>
          </Confirm>
        </div>
        {hook.data && !hook.data.enabled ? <p className="text-xs text-warning">Autodeploy is off, so this URL does nothing yet. Turn it on under General.</p> : null}
      </div>
      {mine.length === 0 ? <Blank>No deployments yet.</Blank> : null}
      <div className="grid gap-3">
        {rows.map((d: DeploymentView, i) => {
          const n = mine.length - mine.indexOf(d);
          return (
            <Card key={d.id} className="flex-row flex-wrap items-center justify-between gap-3 p-4">
              <div className="grid min-w-0 gap-0.5">
                <p className="flex items-center gap-2 text-sm font-semibold">
                  {n}. {resultLabel(d.status)}
                  {d.status === "queued" ? ` (${position(d.id) === 0 ? "starting" : `#${position(d.id)} in line`})` : ""} <Dot status={d.status} />
                </p>
                <p className="truncate text-sm text-muted-foreground">{d.title ?? (d.kind === "rollback" ? "Rollback" : d.error ?? "Manual deploy")}</p>
                {d.commitAfter ? <Mono>Commit: {d.commitAfter}</Mono> : null}
              </div>
              <div className="grid justify-items-end gap-2">
                <p className="flex items-center gap-2 text-sm text-muted-foreground">
                  {ago(d.startedAt)}
                  {d.finishedAt ? (
                    <Badge>
                      <Clock className="size-3" /> {took(d.startedAt, d.finishedAt)}
                    </Badge>
                  ) : null}
                </p>
                <div className="flex gap-2">
                  {d.kind === "deploy" && d.status === "live" && d.id !== latestLive?.id ? (
                    <Confirm title="Roll back?" description={`Switch back to the version from deployment ${d.id.slice(-6)}.\n\nThis does not undo database migrations that ran since then.`} action="Roll back" onConfirm={() => deploy("rollback", { targetDeployId: d.id })}>
                      <Button size="sm" variant="outline" disabled={off}>
                        Roll back
                      </Button>
                    </Confirm>
                  ) : null}
                  {!d.finishedAt && d.kind === "deploy" ? (
                    <Button size="sm" variant="outline" onClick={() => api(`/api/deployments/${d.id}/cancel`, {}).then(() => (toast.success("Stopped"), onChanged()), err)}>
                      {d.status === "queued" ? "Cancel" : "Kill build"}
                    </Button>
                  ) : null}
                  <Button size="sm" onClick={() => setViewing(d.id)}>
                    View
                  </Button>
                  <Confirm title="Delete this deployment?" description="It is removed from the list. The image stays until the next cleanup." action="Delete" destructive onConfirm={() => run(() => api(`/api/deployments/${d.id}`, undefined, "DELETE"), "Deleted")}>
                    <Button size="sm" variant="outline" className="border-destructive/40 bg-destructive/10 text-destructive hover:bg-destructive/20" disabled={!d.finishedAt || i < 0}>
                      Delete <Trash2 />
                    </Button>
                  </Confirm>
                </div>
              </div>
            </Card>
          );
        })}
      </div>
      {mine.length > 10 && !all ? (
        <Button variant="outline" className="justify-self-center" onClick={() => setAll(true)}>
          Show all {mine.length}
        </Button>
      ) : null}
      {viewing ? <DeploymentDialog id={viewing} onClose={() => setViewing(null)} /> : null}
      <FormPanel
        open={rollbacks}
        onClose={() => setRollbacks(false)}
        title="Configure Rollbacks"
        description="Every successful deploy keeps the previous images so you can go back. This applies to the whole project."
        submit="Save"
        disabled={!(Number(keep) >= 1)}
        onSubmit={() => api(`/api/projects/${p.id}`, { retention: Number(keep) }, "PATCH").then(() => (toast.success("Saved"), setRollbacks(false), onChanged()), err)}
      >
        <Field label="Versions kept" id="rb-keep" hint="Between 1 and 20. Each one uses disk space for its image.">
          <Input id="rb-keep" inputMode="numeric" value={keep} onChange={(e) => setKeep(e.target.value)} />
        </Field>
      </FormPanel>
    </Section>
  );
}

/* ---- Logs ----------------------------------------------------------------------- */

const LIMITS = [50, 100, 300, 1000, 5000];
const RANGES: { value: string; label: string; sec?: number }[] = [
  { value: "all", label: "All time" },
  { value: "5m", label: "Last 5 minutes", sec: 300 },
  { value: "1h", label: "Last hour", sec: 3600 },
  { value: "24h", label: "Last 24 hours", sec: 86400 },
];

function Logs({ s }: { s: ServiceView }) {
  const [container, setContainer] = useState(s.containers[0]?.name ?? "");
  const [limit, setLimit] = useState("100");
  const [range, setRange] = useState("all");
  const [levels, setLevels] = useState<string[]>([]);
  const [q, setQ] = useState("");
  const [paused, setPaused] = useState(false);
  const [lines, setLines] = useState<{ text: string }[]>([]);
  const [note, setNote] = useState<string | null>(null);
  const hold = useRef(false);
  hold.current = paused;

  useEffect(() => {
    setLines([]);
    setNote(null);
    const since = RANGES.find((r) => r.value === range)?.sec;
    const es = new EventSource(`/api/services/${s.id}/logs?follow=1&tail=${limit}${since ? `&since=${since}` : ""}${container ? `&container=${encodeURIComponent(container)}` : ""}`);
    let buf: { text: string }[] = [];
    const flush = setInterval(() => {
      if (!buf.length || hold.current) return;
      const add = buf;
      buf = [];
      setLines((l) => [...l, ...add].slice(-Number(limit) - 500));
    }, 250);
    es.onmessage = (e) => buf.push({ text: e.data });
    es.addEventListener("end", (e) => (setNote((e as MessageEvent).data || null), es.close()));
    es.addEventListener("error", (e) => (e as MessageEvent).data && setNote((e as MessageEvent).data));
    return () => (clearInterval(flush), es.close());
  }, [s.id, container, limit, range]);

  const shown = lines.filter((l) => (!q || matches(q, l.text)) && (levels.length === 0 || levels.includes(levelOf(l.text))));
  const text = shown.map((l) => l.text).join("\n");
  const download = () => {
    const url = URL.createObjectURL(new Blob([text], { type: "text/plain" }));
    Object.assign(document.createElement("a"), { href: url, download: `${s.name}.log` }).click();
    URL.revokeObjectURL(url);
  };
  const running = (c: ServiceView["containers"][number]) => (c.startedAt > 1e9 ? `Up ${ago(c.startedAt * 1000).replace(" ago", "")}` : "");

  return (
    <Section title="Logs" sub="Watch the logs of the application in real time">
      {s.containers.length > 0 ? (
        <Field label="Select a container to view logs">
          <Select
            value={container}
            onChange={setContainer}
            options={s.containers.map((c) => ({
              value: c.name,
              label: (
                <span className="flex items-center gap-2">
                  <span className="truncate">{c.name}</span>
                  <Badge variant={c.state === "running" ? "success" : "secondary"}>{c.state}</Badge>
                  <span className="text-xs text-muted-foreground">{running(c)}</span>
                </span>
              ),
            }))}
          />
        </Field>
      ) : (
        <Alert>No container yet. Deploy or start the service to see its output.</Alert>
      )}
      <div className="flex flex-wrap items-center gap-2">
        <Select prefix="Limit to" value={limit} onChange={setLimit} options={LIMITS.map((n) => ({ value: String(n), label: `${n} lines` }))} />
        <Select prefix="Time range" value={range} onChange={setRange} options={RANGES.map((r) => ({ value: r.value, label: r.label }))} />
        <FilterMenu label="log types" options={LOG_LEVELS.map((l: LogLevel) => ({ value: l, label: l }))} selected={levels} onChange={setLevels} />
        <div className="ml-auto flex flex-wrap gap-2">
          <Button variant="outline" onClick={() => setPaused(!paused)}>
            {paused ? <Play /> : <Pause />} {paused ? "Resume" : "Pause"}
          </Button>
          <CopyButton value={text} label="Copy logs">
            Copy
          </CopyButton>
          <Button variant="outline" onClick={download} disabled={!shown.length}>
            <Download /> Download logs
          </Button>
        </div>
      </div>
      <SearchInput value={q} onChange={setQ} placeholder="Search logs..." />
      {note ? <Alert>{note}</Alert> : null}
      <LogView lines={shown} />
    </Section>
  );
}

/* ---- Monitoring --------------------------------------------------------------- */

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
  const [history, setHistory] = useState<{ cpu: number; mem: number }[]>([]);
  const st = data?.find((r) => r.serviceId === id)?.stats ?? null;
  useEffect(() => {
    if (st) setHistory((h) => [...h, { cpu: st.cpu, mem: st.memBytes }].slice(-120));
  }, [data]); // eslint-disable-line react-hooks/exhaustive-deps
  if (!data) return <Pending error={error} />;
  if (!st) return <Blank>No live numbers: the container is not running.</Blank>;
  return (
    <div className="grid gap-4">
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <Stat label="CPU" value={`${st.cpu.toFixed(1)}%`} />
        <Stat label="Memory" value={bytes(st.memBytes)} sub={`of ${bytes(st.memLimitBytes)}`} />
        <Stat label="Network in / out" value={st.net.split("/")[0]!.trim()} sub={`out ${st.net.split("/")[1]?.trim() ?? ""}`} />
        <Stat label="Disk read / write" value={st.disk.split("/")[0]!.trim()} sub={`write ${st.disk.split("/")[1]?.trim() ?? ""}`} />
      </div>
      <div className="grid gap-4 lg:grid-cols-2">
        <Section title="CPU Usage" sub="Since you opened this tab">
          <AreaChart values={history.map((h) => h.cpu)} color="#3b82f6" format={(n) => `${n.toFixed(0)}%`} />
        </Section>
        <Section title="Memory Usage" sub="Since you opened this tab">
          <AreaChart values={history.map((h) => h.mem)} color="#ec4899" format={bytes} />
        </Section>
      </div>
    </div>
  );
}

/* ---- Backups --------------------------------------------------------------------- */

function ServiceBackups({ s }: { s: ServiceView }) {
  const { data, error, reload } = useLoad<{ jobs: BackupJob[]; runs: BackupRun[] }>(() => api(`/api/backups?service=${s.id}`), [s.id]);
  const [editing, setEditing] = useState<BackupJob | "new" | null>(null);
  const [picking, setPicking] = useState(false);
  const [pick, setPick] = useState("");
  const [restoring, setRestoring] = useState<BackupRun | null>(null);
  if (!data) return <Pending error={error} />;
  const postgres = s.engine === "postgres" || /postgres|postgis|pgvector|timescale/.test(s.containers[0]?.image ?? "");
  if (!postgres) return <Alert>Built-in backups support PostgreSQL only for now.</Alert>;
  const good = data.runs.filter((r) => r.status === "ok");
  return (
    <div className="grid gap-4">
      <Section
        title={
          <span className="flex items-center gap-2">
            <Db className="size-5" /> Backups
          </span>
        }
        sub="Add backups to your database to save the data to a different provider."
        actions={
          <>
            <Button onClick={() => setEditing("new")}>
              <Plus /> Create Backup
            </Button>
            <Button variant="outline" disabled={good.length === 0} onClick={() => (setPick(good[0]!.id), setPicking(true))}>
              <RotateCw /> Restore Backup
            </Button>
          </>
        }
      >
        <JobList jobs={data.jobs} onChange={reload} onEdit={setEditing} />
      </Section>
      <Section title="History" sub="Every run, newest first.">
        <RunHistory runs={data.runs} onChange={reload} />
      </Section>
      {editing ? <JobDialog job={editing === "new" ? null : editing} services={[{ id: s.id, label: s.name }]} onClose={() => setEditing(null)} onSaved={reload} /> : null}
      <FormPanel open={picking} onClose={() => setPicking(false)} title="Restore Backup" description="Choose which dump to restore." submit="Next" onSubmit={() => (setRestoring(good.find((r) => r.id === pick) ?? null), setPicking(false))}>
        <Field label="Backup" id="rb-pick">
          <Select id="rb-pick" value={pick} onChange={setPick} options={good.map((r) => ({ value: r.id, label: `${r.database}, ${new Date(r.startedAt).toLocaleString()} (${bytes(r.size)})` }))} />
        </Field>
      </FormPanel>
      {restoring ? <RestoreDialog run={restoring} onClose={() => setRestoring(null)} onDone={reload} /> : null}
    </div>
  );
}

/* ---- Advanced ---------------------------------------------------------------------- */

function Advanced({ p, s, act, onDelete }: { p: ProjectView; s: ServiceView; act: Act; onDelete: () => void }) {
  return (
    <div className="grid gap-4">
      <Section title="Rebuild on deploy" sub="Deploying the project rebuilds and replaces this service. Turn it off to leave it running as it is.">
        <Label className="justify-between gap-4 rounded-lg border p-3 font-normal">
          Rebuild on deploy
          <Switch checked={s.deployable} onCheckedChange={(deployable) => act(() => api(`/api/services/${s.id}`, { deployable }, "PATCH"))} />
        </Label>
      </Section>
      <Section title="Where it lives" sub="Circe runs this service as part of the compose project below.">
        <dl className="grid gap-4 text-sm sm:grid-cols-2">
          <div>
            <dt className="text-xs font-medium text-muted-foreground">Project</dt>
            <dd>{p.name}</dd>
          </div>
          <div>
            <dt className="text-xs font-medium text-muted-foreground">Folder</dt>
            <dd className="break-all font-mono text-xs">{p.workdir}</dd>
          </div>
        </dl>
      </Section>
      <Section
        title="Danger zone"
        sub={s.created ? "Deleting stops and removes the container. Volumes stay on disk." : "This service comes from your own compose file. Remove it there, or stop managing the whole project from the Projects list."}
        actions={
          <Button variant="outline" className="text-destructive" disabled={!s.created} onClick={onDelete}>
            <Trash2 /> Delete service
          </Button>
        }
      />
    </div>
  );
}
