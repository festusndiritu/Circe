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
} from "@reploy/core";
import type { DeploymentRow, ProjectRow, Store } from "./store.ts";

export type DeployEvent =
  | { type: "line"; seq: number; ts: number; line: string }
  | { type: "status"; status: string; error?: string; done: boolean };

const FINAL = new Set(["live", "failed", "rolled_back"]);

export function targetOf(p: ProjectRow): ComposeTarget {
  return { projectName: p.name, workdir: p.workdir, files: p.configFiles, envFile: p.envFile ?? undefined };
}

/** Run a shell command line in `cwd`. Used for the pre-deploy backup hook. */
export async function runShell(cmd: string, cwd: string, onLine: (l: string) => void) {
  const args =
    process.platform === "win32"
      ? ["powershell.exe", ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-Command", cmd]]
      : ["sh", ["-c", cmd]];
  const r = await run(args[0] as string, args[1] as string[], { cwd, onLine, timeoutMs: 30 * 60_000 });
  if (r.code !== 0) throw new Error(`command exited with code ${r.code}`);
}

export class DeployService {
  readonly locks = new ProjectLocks();
  private subs = new Map<string, Set<(e: DeployEvent) => void>>();
  private running = new Set<Promise<unknown>>();

  constructor(
    private readonly store: Store,
    private readonly engine: Engine,
    private readonly opts: {
      git?: GitProvider;
      deploy?: Partial<DeployOptions>;
      sleep?: (ms: number) => Promise<void>;
      now?: () => number;
      runShell?: typeof runShell;
    } = {},
  ) {}

  /** Adds stored environment variables to a compose target. Set by the context. */
  prepare: (p: ProjectRow) => Promise<ComposeTarget> = async (p) => targetOf(p);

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

    const dep = this.store.createDeployment({ projectId: project.id, kind: o.kind, services, rollbackOf: o.targetDeployId });
    const noCache = o.noCache ?? all.some((s) => services.includes(s.name) && s.cleanCache);
    const p = this.execute(project, dep, o.targetDeployId, { pull: o.pull !== false, noCache }).finally(() => this.running.delete(p));
    this.running.add(p);
    return dep;
  }

  /** Clone or update the repositories of services created from Git. Returns what the deployment should record. */
  private async fetchSources(project: ProjectRow, dep: DeploymentRow, pull: boolean, log: (l: string) => void) {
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
        const r = await git.sync(dir, { url: spec.repo, branch: spec.branch || "main", keyFile: key?.file, submodules: spec.submodules });
        log(r.before === r.after ? `${s.name}: already at ${r.after.slice(0, 8)}` : `${s.name}: ${r.before ? r.before.slice(0, 8) + " -> " : ""}${r.after.slice(0, 8)}  ${r.title}`);
        first ??= r;
      } finally {
        await key?.done();
      }
    }
    return first;
  }

  private async execute(project: ProjectRow, dep: DeploymentRow, targetDeployId?: string, how: { pull: boolean; noCache: boolean } = { pull: true, noCache: false }) {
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
      backup: project.backupCmd ? (t) => sh(project.backupCmd!, t.workdir, log) : undefined,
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
            const src = await this.fetchSources(project, dep, how.pull, log);
            if (src) this.store.updateDeployment(dep.id, { commitBefore: src.before || src.after, commitAfter: src.after, title: src.title });
          } catch (e) {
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
