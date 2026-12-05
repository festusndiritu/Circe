import { findServiceContainers, newId, type Engine } from "@circe/core";
import { nextCron, parseCron } from "./cron.ts";
import type { Store } from "./store.ts";

export interface ScheduleRow {
  id: string;
  serviceId: string;
  name: string;
  cron: string;
  command: string;
  enabled: boolean;
  nextRun: number | null;
  last: { status: "running" | "ok" | "failed"; startedAt: number; finishedAt: number | null } | null;
}
export interface ScheduleRun {
  id: string;
  scheduleId: string;
  status: "running" | "ok" | "failed";
  output: string;
  startedAt: number;
  finishedAt: number | null;
}

const MAX_OUTPUT = 32 * 1024;
const toRun = (r: any): ScheduleRun => ({ id: r.id, scheduleId: r.schedule_id, status: r.status, output: r.output ?? "", startedAt: r.started_at, finishedAt: r.finished_at });

/** Commands run on a timetable inside a service's container, like cron for the app. */
export class Schedules {
  private busy = new Set<string>();
  constructor(
    private readonly store: Store,
    private readonly engine: Engine,
    private readonly now: () => number = () => Date.now(),
  ) {}

  list(serviceId: string): ScheduleRow[] {
    const rows = this.store.db.query("SELECT * FROM schedules WHERE service_id=? ORDER BY created_at, id").all(serviceId) as any[];
    return rows.map((r) => {
      const last = this.store.db.query("SELECT status, started_at, finished_at FROM schedule_runs WHERE schedule_id=? ORDER BY started_at DESC, rowid DESC LIMIT 1").get(r.id) as any;
      return { id: r.id, serviceId: r.service_id, name: r.name, cron: r.cron, command: r.command, enabled: !!r.enabled, nextRun: r.next_run, last: last ? { status: last.status, startedAt: last.started_at, finishedAt: last.finished_at } : null };
    });
  }
  get(id: string) {
    const r = this.store.db.query("SELECT service_id FROM schedules WHERE id=?").get(id) as { service_id: string } | null;
    return r ? this.list(r.service_id).find((x) => x.id === id) ?? null : null;
  }
  runs(scheduleId: string, limit = 20): ScheduleRun[] {
    return (this.store.db.query("SELECT * FROM schedule_runs WHERE schedule_id=? ORDER BY started_at DESC, rowid DESC LIMIT ?").all(scheduleId, limit) as any[]).map(toRun);
  }

  save(o: { id?: string; serviceId: string; name: string; cron: string; command: string; enabled: boolean }): ScheduleRow {
    const name = o.name.trim();
    const command = o.command.trim();
    if (!name || name.length > 80) throw new Error("give the schedule a name (up to 80 characters)");
    if (!command || command.length > 4000) throw new Error("enter the command to run");
    if (!parseCron(o.cron)) throw new Error("the timing must be five fields like */15 * * * * (minute hour day month weekday)");
    const next = o.enabled ? nextCron(o.cron, this.now()) : null;
    const id = o.id ?? newId("c");
    if (o.id) {
      const r = this.store.db.query("UPDATE schedules SET name=?, cron=?, command=?, enabled=?, next_run=? WHERE id=? AND service_id=?").run(name, o.cron.trim(), command, o.enabled ? 1 : 0, next, id, o.serviceId);
      if (!r.changes) throw new Error("no such schedule");
    } else {
      this.store.db.query("INSERT INTO schedules(id,service_id,name,cron,command,enabled,next_run,created_at) VALUES(?,?,?,?,?,?,?,?)").run(id, o.serviceId, name, o.cron.trim(), command, o.enabled ? 1 : 0, next, this.now());
    }
    return this.get(id)!;
  }
  remove(id: string) {
    this.store.db.query("DELETE FROM schedules WHERE id=?").run(id);
  }

  /** Run now, whatever the timetable says. Always records a run. */
  async run(id: string): Promise<ScheduleRun> {
    const s = this.get(id);
    if (!s) throw new Error("no such schedule");
    if (this.busy.has(id)) throw new Error("this schedule is already running");
    this.busy.add(id);
    const runId = newId("r");
    this.store.db.query("INSERT INTO schedule_runs(id,schedule_id,status,started_at) VALUES(?,?,'running',?)").run(runId, id, this.now());
    let status: "ok" | "failed" = "ok";
    let output = "";
    try {
      const svc = this.store.getService(s.serviceId);
      const project = svc && this.store.getProject(svc.projectId);
      if (!svc || !project) throw new Error("no such service");
      const c = findServiceContainers(await this.engine.listContainers(), project.name, svc.name).find((x) => x.state === "running");
      if (!c) throw new Error(`${svc.name} is not running`);
      output = await this.engine.exec(c.name, ["sh", "-c", s.command]);
    } catch (e) {
      status = "failed";
      output = (e as Error).message;
    } finally {
      this.busy.delete(id);
    }
    if (output.length > MAX_OUTPUT) output = `${output.slice(0, MAX_OUTPUT)}\n[output cut at 32 KB]`;
    this.store.db.query("UPDATE schedule_runs SET status=?, output=?, finished_at=? WHERE id=?").run(status, output, this.now(), runId);
    this.store.db.query("DELETE FROM schedule_runs WHERE schedule_id=? AND id NOT IN (SELECT id FROM schedule_runs WHERE schedule_id=? ORDER BY started_at DESC, rowid DESC LIMIT 50)").run(id, id);
    return this.runs(id, 1)[0]!;
  }

  /** Run every schedule that is due. Called every minute. */
  async tick() {
    const t = this.now();
    const due = this.store.db.query("SELECT id, cron FROM schedules WHERE enabled=1 AND next_run IS NOT NULL AND next_run <= ?").all(t) as { id: string; cron: string }[];
    for (const d of due) {
      this.store.db.query("UPDATE schedules SET next_run=? WHERE id=?").run(nextCron(d.cron, t), d.id);
      if (this.busy.has(d.id)) continue; // still running from last time: skip, do not pile up
      const r = await this.run(d.id).catch(() => null);
      if (r) this.store.audit("scheduler", `schedule.${r.status}`, d.id);
    }
  }

  failStale() {
    this.store.db.query("UPDATE schedule_runs SET status='failed', output='Circe stopped while this was running', finished_at=? WHERE status='running'").run(this.now());
  }
}
