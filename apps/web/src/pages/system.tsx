import * as Popover from "@radix-ui/react-popover";
import { ArrowUpDown, CalendarDays, ClipboardList, Globe, KeyRound, Play, Plus, RefreshCw, RotateCw, Square, Trash2 } from "lucide-react";
import { useEffect, useState } from "react";
import { toast } from "sonner";
import { ago, api, bytes, useLoad, type DeploymentView, type Domain, type ProjectSummary } from "@/api";
import { AreaChart, Blank, Confirm, CopyButton, Donut, Field, IconButton, Meter, Mono, PageHeader, Pending, SearchInput, Section, StatusBadge } from "@/components/common";
import { DeploymentTable } from "@/components/deployments";
import { AddDomain, DomainCard } from "@/components/domains";
import { useCrumbs } from "@/components/shell";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { FormPanel } from "@/components/ui/panel";
import { FilterMenu, Select } from "@/components/ui/dropdown";
import { Input } from "@/components/ui/input";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { useMonitoring } from "./service";
import { useDirtyFlag } from "@/lib/dirty";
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
    <FormPanel open onClose={onClose} title="Connect Cloudflare" description="Use a token limited to Cloudflare Tunnel: Edit, Zone: Read and DNS: Edit. The tunnel must be one managed from the dashboard." submit="Save" busy={busy} disabled={!f.accountId || !f.tunnelId || (!info.hasToken && !f.token)} onSubmit={save}>
      <Field label="Account ID" id="cf-accountId">
        <Input {...field("accountId")} autoComplete="off" />
      </Field>
      <Field label="Tunnel ID" id="cf-tunnelId">
        <Input {...field("tunnelId")} autoComplete="off" />
      </Field>
      <Field label="API token" id="cf-token" hint={info.hasToken ? "A token is stored. Leave empty to keep it." : "Stored encrypted."}>
        <Input {...field("token")} type="password" autoComplete="off" />
      </Field>
    </FormPanel>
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
        {shown.length === 0 ? <Blank>{data.length ? "No domain matches these filters." : "No domains managed by Circe yet."}</Blank> : null}
        <div className="grid gap-3 lg:grid-cols-2">
          {shown.map((d) => (
            <DomainCard key={d.id} d={d} onChange={refresh} showService />
          ))}
        </div>
        {external.length ? (
          <Section title="Also on this tunnel" sub="Set up outside Circe. Shown for reference and never changed.">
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

const GB = (n: number) => bytes(n);

function Panel({ title, sub, action, children }: { title: string; sub?: string; action?: React.ReactNode; children: React.ReactNode }) {
  return (
    <Card className="gap-3 p-5">
      <div className="flex items-start justify-between gap-2">
        <div>
          <h2 className="font-semibold">{title}</h2>
          {sub ? <p className="text-sm text-muted-foreground">{sub}</p> : null}
        </div>
        {action}
      </div>
      {children}
    </Card>
  );
}

interface Metrics {
  samples: { t: number; cpu: number; memUsed: number; memTotal: number; diskUsed: number; diskTotal: number; netIn: number; netOut: number; blockRead: number; blockWrite: number }[];
  docker: { buildCache: number; containers: number; images: number; volumes: number } | null;
}

export function Monitoring() {
  const m = useLoad<Metrics>(() => api("/api/metrics"));
  const rows = useMonitoring();
  const [q, setQ] = useState("");
  const [project, setProject] = useState<string[]>([]);
  useCrumbs([{ label: "Monitoring" }]);
  useEffect(() => {
    const t = setInterval(() => document.visibilityState === "visible" && m.reload(), 5000);
    return () => clearInterval(t);
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  if (!m.data || !rows.data) return <Pending error={m.error ?? rows.error} />;
  const S = m.data.samples;
  const last = S.at(-1);
  const pct = (a?: number, b?: number) => (a && b ? (a / b) * 100 : 0);
  const d = m.data.docker;
  const dockerTotal = d ? d.buildCache + d.containers + d.images + d.volumes : 0;
  const shown = rows.data.filter((r) => matches(q, r.serviceName, r.projectName) && passes(project, r.projectName));
  const pair = (a: number[], b: number[], la: string, lb: string, c1: string, c2: string) => (
    <div className="grid gap-2">
      <p className="text-xs text-muted-foreground">{la}</p>
      <AreaChart values={a} color={c1} format={GB} height={70} />
      <p className="text-xs text-muted-foreground">{lb}</p>
      <AreaChart values={b} color={c2} format={GB} height={70} />
    </div>
  );
  return (
    <>
      <PageHeader title="Monitoring" sub="Watch the usage of this PC and its containers" />
      <div className="grid gap-4">
        <div className="grid gap-4 lg:grid-cols-2">
          <Panel title="CPU Usage" sub={`Used: ${(last?.cpu ?? 0).toFixed(2)}%`}>
            <Meter value={last?.cpu ?? 0} />
            <AreaChart values={S.map((x) => x.cpu)} color="#3b82f6" max={100} format={(n) => `${n.toFixed(0)}%`} />
          </Panel>
          <Panel title="Memory Usage" sub={`Used: ${GB(last?.memUsed ?? 0)} / Limit: ${GB(last?.memTotal ?? 0)}`}>
            <Meter value={pct(last?.memUsed, last?.memTotal)} />
            <AreaChart values={S.map((x) => x.memUsed)} color="#ec4899" max={last?.memTotal} format={GB} />
          </Panel>
          <Panel title="Disk Space" sub={`Used: ${GB(last?.diskUsed ?? 0)} / Limit: ${GB(last?.diskTotal ?? 0)}`}>
            <Meter value={pct(last?.diskUsed, last?.diskTotal)} />
            <AreaChart values={S.map((x) => x.diskUsed)} color="#f59e0b" max={last?.diskTotal} format={GB} />
          </Panel>
          <Panel
            title="Podman Disk Usage"
            sub={`Total: ${GB(dockerTotal)}`}
            action={
              <IconButton label="Refresh" onClick={m.reload}>
                <RefreshCw />
              </IconButton>
            }
          >
            {d ? (
              <Donut
                centre={GB(dockerTotal)}
                caption="Podman Usage"
                slices={[
                  { label: "Build Cache", value: d.buildCache, color: "#a855f7" },
                  { label: "Containers", value: d.containers, color: "#ec4899" },
                  { label: "Images", value: d.images, color: "#3b82f6" },
                  { label: "Volumes", value: d.volumes, color: "#f59e0b" },
                ]}
              />
            ) : (
              <Blank>Podman did not report disk usage.</Blank>
            )}
          </Panel>
          <Panel title="Block I/O" sub="Disk read and written by containers since they started">
            {pair(S.map((x) => x.blockRead), S.map((x) => x.blockWrite), "Read", "Write", "#22c55e", "#f59e0b")}
          </Panel>
          <Panel title="Network I/O" sub="Traffic received and sent by containers since they started">
            {pair(S.map((x) => x.netIn), S.map((x) => x.netOut), "Received", "Sent", "#3b82f6", "#a855f7")}
          </Panel>
        </div>
        <Panel title="Containers" sub="Live usage, refreshed every 5 seconds">
          <div className="flex flex-wrap gap-2">
            <SearchInput value={q} onChange={setQ} placeholder="Filter containers..." />
            <FilterMenu label="projects" options={options(rows.data.map((d) => d.projectName))} selected={project} onChange={setProject} />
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
        </Panel>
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
  detail: string | null;
}

type AuditCol = "date" | "user" | "action" | "resource" | "name" | "role" | "metadata";
const AUDIT_COLS: { id: AuditCol; label: string; sort?: boolean }[] = [
  { id: "date", label: "Date", sort: true },
  { id: "user", label: "User", sort: true },
  { id: "action", label: "Action", sort: true },
  { id: "resource", label: "Resource" },
  { id: "name", label: "Name" },
  { id: "role", label: "Role" },
  { id: "metadata", label: "Metadata" },
];

export function AuditLogs() {
  const { data, error } = useLoad<AuditRow[]>(() => api("/api/audit?limit=500"));
  const [user, setUser] = useState("");
  const [name, setName] = useState("");
  const [action, setAction] = useState("all");
  const [resource, setResource] = useState("all");
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const [cols, setCols] = useState<AuditCol[]>(AUDIT_COLS.map((c) => c.id));
  const [sort, setSort] = useState<{ by: AuditCol; dir: 1 | -1 }>({ by: "date", dir: -1 });
  useCrumbs([{ label: "Audit Logs" }]);
  if (!data) return <Pending error={error} />;

  const split = (a: string) => ({ resource: a.split(".")[0]!, verb: a.split(".").slice(1).join(".") || a });
  const day = (v: string, end: boolean) => (v ? new Date(`${v}T${end ? "23:59:59" : "00:00:00"}`).getTime() : null);
  const lo = day(from, false);
  const hi = day(to, true);
  const shown = data
    .filter((a) => matches(user, a.username ?? "") && matches(name, a.target ?? "") && (action === "all" || split(a.action).verb === action) && (resource === "all" || split(a.action).resource === resource) && (lo === null || a.ts >= lo) && (hi === null || a.ts <= hi))
    .sort((a, b) => {
      const key = (r: AuditRow) => (sort.by === "date" ? r.ts : sort.by === "user" ? (r.username ?? "") : r.action);
      const x = key(a), y = key(b);
      return (x < y ? -1 : x > y ? 1 : 0) * sort.dir;
    });
  const verbs = [...new Set(data.map((a) => split(a.action).verb))].sort();
  const resources = [...new Set(data.map((a) => split(a.action).resource))].sort();
  const on = (c: AuditCol) => cols.includes(c);
  const flip = (by: AuditCol) => setSort(sort.by === by ? { by, dir: (sort.dir * -1) as 1 | -1 } : { by, dir: 1 });

  return (
    <>
      <PageHeader title={<><ClipboardList className="size-6" /> Audit Logs</>} sub="Track all actions performed in Circe." />
      <Card className="gap-4 p-5">
        <div className="grid max-w-xs gap-2">
          <Input aria-label="Filter by user" placeholder="Filter by user..." value={user} onChange={(e) => setUser(e.target.value)} />
          <Input aria-label="Filter by name" placeholder="Filter by name..." value={name} onChange={(e) => setName(e.target.value)} />
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Select value={action} onChange={setAction} options={[{ value: "all", label: "All actions" }, ...verbs.map((v) => ({ value: v, label: v }))]} />
          <Select value={resource} onChange={setResource} options={[{ value: "all", label: "All resources" }, ...resources.map((v) => ({ value: v, label: v }))]} />
          <Popover.Root>
            <Popover.Trigger asChild>
              <Button variant="outline" className="font-normal">
                <CalendarDays /> {from || to ? `${from || "..."} to ${to || "..."}` : "Date range"}
              </Button>
            </Popover.Trigger>
            <Popover.Portal>
              <Popover.Content align="start" sideOffset={6} className="z-[60] grid w-64 gap-3 rounded-xl border bg-card p-4 shadow-xl outline-none">
                <Field label="From" id="au-from">
                  <Input id="au-from" type="date" value={from} onChange={(e) => setFrom(e.target.value)} />
                </Field>
                <Field label="To" id="au-to">
                  <Input id="au-to" type="date" value={to} onChange={(e) => setTo(e.target.value)} />
                </Field>
                <Button variant="outline" size="sm" onClick={() => (setFrom(""), setTo(""))}>
                  Clear
                </Button>
              </Popover.Content>
            </Popover.Portal>
          </Popover.Root>
          <div className="ml-auto">
            <FilterMenu label="columns" options={AUDIT_COLS.map((c) => ({ value: c.id, label: c.label }))} selected={cols} onChange={(v) => setCols(v as AuditCol[])} />
          </div>
        </div>
        {shown.length === 0 ? (
          <Blank>Nothing matches.</Blank>
        ) : (
          <Table>
            <TableHeader>
              <TableRow>
                {AUDIT_COLS.filter((c) => on(c.id)).map((c) => (
                  <TableHead key={c.id}>
                    {c.sort ? (
                      <button type="button" className="inline-flex items-center gap-1.5 font-medium" onClick={() => flip(c.id)} aria-label={`Sort by ${c.label}`}>
                        {c.label} <ArrowUpDown className="size-3.5 opacity-70" />
                      </button>
                    ) : (
                      c.label
                    )}
                  </TableHead>
                ))}
              </TableRow>
            </TableHeader>
            <TableBody>
              {shown.map((a) => (
                <TableRow key={a.id}>
                  {on("date") ? <TableCell className="whitespace-nowrap">{new Date(a.ts).toLocaleString([], { month: "short", day: "numeric", year: "numeric", hour: "2-digit", minute: "2-digit", hour12: false })}</TableCell> : null}
                  {on("user") ? <TableCell>{a.username ?? "system"}</TableCell> : null}
                  {on("action") ? <TableCell className="text-xs text-muted-foreground">{split(a.action).verb}</TableCell> : null}
                  {on("resource") ? <TableCell className="text-muted-foreground">{split(a.action).resource}</TableCell> : null}
                  {on("name") ? <TableCell>{a.target ?? "—"}</TableCell> : null}
                  {on("role") ? <TableCell className="text-muted-foreground">{a.username === "webhook" ? "Webhook" : "Owner"}</TableCell> : null}
                  {on("metadata") ? <TableCell className="max-w-64 truncate text-muted-foreground" title={a.detail ?? undefined}>{a.detail ?? "—"}</TableCell> : null}
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}
      </Card>
    </>
  );
}

export function Profile() {
  const { data, error } = useLoad<{ username: string; createdAt: number }>(() => api("/api/account"));
  const [f, setF] = useState({ current: "", next: "", again: "" });
  const [busy, setBusy] = useState(false);
  useDirtyFlag(!!(f.current || f.next || f.again));
  useCrumbs([{ label: "Profile" }]);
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
      <PageHeader title="Profile" sub="Your account." />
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
  const cf = useLoad<CloudflareInfo>(() => api("/api/cloudflare"));
  const [connecting, setConnecting] = useState(false);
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
        {cf.data ? (
          <Section
            title="Cloudflare tunnel"
            sub={cf.data.configured ? `Connected to tunnel ${cf.data.tunnelId}. Domains you add to services are published here.` : "Not connected. You can save domains now and publish them after connecting."}
            actions={
              <>
                <Button variant="outline" asChild>
                  <a href="#/domains">All domains</a>
                </Button>
                <Button variant="outline" onClick={() => setConnecting(true)}>
                  {cf.data.configured ? "Cloudflare settings" : "Connect Cloudflare"}
                </Button>
              </>
            }
          >
            {cf.data.error ? <Alert variant="destructive">{cf.data.error}</Alert> : null}
          </Section>
        ) : null}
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
      {connecting && cf.data ? <CloudflareDialog info={cf.data} onClose={() => setConnecting(false)} onSaved={cf.reload} /> : null}
    </>
  );
}

interface SshKey {
  id: string;
  name: string;
  publicKey: string;
  createdAt: number;
}

export function SshKeys() {
  const { data, error, reload } = useLoad<SshKey[]>(() => api("/api/ssh-keys"));
  const [adding, setAdding] = useState(false);
  const [name, setName] = useState("");
  const [priv, setPriv] = useState("");
  const [busy, setBusy] = useState(false);
  useCrumbs([{ label: "SSH Keys" }]);
  if (!data) return <Pending error={error} />;
  const close = () => (setAdding(false), setName(""), setPriv(""));
  async function add() {
    setBusy(true);
    try {
      await api("/api/ssh-keys", { name, privateKey: priv.trim() || undefined });
      toast.success("Key added");
      close();
      reload();
    } catch (e) {
      err(e);
    }
    setBusy(false);
  }
  return (
    <>
      <PageHeader title={<><KeyRound className="size-6" /> SSH Keys</>} sub="Keys Circe uses to clone private Git repositories.">
        <Button onClick={() => setAdding(true)}>
          <Plus /> Add SSH Key
        </Button>
      </PageHeader>
      {data.length === 0 ? <Blank>No keys yet. Add one, then choose it in a service's Provider settings.</Blank> : null}
      <div className="grid gap-4 lg:grid-cols-2">
        {data.map((k) => (
          <Card key={k.id} className="gap-3 p-5">
            <div className="flex items-start justify-between gap-2">
              <div>
                <p className="font-semibold">{k.name}</p>
                <p className="text-xs text-muted-foreground">Added {ago(k.createdAt)}</p>
              </div>
              <Confirm title={`Remove ${k.name}?`} description="Services that use it will clone without a key until you pick another." action="Remove" destructive onConfirm={() => api(`/api/ssh-keys/${k.id}`, undefined, "DELETE").then(reload, err)}>
                <IconButton label={`Remove ${k.name}`}>
                  <Trash2 />
                </IconButton>
              </Confirm>
            </div>
            {k.publicKey ? (
              <div className="flex items-start gap-2">
                <code className="min-w-0 flex-1 break-all rounded-md border bg-muted/40 p-2 font-mono text-xs">{k.publicKey}</code>
                <CopyButton value={k.publicKey} label="Copy public key" />
              </div>
            ) : (
              <p className="text-xs text-muted-foreground">Public key unknown for a pasted key. Use the one you already registered with your Git provider.</p>
            )}
          </Card>
        ))}
      </div>
      <FormPanel open={adding} onClose={close} title="Add SSH Key" description="Leave the private key empty and Circe generates a new key pair. Add the public key to your Git provider as a read-only deploy key." submit={priv.trim() ? "Add key" : "Generate key"} busy={busy} disabled={!name.trim()} onSubmit={add}>
        <Field label="Name" id="sk-name">
          <Input id="sk-name" autoFocus autoComplete="off" value={name} onChange={(e) => setName(e.target.value)} placeholder="github-deploy" />
        </Field>
        <Field label="Private key (optional)" id="sk-priv" hint="Stored encrypted. It is never shown again.">
          <textarea id="sk-priv" rows={6} spellCheck={false} value={priv} onChange={(e) => setPriv(e.target.value)} placeholder="-----BEGIN OPENSSH PRIVATE KEY-----" className="w-full resize-y rounded-md border bg-muted/50 p-3 font-mono text-xs outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50" />
        </Field>
      </FormPanel>
    </>
  );
}

interface ContainerRow {
  name: string;
  image: string;
  state: string;
  health: string;
  startedAt: number;
  ports: { hostPort: number; containerPort: number }[];
  managed: { projectId: string; projectName: string; serviceName: string } | null;
}

export function Containers() {
  const { data, error, reload } = useLoad<ContainerRow[]>(() => api("/api/containers"));
  const [q, setQ] = useState("");
  const [states, setStates] = useState<string[]>([]);
  useCrumbs([{ label: "Containers" }]);
  if (!data) return <Pending error={error} />;
  const shown = data.filter((c) => matches(q, c.name, c.image, c.managed?.projectName ?? "") && passes(states, c.state));
  const act = (name: string, verb: string) => api(`/api/containers/${encodeURIComponent(name)}/${verb}`, {}).then(reload, err);
  return (
    <>
      <PageHeader title="Containers" sub="Every container Podman knows about, whether Circe manages it or not.">
        <Button variant="outline" onClick={reload}>
          <RefreshCw /> Refresh
        </Button>
      </PageHeader>
      <Card className="gap-3 p-5">
        <div className="flex flex-wrap gap-2">
          <SearchInput value={q} onChange={setQ} placeholder="Filter containers..." />
          <FilterMenu label="states" options={options(data.map((c) => c.state))} selected={states} onChange={setStates} />
        </div>
        {shown.length === 0 ? (
          <Blank>No container matches.</Blank>
        ) : (
          <Table>
            <TableHeader>
              <TableRow>
                {["Name", "Image", "State", "Managed by Circe", "Ports"].map((h) => (
                  <TableHead key={h}>{h}</TableHead>
                ))}
                <TableHead />
              </TableRow>
            </TableHeader>
            <TableBody>
              {shown.map((c) => (
                <TableRow key={c.name}>
                  <TableCell className="font-medium">{c.name}</TableCell>
                  <TableCell><Mono>{c.image.replace(/^docker\.io\/(library\/)?/, "")}</Mono></TableCell>
                  <TableCell><StatusBadge status={c.state === "running" ? (c.health === "unhealthy" ? "unhealthy" : "running") : "stopped"} /></TableCell>
                  <TableCell>{c.managed ? <a className="hover:underline" href={`#/p/${c.managed.projectId}`}>{c.managed.projectName} / {c.managed.serviceName}</a> : <span className="text-muted-foreground">No</span>}</TableCell>
                  <TableCell className="text-muted-foreground">{c.ports.filter((x) => x.hostPort).map((x) => `${x.hostPort}→${x.containerPort}`).join(", ") || "—"}</TableCell>
                  <TableCell className="whitespace-nowrap text-right">
                    {c.state === "running" ? (
                      <>
                        <IconButton label={`Restart ${c.name}`} onClick={() => act(c.name, "restart")}><RotateCw /></IconButton>
                        <Confirm title={`Stop ${c.name}?`} description="It stays stopped until you start it again." action="Stop" destructive onConfirm={() => act(c.name, "stop")}>
                          <IconButton label={`Stop ${c.name}`}><Square /></IconButton>
                        </Confirm>
                      </>
                    ) : (
                      <IconButton label={`Start ${c.name}`} onClick={() => act(c.name, "start")}><Play /></IconButton>
                    )}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}
      </Card>
    </>
  );
}
