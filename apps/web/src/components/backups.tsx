import { History, Pencil, Play, Trash2 } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { ago, api, bytes, type BackupJob, type BackupRun } from "@/api";
import { Blank, Confirm, Field, IconButton, SearchInput, StatusBadge } from "@/components/common";
import { Button } from "@/components/ui/button";
import { FormDialog } from "@/components/ui/dialog";
import { FilterMenu, Select } from "@/components/ui/dropdown";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { err, matches, options, passes } from "@/pages/shared";

const DAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const hh = (h: number) => `${String(h).padStart(2, "0")}:00`;
export const describe = (j: BackupJob) =>
  j.schedule === "manual" ? "Only when you run it" : j.schedule === "hourly" ? "Every hour" : j.schedule === "daily" ? `Daily at ${hh(j.hour)}` : `${DAYS[j.weekday]}s at ${hh(j.hour)}`;

const Item = ({ label, value }: { label: string; value: string }) => (
  <div className="min-w-0">
    <p className="text-xs font-medium text-muted-foreground">{label}</p>
    <p className="truncate text-sm" title={value}>{value}</p>
  </div>
);

export function JobList({ jobs, onChange, onEdit, showService }: { jobs: BackupJob[]; onChange: () => void; onEdit: (j: BackupJob) => void; showService?: boolean }) {
  const [running, setRunning] = useState<string | null>(null);
  async function runNow(j: BackupJob) {
    setRunning(j.id);
    try {
      const r = await api<BackupRun>(`/api/backups/jobs/${j.id}/run`, {});
      if (r.status === "ok") toast.success(`Backed up ${j.database}`);
      else toast.error(r.error ?? "Backup failed");
    } catch (e) {
      err(e);
    }
    setRunning(null);
    onChange();
  }
  if (jobs.length === 0) return <Blank>No backups set up yet.</Blank>;
  return (
    <div className="grid gap-3">
      {jobs.map((j) => (
        <div key={j.id} className="flex flex-col gap-3 rounded-lg border p-4 sm:flex-row sm:items-center">
          <div className="grid flex-1 gap-3">
            <div className="flex items-center gap-2 text-xs text-muted-foreground">
              <StatusBadge status={running === j.id ? "building" : j.enabled ? "active" : "paused"} />
              {j.nextRun ? `Next: ${new Date(j.nextRun).toLocaleString([], { weekday: "short", hour: "2-digit", minute: "2-digit" })}` : null}
            </div>
            <div className="grid grid-cols-2 gap-3 md:grid-cols-5">
              <Item label={showService ? "Service" : "Destination"} value={showService ? `${j.projectName} / ${j.serviceName}` : "This PC"} />
              <Item label="Database" value={j.database} />
              <Item label="Schedule" value={describe(j)} />
              <Item label="Offsite copy" value={j.remote ?? "None"} />
              <Item label="Keep latest" value={String(j.keep)} />
            </div>
          </div>
          <div className="flex justify-end">
            <IconButton label="Back up now" disabled={!!running} onClick={() => runNow(j)}>
              <Play />
            </IconButton>
            <IconButton label="Edit backup" onClick={() => onEdit(j)}>
              <Pencil />
            </IconButton>
            <Confirm title="Delete this backup schedule?" description="Dump files already made stay on disk." action="Delete" destructive onConfirm={() => api(`/api/backups/jobs/${j.id}`, undefined, "DELETE").then(onChange, err)}>
              <IconButton label="Delete backup">
                <Trash2 />
              </IconButton>
            </Confirm>
          </div>
        </div>
      ))}
    </div>
  );
}

/** `job` null creates a new one. Mount it only while open so the form starts from the right values. */
export function JobDialog({ job, services, onClose, onSaved }: { job: BackupJob | null; services: { id: string; label: string }[]; onClose: () => void; onSaved: () => void }) {
  const [f, setF] = useState({
    serviceId: job?.serviceId ?? (services.length === 1 ? services[0]!.id : ""),
    database: job?.database ?? "",
    schedule: job?.schedule ?? "daily",
    hour: String(job?.hour ?? 2),
    weekday: String(job?.weekday ?? 0),
    keep: String(job?.keep ?? 7),
    remote: job?.remote ?? "",
    enabled: job?.enabled ?? true,
  });
  const [busy, setBusy] = useState(false);
  const set = (patch: Partial<typeof f>) => setF({ ...f, ...patch });
  async function save() {
    setBusy(true);
    try {
      const body = { ...f, hour: Number(f.hour), weekday: Number(f.weekday), keep: Number(f.keep) };
      await api(job ? `/api/backups/jobs/${job.id}` : `/api/services/${f.serviceId}/backups`, body, job ? "PUT" : "POST");
      toast.success("Backup saved");
      onSaved();
      onClose();
    } catch (e) {
      err(e);
      setBusy(false);
    }
  }
  return (
    <FormDialog open onClose={onClose} title={job ? "Edit backup" : "Create backup"} description="A compressed pg_dump, saved on this PC." submit={job ? "Save changes" : "Create backup"} busy={busy} disabled={!f.serviceId || !f.database} onSubmit={save}>
      {!job && services.length > 1 ? (
        <Field label="Database service" id="bk-service">
          <Select id="bk-service" value={f.serviceId} onChange={(serviceId) => set({ serviceId })} options={services.map((s) => ({ value: s.id, label: s.label }))} />
        </Field>
      ) : null}
      <Field label="Database name" id="bk-db">
        <Input id="bk-db" value={f.database} onChange={(e) => set({ database: e.target.value })} autoComplete="off" />
      </Field>
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="Schedule" id="bk-sched">
          <Select id="bk-sched" value={f.schedule} onChange={(v) => set({ schedule: v as BackupJob["schedule"] })} options={[{ value: "hourly", label: "Hourly" }, { value: "daily", label: "Daily" }, { value: "weekly", label: "Weekly" }, { value: "manual", label: "Manual only" }]} />
        </Field>
        {f.schedule === "weekly" ? (
          <Field label="Day" id="bk-day">
            <Select id="bk-day" value={f.weekday} onChange={(weekday) => set({ weekday })} options={DAYS.map((d, i) => ({ value: String(i), label: d }))} />
          </Field>
        ) : null}
        {f.schedule === "daily" || f.schedule === "weekly" ? (
          <Field label="Time" id="bk-hour">
            <Select id="bk-hour" value={f.hour} onChange={(hour) => set({ hour })} options={Array.from({ length: 24 }, (_, i) => ({ value: String(i), label: hh(i) }))} />
          </Field>
        ) : null}
        <Field label="Keep latest" id="bk-keep">
          <Input id="bk-keep" inputMode="numeric" value={f.keep} onChange={(e) => set({ keep: e.target.value })} />
        </Field>
      </div>
      <Field label="Offsite copy (optional)" id="bk-remote" hint="An rclone remote already set up on this PC, for example b2:pava-backups/db.">
        <Input id="bk-remote" value={f.remote} placeholder="remote:folder" onChange={(e) => set({ remote: e.target.value })} />
      </Field>
      <Label className="justify-between rounded-lg border p-3 font-normal">
        Run on schedule
        <Switch checked={f.enabled} onCheckedChange={(enabled) => set({ enabled })} />
      </Label>
    </FormDialog>
  );
}

export function RestoreDialog({ run, onClose, onDone }: { run: BackupRun; onClose: () => void; onDone: () => void }) {
  const [mode, setMode] = useState("new");
  const [database, setDatabase] = useState(`${run.database}_restore`);
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const replace = mode === "replace";
  async function restore() {
    setBusy(true);
    try {
      const r = await api<{ database: string }>(`/api/backups/runs/${run.id}/restore`, { mode, database, password });
      toast.success(`Restored into ${r.database}`);
      onDone();
      onClose();
    } catch (e) {
      err(e);
      setBusy(false);
    }
  }
  return (
    <FormDialog open onClose={onClose} title="Restore backup" description={`${run.database}, taken ${new Date(run.startedAt).toLocaleString()}`} submit={replace ? "Replace database" : "Restore copy"} destructive={replace} busy={busy} disabled={replace ? !password : !database} onSubmit={restore}>
      <Field label="Restore to" id="rs-mode">
        <Select id="rs-mode" value={mode} onChange={setMode} options={[{ value: "new", label: "A new database (safe)" }, { value: "replace", label: `Replace ${run.database}` }]} />
      </Field>
      {replace ? (
        <Field label="Your password" id="rs-pw" hint="A safety backup is taken first. Stop apps that write to this database before replacing it.">
          <Input id="rs-pw" type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} />
        </Field>
      ) : (
        <Field label="New database name" id="rs-db">
          <Input id="rs-db" value={database} onChange={(e) => setDatabase(e.target.value)} />
        </Field>
      )}
    </FormDialog>
  );
}

export function RunHistory({ runs, onChange, showService }: { runs: BackupRun[]; onChange: () => void; showService?: boolean }) {
  const [q, setQ] = useState("");
  const [status, setStatus] = useState<string[]>([]);
  const [db, setDb] = useState<string[]>([]);
  const [restoring, setRestoring] = useState<BackupRun | null>(null);
  const shown = runs.filter((r) => matches(q, r.database, r.projectName, r.serviceName, r.error ?? "") && passes(status, r.status) && passes(db, r.database));
  if (runs.length === 0) return <Blank>No backups have run yet.</Blank>;
  return (
    <div className="grid gap-3">
      <div className="flex flex-wrap gap-2">
        <SearchInput value={q} onChange={setQ} placeholder="Search history..." />
        <FilterMenu label="databases" options={options(runs.map((r) => r.database))} selected={db} onChange={setDb} />
        <FilterMenu label="results" options={options(runs.map((r) => r.status))} selected={status} onChange={setStatus} />
      </div>
      {shown.length === 0 ? (
        <Blank>No run matches these filters.</Blank>
      ) : (
        <Table>
          <TableHeader>
            <TableRow>
              {["When", "Database", "Result", "Size"].map((h) => (
                <TableHead key={h}>{h}</TableHead>
              ))}
              <TableHead />
            </TableRow>
          </TableHeader>
          <TableBody>
            {shown.map((r) => (
              <TableRow key={r.id}>
                <TableCell className="whitespace-nowrap" title={new Date(r.startedAt).toLocaleString()}>{ago(r.startedAt)}</TableCell>
                <TableCell>
                  {r.database}
                  {showService ? <div className="text-xs text-muted-foreground">{r.projectName} / {r.serviceName}</div> : null}
                </TableCell>
                <TableCell>
                  <StatusBadge status={r.status === "running" ? "building" : r.status} />
                  {r.error ? <div className="mt-1 text-xs text-muted-foreground">{r.error}</div> : null}
                  {r.offsite ? <div className="mt-1 text-xs text-muted-foreground">Offsite: {r.offsite}</div> : null}
                </TableCell>
                <TableCell className="whitespace-nowrap">{bytes(r.size)}</TableCell>
                <TableCell className="text-right">
                  {r.status === "ok" ? (
                    <Button size="sm" variant="outline" onClick={() => setRestoring(r)}>
                      <History /> Restore
                    </Button>
                  ) : null}
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      )}
      {restoring ? <RestoreDialog run={restoring} onClose={() => setRestoring(null)} onDone={onChange} /> : null}
    </div>
  );
}
