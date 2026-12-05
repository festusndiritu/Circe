import { existsSync } from "node:fs";
import { join } from "node:path";
import {
  GitCli,
  ProjectLocks,
  newId,
  run,
  runDeploy,
  runRollback,
  type ComposeTarget,
  type DeployDeps,
  type DeployHooks,
  type DeployOptions,
  type Engine,
  type GitProvider,
} from "@circe/core";
import type { DeploymentRow, ProjectRow, Store } from "./store.ts";

export type DeployEvent =
  | { type: "line"; seq: number; ts: number; line: string }
  | { type: "status"; status: string; error?: string; done: boolean };

const FINAL = new Set(["live", "failed", "rolled_back", "cancelled"]);

export function targetOf(p: ProjectRow): ComposeTarget {
  return { projectName: p.name, workdir: p.workdir, files: p.configFiles, envFile: p.envFile ?? undefined };
}

/** Run a shell command line in `cwd`. Used for the pre-deploy backup hook. */
export async function runShell(cmd: string, cwd: string, onLine: (l: string) => void, signal?: AbortSignal) {
  const args =
    process.platform === "win32"
      ? ["powershell.exe", ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-Command", cmd]]
      : ["sh", ["-c", cmd]];
  const r = await run(args[0] as string, args[1] as string[], { cwd, onLine, timeoutMs: 30 * 60_000, signal });
  if (signal?.aborted) throw new Error("cancelled");
  if (r.code !== 0) throw new Error(`command exited with code ${r.code}`);
}

interface Job {
  dep: DeploymentRow;
  project: ProjectRow;
  opts: { pull: boolean; noCache: boolean };
  ctl: AbortController;
  /** True once containers are being replaced: too late to cancel. */
  committed: boolean;
  started: boolean;
}

export interface QueueEntry {
  deploymentId: string;
  projectId: string;
  projectName: string;
  services: string[];
  state: "building" | "queued";
  /** 0 for the running build, 1 for the next one waiting, and so on. */
  position: number;
}

export class DeployService {
  readonly locks = new ProjectLocks();
  private subs = new Map<string, Set<(e: DeployEvent) => void>>();
  private running = new Set<Promise<unknown>>();
  /** Builds wait here and run one at a time, so a build never competes with another for memory. */
  private waiting: Job[] = [];
  private active: Job[] = [];
  private jobs = new Map<string, Job>();

  constructor(
    private readonly store: Store,
    private readonly engine: Engine,
    private readonly opts: {
      git?: GitProvider;
      deploy?: Partial<DeployOptions>;
      sleep?: (ms: number) => Promise<void>;
      now?: () => number;
      runShell?: typeof runShell;
      /** How many builds may run at once. Default 1. */
      concurrency?: number;
    } = {},
  ) {}

  /** Adds stored environment variables to a compose target. Set by the context. */
  prepare: (p: ProjectRow) => Promise<ComposeTarget> = async (p) => targetOf(p);

  /** The connected GitHub account's token, if any. Set by the context. */
  githubToken: () => Promise<string | null> = async () => null;
  /** Applies the service's patches to a fresh checkout. Set by the context. */
  patches: (serviceId: string, dir: string) => Promise<string[]> = async () => [];

  /** Private key file for a stored SSH key, and how to delete it again. Set by the context. */
  keyFile: (id: string) => Promise<{ file: string; done: () => Promise<void> } | null> = async () => null;

  /** Resolves when no deployment is in flight. For tests and clean shutdown. */
  async idle() {
    while (this.running.size) await Promise.allSettled([...this.running]);
  }

  subscribe(id: string, fn: (e: DeployEvent) => void): () => void {
    const set = this.subs.get(id) ?? new Set();
    set.add(fn);
    this.subs.set(id, set);
    return () => set.delete(fn);
  }

  private emit(id: string, e: DeployEvent) {
    for (const fn of this.subs.get(id) ?? []) fn(e);
  }

  /** Creates the deployment record and starts it in the background. */
  start(
    project: ProjectRow,
    o: { kind: "deploy" | "rollback"; services?: string[]; targetDeployId?: string; /** Fetch new code first. Default: yes. */ pull?: boolean; noCache?: boolean },
  ): DeploymentRow {
    const all = this.store.listServices(project.id);
    const services = o.services?.length ? o.services : all.filter((s) => s.deployable).map((s) => s.name);
    const unknown = services.filter((n) => !all.some((s) => s.name === n));
    if (unknown.length) throw new Error(`unknown service: ${unknown.join(", ")}`);
    if (services.length === 0) throw new Error("no services are marked for deployment");
    if (o.kind === "rollback" && !o.targetDeployId) throw new Error("rollback needs a target deployment");
    if (this.locks.isHeld(project.name)) throw new Error("another deployment of this project is already running");

    if ([...this.jobs.values()].some((j) => j.project.id === project.id)) throw new Error("this project already has a deployment running or waiting in the queue");

    const dep = this.store.createDeployment({ projectId: project.id, kind: o.kind, services, rollbackOf: o.targetDeployId });
    const noCache = o.noCache ?? all.some((s) => services.includes(s.name) && s.cleanCache);
    const job: Job = { dep, project, opts: { pull: o.pull !== false, noCache }, ctl: new AbortController(), committed: o.kind === "rollback", started: false };
    this.jobs.set(dep.id, job);
    if (o.kind === "rollback") {
      // A rollback is quick and is what you reach for when something is wrong: it does not wait behind builds.
      this.launch(job, o.targetDeployId);
    } else {
      this.waiting.push(job);
      this.emit(dep.id, { type: "status", status: "queued", done: false });
      this.pump();
    }
    return dep;
  }

  private launch(job: Job, targetDeployId?: string) {
    job.started = true;
    const p = this.execute(job, targetDeployId).finally(() => {
      this.running.delete(p);
      this.jobs.delete(job.dep.id);
      this.active = this.active.filter((j) => j !== job);
      this.pump();
    });
    this.running.add(p);
  }

  private pump() {
    const lanes = this.opts.concurrency ?? 1;
    while (this.active.length < lanes && this.waiting.length) {
      const next = this.waiting.shift()!;
      this.active.push(next);
      this.launch(next);
    }
  }

  /** True while a deployment of this project is running or waiting. */
  busy(projectId: string, name?: string): boolean {
    return [...this.jobs.values()].some((j) => j.project.id === projectId) || (name ? this.locks.isHeld(name) : false);
  }

  /** What is building and what is waiting, in order. */
  queue(): QueueEntry[] {
    return [...this.active, ...this.waiting].map((j, position) => ({
      deploymentId: j.dep.id,
      projectId: j.project.id,
      projectName: j.project.name,
      services: j.dep.services,
      state: j.started ? "building" : "queued",
      position,
    }));
  }

  /**
   * Stop a deployment. One that is waiting is simply removed. One that is building is killed: its running version is
   * untouched. Once containers are being replaced it can no longer be stopped safely, and this says so.
   */
  cancel(id: string): { ok: boolean; reason?: string } {
    const job = this.jobs.get(id);
    if (!job) return { ok: false, reason: "this deployment is not running or waiting" };
    const idx = this.waiting.indexOf(job);
    if (idx >= 0) {
      this.waiting.splice(idx, 1);
      this.jobs.delete(id);
      const line = "removed from the queue before it started";
      const seq = this.store.appendLog(id, line);
      this.emit(id, { type: "line", seq, ts: (this.opts.now ?? Date.now)(), line });
      this.store.updateDeployment(id, { status: "cancelled", error: "cancelled", finished: true });
      this.emit(id, { type: "status", status: "cancelled", error: "cancelled", done: true });
      return { ok: true };
    }
    if (job.committed) return { ok: false, reason: "containers are being replaced; it cannot be stopped safely now. It will finish or roll back by itself." };
    job.ctl.abort();
    return { ok: true };
  }

  /** `running`: kill the build in progress. `queued`: drop what is waiting. `all`: both. Returns how many were stopped. */
  cancelFor(projectId: string, what: "running" | "queued" | "all" = "all"): { stopped: number; refused: string[] } {
    let stopped = 0;
    const refused: string[] = [];
    for (const j of [...this.jobs.values()].filter((x) => x.project.id === projectId)) {
      if ((j.started && what === "queued") || (!j.started && what === "running")) continue;
      const r = this.cancel(j.dep.id);
      if (r.ok) stopped++;
      else if (r.reason) refused.push(r.reason);
    }
    return { stopped, refused };
  }

  /** Clone or update the repositories of services created from Git. Returns what the deployment should record. */
  private async fetchSources(project: ProjectRow, dep: DeploymentRow, pull: boolean, log: (l: string) => void, signal?: AbortSignal) {
    const git = this.opts.git ?? new GitCli();
    if (!git.sync) throw new Error("this Git provider cannot clone repositories");
    let first: { before: string; after: string; title: string } | null = null;
    for (const s of this.store.listServices(project.id)) {
      const spec = s.spec;
      if (!dep.services.includes(s.name) || spec?.source !== "git" || !spec.repo) continue;
      const dir = join(project.workdir, s.name);
      if (!pull && existsSync(join(dir, ".git"))) continue;
      const key = spec.sshKeyId ? await this.keyFile(spec.sshKeyId) : null;
      try {
        log(`${s.name}: fetching ${spec.repo} (${spec.branch || "main"})`);
        const token = spec.github ? ((await this.githubToken()) ?? undefined) : undefined;
        if (spec.github && !token) throw new Error("GitHub is not connected any more. Connect it again under Git Providers.");
        const r = await git.sync(dir, { url: spec.repo, branch: spec.branch || "main", keyFile: key?.file, submodules: spec.submodules, signal, token });
        log(r.before === r.after ? `${s.name}: already at ${r.after.slice(0, 8)}` : `${s.name}: ${r.before ? r.before.slice(0, 8) + " -> " : ""}${r.after.slice(0, 8)}  ${r.title}`);
        for (const line of await this.patches(s.id, dir)) log(`${s.name}: ${line}`);
        first ??= r;
      } finally {
        await key?.done();
      }
    }
    return first;
  }

  private async execute(job: Job, targetDeployId?: string) {
    const { project, dep } = job;
    const how = job.opts;
    const log = (line: string) => {
      const ts = (this.opts.now ?? Date.now)();
      const seq = this.store.appendLog(dep.id, line);
      this.emit(dep.id, { type: "line", seq, ts, line });
    };
    const hooks: DeployHooks = {
      log,
      setStatus: (status, extra) => {
        const done = FINAL.has(status);
        this.store.updateDeployment(dep.id, {
          status,
          commitBefore: extra?.commitBefore,
          commitAfter: extra?.commitAfter,
          error: extra?.error,
          finished: done,
        });
        this.emit(dep.id, { type: "status", status, error: extra?.error, done });
      },
    };
    const sh = this.opts.runShell ?? runShell;
    const deps: DeployDeps = {
      engine: this.engine,
      locks: this.locks,
      git: project.gitPull ? (this.opts.git ?? new GitCli()) : undefined,
      backup: project.backupCmd ? (t, signal) => sh(project.backupCmd!, t.workdir, log, signal) : undefined,
      signal: job.ctl.signal,
      onCommit: () => void (job.committed = true),
      sleep: this.opts.sleep,
      now: this.opts.now,
    };
    try {
      const target = await this.prepare(project);
      const options = { retention: project.retention, ...this.opts.deploy };
      if (dep.kind === "deploy") {
        let pull = project.gitPull && how.pull;
        if (this.store.listServices(project.id).some((s) => dep.services.includes(s.name) && s.spec?.source === "git")) {
          hooks.setStatus("fetching");
          try {
            const src = await this.fetchSources(project, dep, how.pull, log, job.ctl.signal);
            if (src) this.store.updateDeployment(dep.id, { commitBefore: src.before || src.after, commitAfter: src.after, title: src.title });
          } catch (e) {
            if (job.ctl.signal.aborted) {
              log("cancelled; nothing was changed");
              hooks.setStatus("cancelled", { error: "cancelled" });
              return;
            }
            log((e as Error).message);
            hooks.setStatus("failed", { error: (e as Error).message });
            return;
          }
        }
        if (!project.adopted) pull = false;
        const r = await runDeploy({ deployId: dep.id, target, services: dep.services, pull, noCache: how.noCache }, deps, hooks, options);
        if (r.status === "live") {
          for (const s of this.store.listServices(project.id)) if (dep.services.includes(s.name)) this.store.updateService(s.id, { envDirty: false });
        }
      } else {
        await runRollback({ deployId: dep.id, target, services: dep.services, targetDeployId: targetDeployId! }, deps, hooks, options);
      }
    } catch (e) {
      log(`unexpected error: ${(e as Error).message}`);
      hooks.setStatus("failed", { error: (e as Error).message });
    }
  }
}

export { newId };
