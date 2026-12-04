import { Globe, Plus, RefreshCw } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { ago, api, bytes, useLoad, type BackupJob, type BackupRun, type DeploymentView, type Domain, type ProjectSummary } from "@/api";
import { Blank, Field, Mono, PageHeader, Pending, SearchInput, Section, StatusBadge } from "@/components/common";
import { JobDialog, JobList, RunHistory } from "@/components/backups";
import { DeploymentTable } from "@/components/deployments";
import { AddDomain, DomainCard } from "@/components/domains";
import { useCrumbs } from "@/components/shell";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { FormDialog } from "@/components/ui/dialog";
import { FilterMenu, Select } from "@/components/ui/dropdown";
import { Input } from "@/components/ui/input";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Stat, useMonitoring } from "./service";
import { err, matches, options, passes } from "./shared";

export function Deployments() {
  const { data, error, reload } = useLoad<(DeploymentView & { projectName: string })[]>(() => api("/api/deployments"));
  useCrumbs([{ label: "Deployments" }]);
  return (
    <>
      <PageHeader title="Deployments" sub="Every deploy and rollback across your projects.">
        <Button variant="outline" onClick={reload}>
          <RefreshCw /> Refresh
        </Button>
      </PageHeader>
      {data ? (
        <Card className="p-5">
          <DeploymentTable rows={data} />
        </Card>
      ) : (
        <Pending error={error} />
      )}
    </>
  );
}

interface DatabaseRow {
  serviceId: string;
  serviceName: string;
  projectId: string;
  projectName: string;
  image: string;
  state: string;
  jobs: number;
  last: BackupRun | null;
}

export function Databases() {
  const { data, error } = useLoad<DatabaseRow[]>(() => api("/api/databases"));
  const [q, setQ] = useState("");
  const [projects, setProjects] = useState<string[]>([]);
  useCrumbs([{ label: "Databases" }]);
  if (!data) return <Pending error={error} />;
  const shown = data.filter((d) => matches(q, d.serviceName, d.projectName, d.image) && passes(projects, d.projectName));
  return (
    <>
      <PageHeader title="Databases" sub="Database services found in your projects." />
      <div className="grid gap-4">
        <div className="flex flex-wrap gap-2">
          <SearchInput value={q} onChange={setQ} placeholder="Filter databases..." />
          <FilterMenu label="projects" options={options(data.map((d) => d.projectName))} selected={projects} onChange={setProjects} />
        </div>
        {shown.length === 0 ? <Blank>No database services found.</Blank> : null}
        <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
          {shown.map((d) => (
            <a key={d.serviceId} href={`#/s/${d.projectId}/${d.serviceId}/backups`} className="rounded-xl outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50">
              <Card className="h-full gap-3 p-4 transition-colors hover:border-foreground/30">
                <div className="flex items-center justify-between gap-2">
                  <span className="truncate font-semibold">{d.projectName} / {d.serviceName}</span>
                  <StatusBadge status={d.state === "running" ? "running" : "stopped"} />
                </div>
                <Mono>{d.image.replace(/^docker\.io\/(library\/)?/, "")}</Mono>
                <p className="text-xs text-muted-foreground">
                  {d.jobs === 0 ? "No backups set up" : `${d.jobs} backup schedule(s)`}
                  {d.last ? `. Last run ${ago(d.last.startedAt)}: ${d.last.status}` : ""}
                </p>
              </Card>
            </a>
          ))}
        </div>
      </div>
    </>
  );
}

export function Backups() {
  const { data, error, reload } = useLoad<{ jobs: BackupJob[]; runs: BackupRun[] }>(() => api("/api/backups"));
  const dbs = useLoad<DatabaseRow[]>(() => api("/api/databases"));
  const [editing, setEditing] = useState<BackupJob | "new" | null>(null);
  useCrumbs([{ label: "Backups" }]);
  if (!data) return <Pending error={error} />;
  const services = (dbs.data ?? []).filter((d) => /postgres|postgis|pgvector|timescale/.test(d.image)).map((d) => ({ id: d.serviceId, label: `${d.projectName} / ${d.serviceName}` }));
  return (
    <>
      <PageHeader title="Backups" sub="Schedules, history and restore.">
        <Button disabled={services.length === 0} onClick={() => setEditing("new")}>
          <Plus /> Create backup
        </Button>
      </PageHeader>
      <div className="grid gap-4">
        <Section title="Schedules">
          <JobList jobs={data.jobs} onChange={reload} onEdit={setEditing} showService />
        </Section>
        <Section title="History">
          <RunHistory runs={data.runs} onChange={reload} showService />
        </Section>
      </div>
      {editing ? <JobDialog job={editing === "new" ? null : editing} services={services} onClose={() => setEditing(null)} onSaved={reload} /> : null}
    </>
  );
}

interface CloudflareInfo {
  accountId: string;
  tunnelId: string;
  hasToken: boolean;
  configured: boolean;
  ingress: { hostname: string; path?: string; service: string }[];
  error?: string;
}

function CloudflareDialog({ info, onClose, onSaved }: { info: CloudflareInfo; onClose: () => void; onSaved: () => void }) {
  const [f, setF] = useState({ accountId: info.accountId, tunnelId: info.tunnelId, token: "" });
  const [busy, setBusy] = useState(false);
  const field = (k: keyof typeof f) => ({ id: `cf-${k}`, value: f[k], onChange: (e: { target: { value: string } }) => setF({ ...f, [k]: e.target.value.trim() }) });
  async function save() {
    setBusy(true);
    try {
      await api("/api/cloudflare", f);
      toast.success("Saved");
      onSaved();
      onClose();
    } catch (e) {
      err(e);
      setBusy(false);
    }
  }
  return (
    <FormDialog open onClose={onClose} title="Connect Cloudflare" description="Use a token limited to Cloudflare Tunnel: Edit, Zone: Read and DNS: Edit. The tunnel must be one managed from the dashboard." submit="Save" busy={busy} disabled={!f.accountId || !f.tunnelId || (!info.hasToken && !f.token)} onSubmit={save}>
      <Field label="Account ID" id="cf-accountId">
        <Input {...field("accountId")} autoComplete="off" />
      </Field>
      <Field label="Tunnel ID" id="cf-tunnelId">
        <Input {...field("tunnelId")} autoComplete="off" />
      </Field>
      <Field label="API token" id="cf-token" hint={info.hasToken ? "A token is stored. Leave empty to keep it." : "Stored encrypted."}>
        <Input {...field("token")} type="password" autoComplete="off" />
      </Field>
    </FormDialog>
  );
}

export function Domains() {
  const { data, error, reload } = useLoad<Domain[]>(() => api("/api/domains"));
  const cf = useLoad<CloudflareInfo>(() => api("/api/cloudflare"));
  const projects = useLoad<ProjectSummary[]>(() => api("/api/projects"));
  const [q, setQ] = useState("");
  const [project, setProject] = useState<string[]>([]);
  const [status, setStatus] = useState<string[]>([]);
  const [adding, setAdding] = useState(false);
  const [connecting, setConnecting] = useState(false);
  useCrumbs([{ label: "Domains" }]);
  if (!data || !cf.data) return <Pending error={error ?? cf.error} />;
  const services = (projects.data ?? []).flatMap((p) => p.services.filter((s) => s.kind === "app" || s.kind === "proxy").map((s) => ({ id: s.id, label: `${p.name} / ${s.name}` })));
  const shown = data.filter((d) => matches(q, d.host, d.path, d.serviceName) && passes(project, d.projectName) && passes(status, d.status));
  const external = cf.data.ingress.filter((r) => !data.some((d) => d.host === r.hostname));
  const refresh = () => (reload(), cf.reload());
  return (
    <>
      <PageHeader title="Domains" sub="Public hostnames through your Cloudflare tunnel.">
        <Button variant="outline" onClick={() => setConnecting(true)}>
          {cf.data.configured ? "Cloudflare settings" : "Connect Cloudflare"}
        </Button>
        <Button disabled={services.length === 0} onClick={() => setAdding(true)}>
          <Globe /> Add domain
        </Button>
      </PageHeader>
      <div className="grid gap-4">
        {!cf.data.configured ? <Alert>Cloudflare is not connected. You can save domains now and publish them after connecting.</Alert> : null}
        {cf.data.error ? <Alert variant="destructive">{cf.data.error}</Alert> : null}
        <div className="flex flex-wrap gap-2">
          <SearchInput value={q} onChange={setQ} placeholder="Filter domains..." />
          <FilterMenu label="projects" options={options(data.map((d) => d.projectName))} selected={project} onChange={setProject} />
          <FilterMenu label="statuses" options={options(data.map((d) => d.status))} selected={status} onChange={setStatus} />
        </div>
        {shown.length === 0 ? <Blank>{data.length ? "No domain matches these filters." : "No domains managed by Reploy yet."}</Blank> : null}
        <div className="grid gap-3 lg:grid-cols-2">
          {shown.map((d) => (
            <DomainCard key={d.id} d={d} onChange={refresh} showService />
          ))}
        </div>
        {external.length ? (
          <Section title="Also on this tunnel" sub="Set up outside Reploy. Shown for reference and never changed.">
            <Table>
              <TableBody>
                {external.map((r) => (
                  <TableRow key={r.hostname + (r.path ?? "")}>
                    <TableCell>{r.hostname}</TableCell>
                    <TableCell><Mono>{r.path ?? "/"}</Mono></TableCell>
                    <TableCell><Mono>{r.service}</Mono></TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </Section>
        ) : null}
      </div>
      <AddDomain open={adding} onClose={() => setAdding(false)} services={services} onSaved={refresh} />
      {connecting ? <CloudflareDialog info={cf.data} onClose={() => setConnecting(false)} onSaved={refresh} /> : null}
    </>
  );
}

export function Monitoring() {
  const { data, error } = useMonitoring();
  const [q, setQ] = useState("");
  const [project, setProject] = useState<string[]>([]);
  const [sort, setSort] = useState("memory");
  useCrumbs([{ label: "Monitoring" }]);
  if (!data) return <Pending error={error} />;
  const shown = data
    .filter((r) => matches(q, r.serviceName, r.projectName) && passes(project, r.projectName))
    .sort((a, b) => (sort === "cpu" ? (b.stats?.cpu ?? 0) - (a.stats?.cpu ?? 0) : sort === "memory" ? (b.stats?.memBytes ?? 0) - (a.stats?.memBytes ?? 0) : a.serviceName.localeCompare(b.serviceName)));
  const cpu = shown.reduce((n, r) => n + (r.stats?.cpu ?? 0), 0);
  const mem = shown.reduce((n, r) => n + (r.stats?.memBytes ?? 0), 0);
  const limit = Math.max(0, ...data.map((r) => r.stats?.memLimitBytes ?? 0));
  return (
    <>
      <PageHeader title="Monitoring" sub="Live container usage, refreshed every 5 seconds." />
      <div className="grid gap-4">
        <div className="grid gap-4 sm:grid-cols-3">
          <Stat label="Containers running" value={`${shown.filter((r) => r.state === "running").length} / ${shown.length}`} />
          <Stat label="CPU" value={`${cpu.toFixed(1)}%`} sub="Sum of shown containers" />
          <Stat label="Memory" value={bytes(mem)} sub={limit ? `of ${bytes(limit)} available to Podman` : undefined} />
        </div>
        <Card className="gap-3 p-5">
          <div className="flex flex-wrap gap-2">
            <SearchInput value={q} onChange={setQ} placeholder="Filter containers..." />
            <FilterMenu label="projects" options={options(data.map((d) => d.projectName))} selected={project} onChange={setProject} />
            <Select prefix="Sort:" value={sort} onChange={setSort} options={[{ value: "memory", label: "Memory" }, { value: "cpu", label: "CPU" }, { value: "name", label: "Name" }]} />
          </div>
          <Table>
            <TableHeader>
              <TableRow>
                {["Service", "State", "CPU", "Memory", "Network", "Disk"].map((h) => (
                  <TableHead key={h}>{h}</TableHead>
                ))}
              </TableRow>
            </TableHeader>
            <TableBody>
              {shown.map((r) => (
                <TableRow key={r.serviceId}>
                  <TableCell>
                    <a className="font-medium hover:underline" href={`#/s/${r.projectId}/${r.serviceId}/monitoring`}>{r.serviceName}</a>
                    <div className="text-xs text-muted-foreground">{r.projectName}</div>
                  </TableCell>
                  <TableCell><StatusBadge status={r.state === "running" ? "running" : "stopped"} /></TableCell>
                  <TableCell className="tabular-nums">{r.stats ? `${r.stats.cpu.toFixed(1)}%` : ""}</TableCell>
                  <TableCell className="tabular-nums">{bytes(r.stats?.memBytes)}</TableCell>
                  <TableCell className="whitespace-nowrap text-muted-foreground">{r.stats?.net}</TableCell>
                  <TableCell className="whitespace-nowrap text-muted-foreground">{r.stats?.disk}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </Card>
      </div>
    </>
  );
}

interface AuditRow {
  id: number;
  ts: number;
  username: string | null;
  action: string;
  target: string | null;
}

export function Activity() {
  const { data, error } = useLoad<AuditRow[]>(() => api("/api/audit"));
  const [q, setQ] = useState("");
  const [areas, setAreas] = useState<string[]>([]);
  useCrumbs([{ label: "Activity" }]);
  if (!data) return <Pending error={error} />;
  const area = (a: string) => a.split(".")[0]!;
  const shown = data.filter((a) => matches(q, a.action, a.target ?? "", a.username ?? "") && passes(areas, area(a.action)));
  return (
    <>
      <PageHeader title="Activity" sub="The audit log: the last 200 actions." />
      <Card className="gap-3 p-5">
        <div className="flex flex-wrap gap-2">
          <SearchInput value={q} onChange={setQ} placeholder="Search activity..." />
          <FilterMenu label="areas" options={options(data.map((a) => area(a.action)))} selected={areas} onChange={setAreas} />
        </div>
        {shown.length === 0 ? (
          <Blank>Nothing matches.</Blank>
        ) : (
          <Table>
            <TableHeader>
              <TableRow>
                {["When", "Who", "Action", "Target"].map((h) => (
                  <TableHead key={h}>{h}</TableHead>
                ))}
              </TableRow>
            </TableHeader>
            <TableBody>
              {shown.map((a) => (
                <TableRow key={a.id}>
                  <TableCell className="whitespace-nowrap" title={new Date(a.ts).toLocaleString()}>{ago(a.ts)}</TableCell>
                  <TableCell>{a.username}</TableCell>
                  <TableCell><Mono>{a.action}</Mono></TableCell>
                  <TableCell>{a.target}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}
      </Card>
    </>
  );
}

export function Settings() {
  const { data, error } = useLoad<{ username: string; createdAt: number }>(() => api("/api/account"));
  const [f, setF] = useState({ current: "", next: "", again: "" });
  const [busy, setBusy] = useState(false);
  useCrumbs([{ label: "Settings" }]);
  if (!data) return <Pending error={error} />;
  const field = (k: keyof typeof f, autoComplete: string) => ({ id: `pw-${k}`, type: "password", autoComplete, value: f[k], onChange: (e: { target: { value: string } }) => setF({ ...f, [k]: e.target.value }) });
  async function change() {
    setBusy(true);
    try {
      await api("/api/account/password", f);
      toast.success("Password changed. Other sessions were signed out.");
      setF({ current: "", next: "", again: "" });
    } catch (e) {
      err(e);
    }
    setBusy(false);
  }
  const mismatch = !!f.again && f.next !== f.again;
  return (
    <>
      <PageHeader title="Settings" sub="Your account." />
      <div className="grid max-w-2xl gap-4">
        <Section title="Profile">
          <dl className="grid grid-cols-2 gap-4 text-sm">
            <div><dt className="text-xs font-medium text-muted-foreground">Username</dt><dd>{data.username}</dd></div>
            <div><dt className="text-xs font-medium text-muted-foreground">Created</dt><dd>{new Date(data.createdAt).toLocaleDateString()}</dd></div>
          </dl>
        </Section>
        <Section title="Change password">
          <form className="grid gap-4" onSubmit={(e) => (e.preventDefault(), change())}>
            <Field label="Current password" id="pw-current"><Input {...field("current", "current-password")} /></Field>
            <Field label="New password" id="pw-next" hint="At least 10 characters."><Input {...field("next", "new-password")} /></Field>
            <Field label="Repeat new password" id="pw-again" hint={mismatch ? <span className="text-destructive">The passwords do not match.</span> : undefined}><Input {...field("again", "new-password")} /></Field>
            <Button className="justify-self-start" disabled={busy || !f.current || f.next.length < 10 || f.next !== f.again}>Change password</Button>
          </form>
        </Section>
      </div>
    </>
  );
}

interface HostInfo {
  checks: { id: string; label: string; status: string; detail: string; fix?: string }[];
}

export function Host() {
  const { data, error, reload } = useLoad<HostInfo>(() => api("/api/host?refresh=1"));
  const [q, setQ] = useState("");
  const [results, setResults] = useState<string[]>([]);
  useCrumbs([{ label: "This PC" }]);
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
        <div className="grid gap-4">
        <div className="flex flex-wrap gap-2">
          <SearchInput value={q} onChange={setQ} placeholder="Filter checks..." />
          <FilterMenu label="results" options={options(data.checks.map((c) => c.status))} selected={results} onChange={setResults} />
        </div>
        <Card className="gap-0 py-0">
          {data.checks.filter((c) => matches(q, c.label, c.detail) && passes(results, c.status)).map((c) => (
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
        </div>
      )}
    </>
  );
}
