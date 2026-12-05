import { ExternalLink, Pencil, Play, Plus, RefreshCw, RotateCw, Trash2 } from "lucide-react";
import { useState, type ReactNode } from "react";
import { toast } from "sonner";
import { ago, api, bytes, useLoad, type ServiceView } from "@/api";
import { Blank, Confirm, Field, IconButton, Pending, Section, StatusBadge } from "@/components/common";
import { Alert } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Select } from "@/components/ui/dropdown";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { FormPanel } from "@/components/ui/panel";
import { Switch } from "@/components/ui/switch";
import { err } from "@/pages/shared";

const Area = (p: React.ComponentProps<"textarea">) => (
  <textarea {...p} spellCheck={false} className="min-h-40 w-full rounded-md border bg-background px-3 py-2 font-mono text-xs outline-none focus-visible:ring-2 focus-visible:ring-ring" />
);
const Row = ({ children }: { children: ReactNode }) => <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border p-3 text-sm">{children}</div>;
const when = (ms: number | null | undefined) => (ms ? new Date(ms).toLocaleString() : "never");

/* ---- Schedules ---- */

interface ScheduleRow { id: string; name: string; cron: string; command: string; enabled: boolean; nextRun: number | null; last: { status: string; startedAt: number } | null }
interface ScheduleRun { id: string; status: string; output: string; startedAt: number; finishedAt: number | null }

export function Schedules({ s }: { s: ServiceView }) {
  const { data, error, reload } = useLoad<ScheduleRow[]>(() => api(`/api/services/${s.id}/schedules`), [s.id]);
  const [editing, setEditing] = useState<ScheduleRow | "new" | null>(null);
  const [viewing, setViewing] = useState<ScheduleRow | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  if (!data) return <Pending error={error} />;
  const run = async (r: ScheduleRow) => {
    setBusy(r.id);
    try {
      const x = await api<ScheduleRun>(`/api/schedules/${r.id}/run`, {});
      x.status === "ok" ? toast.success(`${r.name} finished`) : toast.error(`${r.name} failed`);
      setViewing(r);
    } catch (e) {
      err(e);
    } finally {
      setBusy(null);
      reload();
    }
  };
  if (editing) return <ScheduleForm s={s} row={editing === "new" ? null : editing} onClose={() => setEditing(null)} onSaved={reload} />;
  if (viewing) return <ScheduleRuns row={viewing} onClose={() => setViewing(null)} />;
  return (
    <Section
      title="Schedules"
      sub="Commands run inside the running container on a timetable, like cron for this app. A run missed while the PC was off is skipped, not replayed."
      actions={
        <Button onClick={() => setEditing("new")}>
          <Plus /> Add schedule
        </Button>
      }
    >
      {data.length === 0 ? <Blank>No schedules yet.</Blank> : null}
      <div className="grid gap-2">
        {data.map((r) => (
          <Row key={r.id}>
            <div className="grid min-w-0 gap-0.5">
              <span className="flex items-center gap-2 font-medium">
                {r.name} {r.enabled ? null : <Badge variant="secondary">Off</Badge>}
                {r.last ? <StatusBadge status={r.last.status === "ok" ? "healthy" : "unhealthy"} /> : null}
              </span>
              <span className="font-mono text-xs text-muted-foreground">{r.cron}  ·  {r.command}</span>
              <span className="text-xs text-muted-foreground">Next: {r.enabled ? when(r.nextRun) : "off"}  ·  Last: {r.last ? ago(r.last.startedAt) : "never"}</span>
            </div>
            <div className="flex gap-1">
              <Button size="sm" variant="outline" disabled={busy === r.id} onClick={() => run(r)}>
                <Play /> {busy === r.id ? "Running..." : "Run now"}
              </Button>
              <Button size="sm" variant="outline" onClick={() => setViewing(r)}>History</Button>
              <IconButton label="Edit" variant="ghost" size="icon" onClick={() => setEditing(r)}>
                <Pencil />
              </IconButton>
              <Confirm title="Delete this schedule?" description="Its history goes with it." action="Delete" destructive onConfirm={() => api(`/api/schedules/${r.id}`, undefined, "DELETE").then(reload, err)}>
                <IconButton label="Delete" variant="ghost" size="icon" className="text-destructive">
                  <Trash2 />
                </IconButton>
              </Confirm>
            </div>
          </Row>
        ))}
      </div>
    </Section>
  );
}

function ScheduleForm({ s, row, onClose, onSaved }: { s: ServiceView; row: ScheduleRow | null; onClose: () => void; onSaved: () => void }) {
  const [name, setName] = useState(row?.name ?? "");
  const [cron, setCron] = useState(row?.cron ?? "0 3 * * *");
  const [command, setCommand] = useState(row?.command ?? "");
  const [enabled, setEnabled] = useState(row?.enabled ?? true);
  const [busy, setBusy] = useState(false);
  return (
    <FormPanel
      onClose={onClose}
      title={row ? "Edit schedule" : "Add schedule"}
      description={`Runs inside ${s.name} with sh -c.`}
      submit="Save"
      busy={busy}
      disabled={!name.trim() || !command.trim() || !cron.trim()}
      onSubmit={async () => {
        setBusy(true);
        try {
          await api(`/api/services/${s.id}/schedules`, { id: row?.id, name, cron, command, enabled });
          onSaved();
          onClose();
        } catch (e) {
          err(e);
        } finally {
          setBusy(false);
        }
      }}
    >
      <Field label="Name" id="sc-name">
        <Input id="sc-name" value={name} onChange={(e) => setName(e.target.value)} placeholder="Clear old sessions" />
      </Field>
      <Field label="When" id="sc-cron" hint="Five fields: minute hour day-of-month month day-of-week. */15 * * * * is every 15 minutes, 0 3 * * * is 03:00 every day. Times are this PC's time.">
        <Input id="sc-cron" value={cron} onChange={(e) => setCron(e.target.value)} className="font-mono" />
      </Field>
      <Field label="Command" id="sc-cmd">
        <Area id="sc-cmd" value={command} onChange={(e) => setCommand(e.target.value)} placeholder="node scripts/cleanup.js" />
      </Field>
      <Label className="justify-between gap-4 rounded-lg border p-3 font-normal">
        Enabled
        <Switch checked={enabled} onCheckedChange={setEnabled} />
      </Label>
    </FormPanel>
  );
}

function ScheduleRuns({ row, onClose }: { row: ScheduleRow; onClose: () => void }) {
  const { data, error } = useLoad<ScheduleRun[]>(() => api(`/api/schedules/${row.id}/runs`), [row.id]);
  return (
    <Section title={`${row.name}: history`} sub="The last 50 runs, newest first." actions={<Button variant="outline" onClick={onClose}>Back</Button>}>
      {!data ? <Pending error={error} /> : data.length === 0 ? <Blank>It has not run yet.</Blank> : null}
      <div className="grid gap-2">
        {data?.map((r) => (
          <details key={r.id} className="rounded-lg border p-3 text-sm" open={r.id === data[0]!.id}>
            <summary className="flex cursor-pointer items-center gap-2">
              <StatusBadge status={r.status === "ok" ? "healthy" : r.status === "running" ? "starting" : "unhealthy"} /> {when(r.startedAt)}
            </summary>
            <pre className="mt-2 max-h-72 overflow-auto whitespace-pre-wrap rounded bg-muted p-2 font-mono text-xs">{r.output || "(no output)"}</pre>
          </details>
        ))}
      </div>
    </Section>
  );
}

/* ---- Volume backups ---- */

interface VJob { id: string; volume: string; schedule: string; hour: number; weekday: number; keep: number; remote: string | null; enabled: boolean; nextRun: number | null }
interface VRun { id: string; volume: string; status: string; file: string | null; size: number | null; offsite: string | null; error: string | null; startedAt: number }
const DAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

export function VolumeBackups({ s }: { s: ServiceView }) {
  const { data, error, reload } = useLoad<{ volumes: string[]; jobs: VJob[]; runs: VRun[] }>(() => api(`/api/services/${s.id}/volume-backups`), [s.id]);
  const [editing, setEditing] = useState<VJob | "new" | null>(null);
  const [restoring, setRestoring] = useState<VRun | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  if (!data) return <Pending error={error} />;
  const now = async (volume: string) => {
    setBusy(volume);
    try {
      const r = await api<VRun>(`/api/services/${s.id}/volume-backups/run`, { volume });
      r.status === "ok" ? toast.success(`${volume} backed up`) : toast.error(r.error ?? "Backup failed");
    } catch (e) {
      err(e);
    } finally {
      setBusy(null);
      reload();
    }
  };
  if (editing) return <VolumeForm s={s} volumes={data.volumes} job={editing === "new" ? null : editing} onClose={() => setEditing(null)} onSaved={reload} />;
  if (restoring)
    return (
      <FormPanel
        onClose={() => setRestoring(null)}
        title="Restore volume"
        description={`${restoring.volume} from ${when(restoring.startedAt)}`}
        submit="Restore"
        destructive
        busy={busy === "restore"}
        onSubmit={async () => {
          setBusy("restore");
          try {
            await api(`/api/volume-backup-runs/${restoring.id}/restore`, {});
            toast.success("Volume restored");
            setRestoring(null);
          } catch (e) {
            err(e);
          } finally {
            setBusy(null);
          }
        }}
      >
        <Alert>Files in the backup replace files of the same name in the volume. Files made since then stay. Stop the service first if it writes to these files all the time.</Alert>
      </FormPanel>
    );
  return (
    <div className="grid gap-4">
      <Section
        title="Volume backups"
        sub="Copies of the folders this service keeps outside its container (uploads, SQLite files). Each is a .tar file under Circe's data folder, and can be sent offsite with rclone."
        actions={
          <Button disabled={data.volumes.length === 0} onClick={() => setEditing("new")}>
            <Plus /> Add backup
          </Button>
        }
      >
        {data.volumes.length === 0 ? <Blank>This service has no named volumes, or it has not been deployed yet.</Blank> : null}
        <div className="grid gap-2">
          {data.volumes.map((v) => (
            <Row key={v}>
              <span className="font-mono text-xs">{v}</span>
              <Button size="sm" variant="outline" disabled={busy === v} onClick={() => now(v)}>
                {busy === v ? "Backing up..." : "Back up now"}
              </Button>
            </Row>
          ))}
          {data.jobs.map((j) => (
            <Row key={j.id}>
              <div className="grid gap-0.5">
                <span className="font-medium">{j.volume} {j.enabled ? null : <Badge variant="secondary">Off</Badge>}</span>
                <span className="text-xs text-muted-foreground">
                  {j.schedule === "manual" ? "Manual only" : j.schedule === "hourly" ? "Every hour" : j.schedule === "daily" ? `Daily at ${j.hour}:00` : `${DAYS[j.weekday]} at ${j.hour}:00`}  ·  keep {j.keep}{j.remote ? `  ·  offsite ${j.remote}` : ""}
                </span>
              </div>
              <div className="flex gap-1">
                <IconButton label="Edit" variant="ghost" size="icon" onClick={() => setEditing(j)}>
                  <Pencil />
                </IconButton>
                <Confirm title="Delete this backup schedule?" description="Backup files already made stay on disk." action="Delete" destructive onConfirm={() => api(`/api/volume-backups/${j.id}`, undefined, "DELETE").then(reload, err)}>
                  <IconButton label="Delete" variant="ghost" size="icon" className="text-destructive">
                    <Trash2 />
                  </IconButton>
                </Confirm>
              </div>
            </Row>
          ))}
        </div>
      </Section>
      <Section title="History" sub="Newest first.">
        {data.runs.length === 0 ? <Blank>No backups yet.</Blank> : null}
        <div className="grid gap-2">
          {data.runs.map((r) => (
            <Row key={r.id}>
              <div className="grid gap-0.5">
                <span className="flex items-center gap-2">
                  <StatusBadge status={r.status === "ok" ? "healthy" : r.status === "running" ? "starting" : "unhealthy"} /> <span className="font-mono text-xs">{r.volume}</span>
                </span>
                <span className="text-xs text-muted-foreground">{when(r.startedAt)}{r.size ? `  ·  ${bytes(r.size)}` : ""}{r.offsite ? `  ·  sent to ${r.offsite}` : ""}{r.error ? `  ·  ${r.error}` : ""}</span>
              </div>
              {r.status === "ok" && r.file ? (
                <Button size="sm" variant="outline" onClick={() => setRestoring(r)}>
                  <RotateCw /> Restore
                </Button>
              ) : null}
            </Row>
          ))}
        </div>
      </Section>
    </div>
  );
}

function VolumeForm({ s, volumes, job, onClose, onSaved }: { s: ServiceView; volumes: string[]; job: VJob | null; onClose: () => void; onSaved: () => void }) {
  const [f, setF] = useState({ volume: job?.volume ?? volumes[0] ?? "", schedule: job?.schedule ?? "daily", hour: String(job?.hour ?? 3), weekday: String(job?.weekday ?? 0), keep: String(job?.keep ?? 7), remote: job?.remote ?? "", enabled: job?.enabled ?? true });
  const set = (k: keyof typeof f) => (v: string | boolean) => setF((x) => ({ ...x, [k]: v }));
  const [busy, setBusy] = useState(false);
  return (
    <FormPanel
      onClose={onClose}
      title={job ? "Edit volume backup" : "Add volume backup"}
      submit="Save"
      busy={busy}
      disabled={!f.volume}
      onSubmit={async () => {
        setBusy(true);
        try {
          await api(`/api/services/${s.id}/volume-backups`, { id: job?.id, ...f, hour: +f.hour, weekday: +f.weekday, keep: +f.keep, remote: f.remote.trim() || null });
          onSaved();
          onClose();
        } catch (e) {
          err(e);
        } finally {
          setBusy(false);
        }
      }}
    >
      <Field label="Volume" id="vb-vol">
        <Select id="vb-vol" value={f.volume} onChange={set("volume")} options={volumes.map((v) => ({ value: v, label: v }))} />
      </Field>
      <Field label="Schedule" id="vb-sched">
        <Select id="vb-sched" value={f.schedule} onChange={set("schedule")} options={[{ value: "manual", label: "Manual only" }, { value: "hourly", label: "Hourly" }, { value: "daily", label: "Daily" }, { value: "weekly", label: "Weekly" }]} />
      </Field>
      {f.schedule === "daily" || f.schedule === "weekly" ? (
        <Field label="Hour (0-23)" id="vb-hour">
          <Input id="vb-hour" type="number" min={0} max={23} value={f.hour} onChange={(e) => set("hour")(e.target.value)} />
        </Field>
      ) : null}
      {f.schedule === "weekly" ? (
        <Field label="Day" id="vb-day">
          <Select id="vb-day" value={f.weekday} onChange={set("weekday")} options={DAYS.map((d, i) => ({ value: String(i), label: d }))} />
        </Field>
      ) : null}
      <Field label="Keep the last" id="vb-keep" hint="Older backup files are deleted.">
        <Input id="vb-keep" type="number" min={1} max={365} value={f.keep} onChange={(e) => set("keep")(e.target.value)} />
      </Field>
      <Field label="Offsite (optional)" id="vb-remote" hint="An rclone remote and folder, like b2:my-bucket/circe. Needs rclone installed and set up on this PC.">
        <Input id="vb-remote" value={f.remote} onChange={(e) => set("remote")(e.target.value)} placeholder="remote:folder" />
      </Field>
      <Label className="justify-between gap-4 rounded-lg border p-3 font-normal">
        Enabled
        <Switch checked={f.enabled} onCheckedChange={set("enabled")} />
      </Label>
    </FormPanel>
  );
}

/* ---- Patches ---- */

interface Patch { id: string; path: string; kind: "replace" | "delete"; content: string; enabled: boolean }

export function Patches({ s }: { s: ServiceView }) {
  const { data, error, reload } = useLoad<Patch[]>(() => api(`/api/services/${s.id}/patches`), [s.id]);
  const [editing, setEditing] = useState<Patch | "new" | null>(null);
  if (!data) return <Pending error={error} />;
  if (editing) return <PatchForm s={s} row={editing === "new" ? null : editing} onClose={() => setEditing(null)} onSaved={reload} />;
  return (
    <Section
      title="Patches"
      sub="Change files in the checkout just before every build, without touching the repository: use a different Dockerfile, a production config, or leave a file out. The checkout is reset each deploy, so patches always apply to fresh code."
      actions={
        <Button onClick={() => setEditing("new")}>
          <Plus /> Add patch
        </Button>
      }
    >
      {data.length === 0 ? <Blank>No patches.</Blank> : null}
      <div className="grid gap-2">
        {data.map((p) => (
          <Row key={p.id}>
            <span className="flex items-center gap-2">
              <span className="font-mono text-xs">{p.path}</span>
              <Badge variant="secondary">{p.kind === "delete" ? "Delete" : "Replace"}</Badge>
              {p.enabled ? null : <Badge variant="secondary">Off</Badge>}
            </span>
            <div className="flex gap-1">
              <IconButton label="Edit" variant="ghost" size="icon" onClick={() => setEditing(p)}>
                <Pencil />
              </IconButton>
              <Confirm title="Delete this patch?" description="The next deploy uses the file from the repository." action="Delete" destructive onConfirm={() => api(`/api/patches/${p.id}`, undefined, "DELETE").then(reload, err)}>
                <IconButton label="Delete" variant="ghost" size="icon" className="text-destructive">
                  <Trash2 />
                </IconButton>
              </Confirm>
            </div>
          </Row>
        ))}
      </div>
    </Section>
  );
}

function PatchForm({ s, row, onClose, onSaved }: { s: ServiceView; row: Patch | null; onClose: () => void; onSaved: () => void }) {
  const [path, setPath] = useState(row?.path ?? "");
  const [kind, setKind] = useState<string>(row?.kind ?? "replace");
  const [content, setContent] = useState(row?.content ?? "");
  const [enabled, setEnabled] = useState(row?.enabled ?? true);
  const [busy, setBusy] = useState(false);
  const load = async () => {
    try {
      const r = await api<{ found: boolean; content: string }>(`/api/services/${s.id}/patches/file?path=${encodeURIComponent(path)}`);
      r.found ? setContent(r.content) : toast.message("That file is not in the last checkout. Deploy once first, or type it in.");
    } catch (e) {
      err(e);
    }
  };
  return (
    <FormPanel
      onClose={onClose}
      title={row ? "Edit patch" : "Add patch"}
      description="Paths are inside the repository, like Dockerfile or config/app.conf."
      submit="Save"
      busy={busy}
      disabled={!path.trim()}
      onSubmit={async () => {
        setBusy(true);
        try {
          await api(`/api/services/${s.id}/patches`, { id: row?.id, path, kind, content, enabled });
          onSaved();
          onClose();
        } catch (e) {
          err(e);
        } finally {
          setBusy(false);
        }
      }}
    >
      <Field label="File" id="pa-path">
        <Input id="pa-path" value={path} onChange={(e) => setPath(e.target.value)} className="font-mono" placeholder="Dockerfile" />
      </Field>
      <Field label="Action" id="pa-kind">
        <Select id="pa-kind" value={kind} onChange={setKind} options={[{ value: "replace", label: "Replace the file with the text below" }, { value: "delete", label: "Delete the file" }]} />
      </Field>
      {kind === "replace" ? (
        <Field label="New contents" id="pa-body">
          <Area id="pa-body" value={content} onChange={(e) => setContent(e.target.value)} rows={14} />
          <Button type="button" size="sm" variant="outline" className="mt-2 justify-self-start" disabled={!path.trim()} onClick={load}>
            Start from the file in the last checkout
          </Button>
        </Field>
      ) : null}
      <Label className="justify-between gap-4 rounded-lg border p-3 font-normal">
        Enabled
        <Switch checked={enabled} onCheckedChange={setEnabled} />
      </Label>
    </FormPanel>
  );
}

/* ---- Preview deployments ---- */

interface PreviewData { config: { enabled: boolean; domain: string; limit: number }; previews: { serviceId: string; name: string; pr: number; title: string; sha: string; status: string; url: string | null }[] }

export function Previews({ s }: { s: ServiceView }) {
  const { data, error, reload } = useLoad<PreviewData>(() => api(`/api/services/${s.id}/previews`), [s.id]);
  const [editing, setEditing] = useState(false);
  const [busy, setBusy] = useState(false);
  if (!data) return <Pending error={error} />;
  if (!s.spec?.github) return <Alert>Preview deployments need a service created from a GitHub repository (Git Providers).</Alert>;
  if (editing) return <PreviewForm s={s} cfg={data.config} onClose={() => setEditing(false)} onSaved={reload} />;
  const sync = async () => {
    setBusy(true);
    try {
      await api(`/api/services/${s.id}/previews/sync`, {});
      toast.success("Checked your pull requests");
    } catch (e) {
      err(e);
    } finally {
      setBusy(false);
      reload();
    }
  };
  return (
    <Section
      title="Preview deployments"
      sub="Each open pull request from a branch of this repository gets its own copy of this service on its own address, rebuilt on every push and removed when the pull request closes. Pull requests from forks are never built."
      actions={
        <>
          <Button variant="outline" disabled={busy || !data.config.enabled} onClick={sync}>
            <RefreshCw /> {busy ? "Checking..." : "Check now"}
          </Button>
          <Button onClick={() => setEditing(true)}>{data.config.enabled ? "Settings" : "Turn on"}</Button>
        </>
      }
    >
      {!data.config.enabled ? <Blank>Previews are off.</Blank> : data.previews.length === 0 ? <Blank>No open pull requests. They are checked every two minutes.</Blank> : null}
      <div className="grid gap-2">
        {data.previews.map((p) => (
          <Row key={p.serviceId}>
            <div className="grid gap-0.5">
              <span className="font-medium">#{p.pr} {p.title}</span>
              <span className="text-xs text-muted-foreground">{p.name}  ·  {p.sha ? p.sha.slice(0, 8) : "waiting for first build"}  ·  {p.status}</span>
            </div>
            <div className="flex items-center gap-1">
              {p.url ? (
                <Button size="sm" variant="outline" asChild>
                  <a href={p.url} target="_blank" rel="noreferrer">
                    <ExternalLink /> Open
                  </a>
                </Button>
              ) : null}
              <Confirm title={`Remove preview #${p.pr}?`} description="Stops and removes its container and address. It comes back if the pull request is still open at the next check, so close the pull request to keep it gone." action="Remove" destructive onConfirm={() => api(`/api/services/${s.id}/previews/${p.serviceId}`, undefined, "DELETE").then(reload, err)}>
                <IconButton label="Remove" variant="ghost" size="icon" className="text-destructive">
                  <Trash2 />
                </IconButton>
              </Confirm>
            </div>
          </Row>
        ))}
      </div>
    </Section>
  );
}

function PreviewForm({ s, cfg, onClose, onSaved }: { s: ServiceView; cfg: PreviewData["config"]; onClose: () => void; onSaved: () => void }) {
  const [enabled, setEnabled] = useState(cfg.enabled);
  const [domain, setDomain] = useState(cfg.domain);
  const [limit, setLimit] = useState(String(cfg.limit || 3));
  const [busy, setBusy] = useState(false);
  return (
    <FormPanel
      onClose={onClose}
      title="Preview deployments"
      submit="Save"
      busy={busy}
      onSubmit={async () => {
        setBusy(true);
        try {
          await api(`/api/services/${s.id}/preview`, { enabled, domain, limit: +limit });
          onSaved();
          onClose();
        } catch (e) {
          err(e);
        } finally {
          setBusy(false);
        }
      }}
    >
      <Label className="justify-between gap-4 rounded-lg border p-3 font-normal">
        Preview every open pull request
        <Switch checked={enabled} onCheckedChange={setEnabled} />
      </Label>
      <Field label="Domain" id="pv-domain" hint="Previews live at web-pr-7.<this domain>. Point a wildcard DNS record (*.preview.example.com) at your tunnel, or connect Cloudflare and Circe adds each record itself.">
        <Input id="pv-domain" value={domain} onChange={(e) => setDomain(e.target.value)} placeholder="preview.example.com" />
      </Field>
      <Field label="At most" id="pv-limit" hint="The most recently updated pull requests, up to 10. Each preview is a full copy, so keep this small on a home PC.">
        <Input id="pv-limit" type="number" min={1} max={10} value={limit} onChange={(e) => setLimit(e.target.value)} />
      </Field>
    </FormPanel>
  );
}
