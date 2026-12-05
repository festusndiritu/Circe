import { mkdir, rm, stat } from "node:fs/promises";
import { basename, join } from "node:path";
import { findServiceContainers, newId, run, type Engine } from "@circe/core";
import type { Store } from "./store.ts";

export type Schedule = "manual" | "hourly" | "daily" | "weekly";

export interface BackupJob {
  id: string;
  serviceId: string;
  database: string;
  schedule: Schedule;
  hour: number;
  weekday: number;
  keep: number;
  remote: string | null;
  enabled: boolean;
  nextRun: number | null;
}

export interface BackupRun {
  id: string;
  jobId: string | null;
  serviceId: string;
  database: string;
  status: "running" | "ok" | "failed";
  file: string | null;
  size: number | null;
  offsite: string | null;
  error: string | null;
  startedAt: number;
  finishedAt: number | null;
}

export const DB_NAME = /^[A-Za-z0-9_][A-Za-z0-9_-]{0,62}$/;
export const REMOTE = /^[A-Za-z0-9_][A-Za-z0-9_ .-]*:.*$/;

/** The next time a job is due after `from`, in this PC's local time. */
export function nextRun(j: { schedule: Schedule; hour: number; weekday: number }, from: number): number | null {
  if (j.schedule === "manual") return null;
  const d = new Date(from);
  if (j.schedule === "hourly") {
    d.setMinutes(0, 0, 0);
    d.setHours(d.getHours() + 1);
    return d.getTime();
  }
  d.setHours(j.hour, 0, 0, 0);
  while (d.getTime() <= from || (j.schedule === "weekly" && d.getDay() !== j.weekday)) d.setDate(d.getDate() + 1);
  return d.getTime();
}

const toJob = (r: any): BackupJob => ({
  id: r.id, serviceId: r.service_id, database: r.database, schedule: r.schedule, hour: r.hour,
  weekday: r.weekday, keep: r.keep, remote: r.remote, enabled: !!r.enabled, nextRun: r.next_run,
});
const toRun = (r: any): BackupRun => ({
  id: r.id, jobId: r.job_id, serviceId: r.service_id, database: r.database, status: r.status, file: r.file,
  size: r.size, offsite: r.offsite, error: r.error, startedAt: r.started_at, finishedAt: r.finished_at,
});

export async function rcloneCli(args: string[]) {
  const r = await run("rclone", args, { timeoutMs: 60 * 60_000 });
  if (r.code !== 0) throw new Error(r.stderr.trim() || `rclone exited with code ${r.code}`);
}

// Run inside the database container, with the database name passed as $1 (never spliced into the script).
const DUMP = 'pg_dump -U "${POSTGRES_USER:-postgres}" -Fc -f "$2" "$1"';
const CREATE = 'createdb -U "${POSTGRES_USER:-postgres}" "$1"';
const RESTORE_NEW = 'pg_restore -U "${POSTGRES_USER:-postgres}" --exit-on-error --no-owner -d "$1" "$2"';
const RESTORE_REPLACE = 'pg_restore -U "${POSTGRES_USER:-postgres}" --single-transaction --clean --if-exists -d "$1" "$2"';
const sh = (script: string, ...args: string[]) => ["sh", "-c", script, "sh", ...args];

export class Backups {
  private busy = new Set<string>(); // service ids

  constructor(
    private readonly store: Store,
    private readonly engine: Engine,
    private readonly dataDir: string,
    private readonly rclone: (args: string[]) => Promise<void> = rcloneCli,
    private readonly now: () => number = () => Date.now(),
  ) {}

  jobs(serviceId?: string): BackupJob[] {
    const q = serviceId
      ? this.store.db.query("SELECT * FROM backup_jobs WHERE service_id=? ORDER BY rowid").all(serviceId)
      : this.store.db.query("SELECT * FROM backup_jobs ORDER BY rowid").all();
    return q.map(toJob);
  }
  job(id: string): BackupJob | null {
    const r = this.store.db.query("SELECT * FROM backup_jobs WHERE id=?").get(id);
    return r ? toJob(r) : null;
  }
  runs(serviceId?: string, limit = 100): BackupRun[] {
    const q = serviceId
      ? this.store.db.query("SELECT * FROM backup_runs WHERE service_id=? ORDER BY started_at DESC, rowid DESC LIMIT ?").all(serviceId, limit)
      : this.store.db.query("SELECT * FROM backup_runs ORDER BY started_at DESC, rowid DESC LIMIT ?").all(limit);
    return q.map(toRun);
  }
  getRun(id: string): BackupRun | null {
    const r = this.store.db.query("SELECT * FROM backup_runs WHERE id=?").get(id);
    return r ? toRun(r) : null;
  }

  save(j: Omit<BackupJob, "id" | "nextRun">, id: string = newId("b")): BackupJob {
    if (!DB_NAME.test(j.database)) throw new Error("database name may only contain letters, digits, _ and -");
    if (!["manual", "hourly", "daily", "weekly"].includes(j.schedule)) throw new Error("unknown schedule");
    if (!(Number.isInteger(j.keep) && j.keep >= 1 && j.keep <= 365)) throw new Error("keep must be between 1 and 365");
    if (!(Number.isInteger(j.hour) && j.hour >= 0 && j.hour <= 23)) throw new Error("hour must be between 0 and 23");
    if (!(Number.isInteger(j.weekday) && j.weekday >= 0 && j.weekday <= 6)) throw new Error("weekday must be between 0 and 6");
    if (j.remote && !REMOTE.test(j.remote)) throw new Error("offsite target must look like remote:folder (an rclone remote)");
    const next = j.enabled ? nextRun(j, this.now()) : null;
    this.store.db
      .query(
        `INSERT INTO backup_jobs(id,service_id,database,schedule,hour,weekday,keep,remote,enabled,next_run) VALUES(?,?,?,?,?,?,?,?,?,?)
         ON CONFLICT(id) DO UPDATE SET database=excluded.database, schedule=excluded.schedule, hour=excluded.hour, weekday=excluded.weekday,
         keep=excluded.keep, remote=excluded.remote, enabled=excluded.enabled, next_run=excluded.next_run`,
      )
      .run(id, j.serviceId, j.database, j.schedule, j.hour, j.weekday, j.keep, j.remote || null, j.enabled ? 1 : 0, next);
    return this.job(id)!;
  }
  remove(id: string) {
    this.store.db.query("DELETE FROM backup_jobs WHERE id=?").run(id); // files stay on disk
  }

  private async containerOf(serviceId: string) {
    const s = this.store.getService(serviceId);
    const p = s && this.store.getProject(s.projectId);
    if (!s || !p) throw new Error("no such service");
    const c = findServiceContainers(await this.engine.listContainers(), p.name, s.name).find((x) => x.state === "running");
    if (!c) throw new Error(`${s.name} is not running`);
    return { s, p, name: c.name };
  }

  /** Dump one database now. Always records a run, successful or not. */
  async backup(serviceId: string, database: string, job?: BackupJob): Promise<BackupRun> {
    if (!DB_NAME.test(database)) throw new Error("invalid database name");
    if (this.busy.has(serviceId)) throw new Error("a backup or restore of this service is already running");
    this.busy.add(serviceId);
    const id = newId("r");
    this.store.db
      .query("INSERT INTO backup_runs(id,job_id,service_id,database,status,started_at) VALUES(?,?,?,?,'running',?)")
      .run(id, job?.id ?? null, serviceId, database, this.now());
    try {
      const { s, p, name } = await this.containerOf(serviceId);
      const dir = join(this.dataDir, "backups", p.name, s.name);
      await mkdir(dir, { recursive: true });
      const stamp = new Date(this.now()).toISOString().replace(/[:.]/g, "-");
      const file = join(dir, `${database}-${stamp}-${id.slice(-4)}.dump`);
      const tmp = `/tmp/circe-${id}.dump`;
      try {
        await this.engine.exec(name, sh(DUMP, database, tmp));
        await this.engine.copyFrom(name, tmp, file);
      } finally {
        await this.engine.exec(name, ["rm", "-f", tmp]).catch(() => {});
      }
      const size = (await stat(file)).size;
      if (size === 0) throw new Error("the dump is empty");
      let offsite: string | null = null;
      if (job?.remote) {
        try {
          await this.rclone(["copyto", file, `${job.remote.replace(/\/$/, "")}${job.remote.endsWith(":") ? "" : "/"}${basename(file)}`]);
          offsite = "copied";
        } catch (e) {
          offsite = `failed: ${(e as Error).message}`;
        }
      }
      this.store.db.query("UPDATE backup_runs SET status='ok', file=?, size=?, offsite=?, finished_at=? WHERE id=?").run(file, size, offsite, this.now(), id);
      if (job) await this.prune(job);
    } catch (e) {
      this.store.db.query("UPDATE backup_runs SET status='failed', error=?, finished_at=? WHERE id=?").run((e as Error).message, this.now(), id);
    } finally {
      this.busy.delete(serviceId);
    }
    return this.getRun(id)!;
  }

  /** Keep the newest `keep` successful dumps of a job. Failed runs never push good ones out. */
  private async prune(job: BackupJob) {
    const old = this.runs(job.serviceId, 10_000).filter((r) => r.jobId === job.id && r.status === "ok").slice(job.keep);
    for (const r of old) {
      if (r.file) await rm(r.file, { force: true });
      this.store.db.query("DELETE FROM backup_runs WHERE id=?").run(r.id);
    }
  }

  /**
   * `new` restores into a database that does not exist yet. `replace` overwrites the original,
   * after taking a safety backup, inside one transaction.
   */
  async restore(runId: string, mode: "new" | "replace", newName?: string) {
    const r = this.getRun(runId);
    if (!r || r.status !== "ok" || !r.file) throw new Error("that backup cannot be restored");
    await stat(r.file).catch(() => {
      throw new Error("the backup file is no longer on disk");
    });
    const database = mode === "new" ? (newName ?? "") : r.database;
    if (!DB_NAME.test(database)) throw new Error("database name may only contain letters, digits, _ and -");
    if (mode === "replace") {
      const safety = await this.backup(r.serviceId, r.database);
      if (safety.status !== "ok") throw new Error(`safety backup failed, nothing was changed: ${safety.error}`);
    }
    if (this.busy.has(r.serviceId)) throw new Error("a backup or restore of this service is already running");
    this.busy.add(r.serviceId);
    try {
      const { name } = await this.containerOf(r.serviceId);
      const tmp = `/tmp/circe-restore-${r.id}.dump`;
      await this.engine.copyTo(name, r.file, tmp);
      try {
        if (mode === "new") await this.engine.exec(name, sh(CREATE, database));
        await this.engine.exec(name, sh(mode === "new" ? RESTORE_NEW : RESTORE_REPLACE, database, tmp));
      } finally {
        await this.engine.exec(name, ["rm", "-f", tmp]).catch(() => {});
      }
    } finally {
      this.busy.delete(r.serviceId);
    }
    return { database };
  }

  /** Run every job that is due. */
  async tick() {
    const t = this.now();
    for (const j of this.jobs().filter((x) => x.enabled && x.nextRun !== null && x.nextRun <= t)) {
      if (this.busy.has(j.serviceId)) continue;
      this.store.db.query("UPDATE backup_jobs SET next_run=? WHERE id=?").run(nextRun(j, t), j.id);
      const r = await this.backup(j.serviceId, j.database, j);
      this.store.audit("scheduler", `backup.${r.status}`, j.database, r.error ?? undefined);
    }
  }

  failStale() {
    this.store.db.query("UPDATE backup_runs SET status='failed', error='Circe stopped while this was running', finished_at=? WHERE status='running'").run(this.now());
  }
}
