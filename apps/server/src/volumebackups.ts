import { mkdir, rm, stat } from "node:fs/promises";
import { basename, join } from "node:path";
import { findServiceContainers, newId, type Engine } from "@circe/core";
import { REMOTE, nextRun, rcloneCli, type Schedule } from "./backups.ts";
import type { Store } from "./store.ts";

export interface VolumeJob {
  id: string;
  serviceId: string;
  volume: string;
  schedule: Schedule;
  hour: number;
  weekday: number;
  keep: number;
  remote: string | null;
  enabled: boolean;
  nextRun: number | null;
}
export interface VolumeRun {
  id: string;
  jobId: string | null;
  serviceId: string;
  volume: string;
  status: "running" | "ok" | "failed";
  file: string | null;
  size: number | null;
  offsite: string | null;
  error: string | null;
  startedAt: number;
  finishedAt: number | null;
}

const VOLUME = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$/;
const toJob = (r: any): VolumeJob => ({ id: r.id, serviceId: r.service_id, volume: r.volume, schedule: r.schedule, hour: r.hour, weekday: r.weekday, keep: r.keep, remote: r.remote, enabled: !!r.enabled, nextRun: r.next_run });
const toRun = (r: any): VolumeRun => ({ id: r.id, jobId: r.job_id, serviceId: r.service_id, volume: r.volume, status: r.status, file: r.file, size: r.size, offsite: r.offsite, error: r.error, startedAt: r.started_at, finishedAt: r.finished_at });

/** Copies of a service's named volumes (uploads, SQLite files, anything on disk the app keeps) as tar files. */
export class VolumeBackups {
  private busy = new Set<string>();
  constructor(
    private readonly store: Store,
    private readonly engine: Engine,
    private readonly dataDir: string,
    private readonly rclone: (args: string[]) => Promise<void> = rcloneCli,
    private readonly now: () => number = () => Date.now(),
  ) {}

  jobs(serviceId: string): VolumeJob[] {
    return (this.store.db.query("SELECT * FROM volume_backups WHERE service_id=? ORDER BY rowid").all(serviceId) as any[]).map(toJob);
  }
  job(id: string) {
    const r = this.store.db.query("SELECT * FROM volume_backups WHERE id=?").get(id);
    return r ? toJob(r) : null;
  }
  runs(serviceId: string, limit = 50): VolumeRun[] {
    return (this.store.db.query("SELECT * FROM volume_backup_runs WHERE service_id=? ORDER BY started_at DESC, rowid DESC LIMIT ?").all(serviceId, limit) as any[]).map(toRun);
  }
  getRun(id: string) {
    const r = this.store.db.query("SELECT * FROM volume_backup_runs WHERE id=?").get(id);
    return r ? toRun(r) : null;
  }

  private async target(serviceId: string, needRunning = true) {
    const s = this.store.getService(serviceId);
    const p = s && this.store.getProject(s.projectId);
    if (!s || !p) throw new Error("no such service");
    const all = findServiceContainers(await this.engine.listContainers(), p.name, s.name);
    const c = all.find((x) => x.state === "running") ?? (needRunning ? undefined : all[0]);
    if (!c) throw new Error(`${s.name} has no container yet. Deploy it first.`);
    return { s, p, c, all };
  }

  /** Named volumes this service mounts. */
  async volumes(serviceId: string): Promise<string[]> {
    const { all } = await this.target(serviceId, false);
    const names = new Set<string>();
    for (const c of all) for (const v of await this.engine.volumesOf(c.name)) names.add(v);
    return [...names];
  }

  save(j: Omit<VolumeJob, "id" | "nextRun">, id: string = newId("v")): VolumeJob {
    if (!VOLUME.test(j.volume)) throw new Error("that is not a volume name");
    if (!["manual", "hourly", "daily", "weekly"].includes(j.schedule)) throw new Error("unknown schedule");
    if (!(Number.isInteger(j.keep) && j.keep >= 1 && j.keep <= 365)) throw new Error("keep must be between 1 and 365");
    if (!(Number.isInteger(j.hour) && j.hour >= 0 && j.hour <= 23)) throw new Error("hour must be between 0 and 23");
    if (!(Number.isInteger(j.weekday) && j.weekday >= 0 && j.weekday <= 6)) throw new Error("weekday must be between 0 and 6");
    if (j.remote && !REMOTE.test(j.remote)) throw new Error("offsite target must look like remote:folder (an rclone remote)");
    const next = j.enabled ? nextRun(j, this.now()) : null;
    this.store.db
      .query(
        `INSERT INTO volume_backups(id,service_id,volume,schedule,hour,weekday,keep,remote,enabled,next_run) VALUES(?,?,?,?,?,?,?,?,?,?)
         ON CONFLICT(id) DO UPDATE SET volume=excluded.volume, schedule=excluded.schedule, hour=excluded.hour, weekday=excluded.weekday, keep=excluded.keep, remote=excluded.remote, enabled=excluded.enabled, next_run=excluded.next_run`,
      )
      .run(id, j.serviceId, j.volume, j.schedule, j.hour, j.weekday, j.keep, j.remote || null, j.enabled ? 1 : 0, next);
    return this.job(id)!;
  }
  remove(id: string) {
    this.store.db.query("DELETE FROM volume_backups WHERE id=?").run(id);
  }

  async backup(serviceId: string, volume: string, job?: VolumeJob): Promise<VolumeRun> {
    if (!VOLUME.test(volume)) throw new Error("that is not a volume name");
    if (this.busy.has(serviceId)) throw new Error("a volume backup or restore of this service is already running");
    this.busy.add(serviceId);
    const id = newId("r");
    this.store.db.query("INSERT INTO volume_backup_runs(id,job_id,service_id,volume,status,started_at) VALUES(?,?,?,?,'running',?)").run(id, job?.id ?? null, serviceId, volume, this.now());
    try {
      const { s, p } = await this.target(serviceId, false);
      // Only volumes this service really mounts: the name comes from the browser, and export reads any volume.
      if (!(await this.volumes(serviceId)).includes(volume)) throw new Error(`${s.name} does not use a volume called ${volume}`);
      const dir = join(this.dataDir, "backups", p.name, s.name, "volumes");
      await mkdir(dir, { recursive: true });
      const file = join(dir, `${volume}-${new Date(this.now()).toISOString().replace(/[:.]/g, "-")}-${id.slice(-4)}.tar`);
      await this.engine.exportVolume(volume, file);
      const size = (await stat(file)).size;
      if (size === 0) throw new Error("the archive is empty");
      let offsite: string | null = null;
      if (job?.remote) {
        try {
          await this.rclone(["copyto", file, `${job.remote.replace(/\/$/, "")}${job.remote.endsWith(":") ? "" : "/"}${basename(file)}`]);
          offsite = "copied";
        } catch (e) {
          offsite = `failed: ${(e as Error).message}`;
        }
      }
      this.store.db.query("UPDATE volume_backup_runs SET status='ok', file=?, size=?, offsite=?, finished_at=? WHERE id=?").run(file, size, offsite, this.now(), id);
      if (job) await this.prune(job);
    } catch (e) {
      this.store.db.query("UPDATE volume_backup_runs SET status='failed', error=?, finished_at=? WHERE id=?").run((e as Error).message, this.now(), id);
    } finally {
      this.busy.delete(serviceId);
    }
    return this.getRun(id)!;
  }

  private async prune(job: VolumeJob) {
    for (const r of this.runs(job.serviceId, 10_000).filter((x) => x.jobId === job.id && x.status === "ok").slice(job.keep)) {
      if (r.file) await rm(r.file, { force: true });
      this.store.db.query("DELETE FROM volume_backup_runs WHERE id=?").run(r.id);
    }
  }

  /**
   * Put a backup back into its volume. The service is stopped while files are written and started again afterwards.
   * Files in the archive replace files of the same name; files made since then are left in place.
   */
  async restore(runId: string) {
    const r = this.getRun(runId);
    if (!r || r.status !== "ok" || !r.file) throw new Error("that backup cannot be restored");
    await stat(r.file).catch(() => {
      throw new Error("the backup file is no longer on disk");
    });
    if (this.busy.has(r.serviceId)) throw new Error("a volume backup or restore of this service is already running");
    this.busy.add(r.serviceId);
    try {
      const { all } = await this.target(r.serviceId, false);
      if (!(await this.volumes(r.serviceId)).includes(r.volume)) throw new Error(`this service no longer uses ${r.volume}`);
      const wasRunning = all.filter((c) => c.state === "running").map((c) => c.name);
      if (wasRunning.length) await this.engine.stopContainers(wasRunning);
      try {
        await this.engine.importVolume(r.volume, r.file);
      } finally {
        if (wasRunning.length) await this.engine.startContainers(wasRunning);
      }
    } finally {
      this.busy.delete(r.serviceId);
    }
  }

  async tick() {
    const t = this.now();
    const due = (this.store.db.query("SELECT * FROM volume_backups WHERE enabled=1 AND next_run IS NOT NULL AND next_run <= ?").all(t) as any[]).map(toJob);
    for (const j of due) {
      if (this.busy.has(j.serviceId)) continue;
      this.store.db.query("UPDATE volume_backups SET next_run=? WHERE id=?").run(nextRun(j, t), j.id);
      const r = await this.backup(j.serviceId, j.volume, j);
      this.store.audit("scheduler", `volume-backup.${r.status}`, j.volume, r.error ?? undefined);
    }
  }

  failStale() {
    this.store.db.query("UPDATE volume_backup_runs SET status='failed', error='Circe stopped while this was running', finished_at=? WHERE status='running'").run(this.now());
  }
}
