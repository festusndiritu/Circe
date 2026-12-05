import { LEGACY } from "./legacy.ts";
import { existsSync } from "node:fs";
import { mkdir } from "node:fs/promises";
import { dirname, join } from "node:path";
import { findServiceContainers } from "./adopt.ts";
import { run } from "./proc.ts";
import type { ComposeTarget, Engine } from "./types.ts";

export type DeployStatus =
  | "queued"
  | "fetching"
  | "building"
  | "starting"
  | "health_check"
  | "live"
  | "failed"
  | "rolled_back"
  | "cancelled";

export interface GitSource {
  url: string;
  branch: string;
  /** Private key file used for this clone, if any. */
  keyFile?: string;
  submodules?: boolean;
  signal?: AbortSignal;
  /** An HTTPS access token (GitHub). Sent as a header for this one command; it is never written into the repository's config. */
  token?: string;
}

export interface GitProvider {
  pull(dir: string, signal?: AbortSignal): Promise<{ before: string; after: string }>;
  /** Clone `src` into `dir`, or bring an existing clone to the tip of the branch. */
  sync?(dir: string, src: GitSource): Promise<{ before: string; after: string; title: string }>;
  /** The commit a branch points to on the remote, without cloning. Used to notice new pushes. */
  head?(src: GitSource): Promise<string>;
}

/** Environment that makes git authenticate to github.com over HTTPS with a token, and to nothing else. */
export function gitEnv(src: Pick<GitSource, "keyFile" | "token">): Record<string, string> {
  const env: Record<string, string> = { GIT_TERMINAL_PROMPT: "0" };
  if (src.keyFile) env.GIT_SSH_COMMAND = `ssh -i "${src.keyFile}" -o IdentitiesOnly=yes -o StrictHostKeyChecking=accept-new`;
  if (src.token) {
    env.GIT_CONFIG_COUNT = "1";
    env.GIT_CONFIG_KEY_0 = "http.https://github.com/.extraheader";
    env.GIT_CONFIG_VALUE_0 = `AUTHORIZATION: basic ${Buffer.from(`x-access-token:${src.token}`).toString("base64")}`;
  }
  return env;
}

export class GitCli implements GitProvider {
  async sync(dir: string, src: GitSource) {
    const env = gitEnv(src);
    const git = async (args: string[], what: string) => {
      const r = await run("git", args, { env, timeoutMs: 10 * 60_000, signal: src.signal });
      if (r.code !== 0) throw new Error(`${what} failed: ${(r.stderr || r.stdout).trim().split("\n").pop()}`);
      return r.stdout.trim();
    };
    const cloned = existsSync(join(dir, ".git"));
    let before = "";
    if (cloned) {
      before = await git(["-C", dir, "rev-parse", "HEAD"], "git rev-parse");
      await git(["-C", dir, "remote", "set-url", "origin", src.url], "git remote");
      await git(["-C", dir, "fetch", "--depth", "50", "origin", src.branch], "git fetch");
      await git(["-C", dir, "reset", "--hard", "FETCH_HEAD"], "git reset");
    } else {
      await mkdir(dirname(dir), { recursive: true });
      await git(["clone", "--branch", src.branch, "--single-branch", "--depth", "50", src.url, dir], "git clone");
    }
    if (src.submodules) await git(["-C", dir, "submodule", "update", "--init", "--recursive"], "git submodule");
    const after = await git(["-C", dir, "rev-parse", "HEAD"], "git rev-parse");
    const title = await git(["-C", dir, "log", "-1", "--format=%s"], "git log");
    return { before, after, title };
  }

  async head(src: GitSource) {
    const r = await run("git", ["ls-remote", src.url, `refs/heads/${src.branch}`], { env: gitEnv(src), timeoutMs: 60_000, signal: src.signal });
    if (r.code !== 0) throw new Error(`git ls-remote failed: ${(r.stderr || r.stdout).trim().split("\n").pop()}`);
    const sha = r.stdout.trim().split(/\s+/)[0];
    if (!sha) throw new Error(`branch ${src.branch} was not found on the remote`);
    return sha;
  }

  async pull(dir: string, signal?: AbortSignal) {
    const head = async () => (await run("git", ["-C", dir, "rev-parse", "HEAD"])).stdout.trim();
    const before = await head();
    const r = await run("git", ["-C", dir, "pull", "--ff-only"], { signal });
    if (r.code !== 0) throw new Error(`git pull failed: ${(r.stderr || r.stdout).trim()}`);
    return { before, after: await head() };
  }
}

export class ProjectLocks {
  private held = new Set<string>();
  tryAcquire(key: string) {
    if (this.held.has(key)) return false;
    this.held.add(key);
    return true;
  }
  release(key: string) {
    this.held.delete(key);
  }
  isHeld(key: string) {
    return this.held.has(key);
  }
}

export interface DeployHooks {
  setStatus(status: DeployStatus, extra?: { commitBefore?: string; commitAfter?: string; error?: string }): void | Promise<void>;
  log(line: string): void;
}

export interface DeployDeps {
  engine: Engine;
  locks: ProjectLocks;
  git?: GitProvider;
  /** Runs before anything is touched. Throwing aborts the deploy. */
  backup?: (t: ComposeTarget, signal?: AbortSignal) => Promise<void>;
  /** Aborting this before the point of no return ends the deploy as "cancelled" and leaves the running version alone. */
  signal?: AbortSignal;
  /** Called once containers are about to be replaced: from here on a cancel is refused. */
  onCommit?: () => void;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
}

export interface DeployOptions {
  healthTimeoutMs: number;
  healthPollMs: number;
  /** For services without a healthcheck: how long they must stay up. */
  stableMs: number;
  /** How many old image versions to keep per service. */
  retention: number;
}

export const DEFAULT_DEPLOY_OPTIONS: DeployOptions = {
  healthTimeoutMs: 180_000,
  healthPollMs: 2_000,
  stableMs: 10_000,
  retention: 3,
};

export interface DeployRequest {
  deployId: string;
  target: ComposeTarget;
  /** Services to build and replace. */
  services: string[];
  pull: boolean;
  /** Build without the layer cache. */
  noCache?: boolean;
}

export interface RollbackRequest {
  deployId: string;
  target: ComposeTarget;
  services: string[];
  /** The deployment whose images should become live again. */
  targetDeployId: string;
}

export interface DeployResult {
  status: "live" | "failed" | "rolled_back" | "cancelled";
  error?: string;
}

const tagPrefix = (project: string, service: string) => `circe/${project}-${service}`;

/** Every image kept for a service, including ones tagged before the app was renamed. */
async function keptImages(engine: Engine, project: string, service: string) {
  const old = `${LEGACY.slug}/${project}-${service}`;
  return [...(await engine.listImages(tagPrefix(project, service))), ...(await engine.listImages(old))];
}

async function idOfRef(engine: Engine, ref: string): Promise<string | undefined> {
  const entries = await engine.listImages(ref);
  return (entries.find((e) => e.ref === ref || e.ref.endsWith(`/${ref}`)) ?? entries[0])?.id;
}

interface Snapshot {
  service: string;
  imageRef: string;
  imageId: string;
  prevTag: string;
}

export interface GateOptions {
  timeoutMs: number;
  pollMs: number;
  stableMs: number;
  sleep: (ms: number) => Promise<void>;
  now: () => number;
}

/** Wait until every service is healthy (or stably running when it has no healthcheck). */
export async function healthGate(
  engine: Engine,
  project: string,
  services: string[],
  o: GateOptions,
  log: (l: string) => void,
): Promise<{ ok: boolean; reason?: string }> {
  const start = o.now();
  const stable = new Map<string, { startedAt: number; since: number }>();
  const restarts = new Map<string, number>();
  const bump = (s: string) => {
    const n = (restarts.get(s) ?? 0) + 1;
    restarts.set(s, n);
    return n;
  };

  for (;;) {
    const all = await engine.listContainers();
    const pending: string[] = [];
    for (const s of services) {
      const c = findServiceContainers(all, project, s)[0];
      if (!c) {
        pending.push(s);
        continue;
      }
      if (c.state === "exited" || c.state === "dead") return { ok: false, reason: `${s} exited` };
      if (c.state === "restarting") {
        if (bump(s) >= 3) return { ok: false, reason: `${s} is restarting in a loop` };
        pending.push(s);
        continue;
      }
      if (c.health === "unhealthy") return { ok: false, reason: `${s} is unhealthy` };
      if (c.health === "starting") {
        pending.push(s);
        continue;
      }
      if (c.health === "healthy") continue;

      // No healthcheck: it must stay up for stableMs without restarting.
      const st = stable.get(s);
      if (!st || st.startedAt !== c.startedAt) {
        if (st && bump(s) >= 3) return { ok: false, reason: `${s} keeps restarting` };
        stable.set(s, { startedAt: c.startedAt, since: o.now() });
        pending.push(s);
        continue;
      }
      if (o.now() - st.since < o.stableMs) pending.push(s);
    }
    if (pending.length === 0) return { ok: true };
    if (o.now() - start > o.timeoutMs) return { ok: false, reason: `timed out waiting for ${pending.join(", ")}` };
    log(`waiting for ${pending.join(", ")}`);
    await o.sleep(o.pollMs);
  }
}

async function applyRetention(
  engine: Engine,
  project: string,
  service: string,
  keep: number,
  inUse: Set<string>,
  log: (l: string) => void,
) {
  const entries = await keptImages(engine, project, service);
  const byId = new Map<string, { created: number; refs: string[] }>();
  for (const e of entries) {
    const g = byId.get(e.id) ?? { created: e.created, refs: [] };
    g.refs.push(e.ref);
    byId.set(e.id, g);
  }
  const ordered = [...byId.entries()].sort((a, b) => b[1].created - a[1].created);
  for (const [id, g] of ordered.slice(Math.max(keep, 1))) {
    if (inUse.has(id)) continue;
    for (const ref of g.refs) {
      try {
        await engine.removeImage(ref);
      } catch (e) {
        log(`could not remove ${ref}: ${(e as Error).message}`);
      }
    }
  }
}

type Mode = { kind: "deploy"; pull: boolean; noCache?: boolean } | { kind: "rollback"; targetDeployId: string };

async function execute(
  req: { deployId: string; target: ComposeTarget; services: string[] },
  mode: Mode,
  deps: DeployDeps,
  hooks: DeployHooks,
  options: Partial<DeployOptions> = {},
): Promise<DeployResult> {
  const opts = { ...DEFAULT_DEPLOY_OPTIONS, ...options };
  const { engine } = deps;
  const project = req.target.projectName;
  const sleep = deps.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const now = deps.now ?? Date.now;
  const log = (l: string) => hooks.log(l);
  const gate = (timeoutMs = opts.healthTimeoutMs) =>
    healthGate(engine, project, req.services, { timeoutMs, pollMs: opts.healthPollMs, stableMs: opts.stableMs, sleep, now }, log);

  if (!deps.locks.tryAcquire(project)) {
    log(`another deployment of ${project} is already running`);
    await hooks.setStatus("failed", { error: "another deployment is running" });
    return { status: "failed", error: "another deployment is running" };
  }

  const cancelled = async (): Promise<DeployResult> => {
    log("cancelled; the running version was not touched");
    await hooks.setStatus("cancelled", { error: "cancelled" });
    return { status: "cancelled", error: "cancelled" };
  };
  const aborted = () => !!deps.signal?.aborted;

  const fail = async (error: string, status: "failed" | "rolled_back" = "failed"): Promise<DeployResult> => {
    log(error);
    await hooks.setStatus(status, { error });
    return { status, error };
  };

  try {
    // 1. Fetch new code
    if (mode.kind === "deploy" && mode.pull && deps.git) {
      await hooks.setStatus("fetching");
      try {
        const r = await deps.git.pull(req.target.workdir, deps.signal);
        log(r.before === r.after ? `already at ${r.after.slice(0, 8)}` : `updated ${r.before.slice(0, 8)} -> ${r.after.slice(0, 8)}`);
        await hooks.setStatus("fetching", { commitBefore: r.before, commitAfter: r.after });
      } catch (e) {
        return aborted() ? await cancelled() : await fail((e as Error).message);
      }
    }
    if (aborted()) return await cancelled();

    // 2. Backup first. A failed backup means nothing has been touched.
    if (mode.kind === "deploy" && deps.backup) {
      log("running pre-deploy backup");
      try {
        await deps.backup(req.target, deps.signal);
      } catch (e) {
        return aborted() ? await cancelled() : await fail(`backup failed, not deploying: ${(e as Error).message}`);
      }
    }
    if (aborted()) return await cancelled();

    // 3. Remember what is live now and protect it from pruning.
    const containers = await engine.listContainers();
    const snaps: Snapshot[] = [];
    for (const s of req.services) {
      const c = findServiceContainers(containers, project, s)[0];
      if (!c) continue;
      const prevTag = `${tagPrefix(project, s)}:prev-${req.deployId}`;
      await engine.tagImage(c.imageId, prevTag);
      snaps.push({ service: s, imageRef: c.image, imageId: c.imageId, prevTag });
    }
    const refOf = (s: string) => snaps.find((x) => x.service === s)?.imageRef;

    // 4. Build, or point the tags at the old images
    if (mode.kind === "deploy") {
      await hooks.setStatus("building");
      log(`building ${req.services.join(", ")}`);
      try {
        await engine.compose.build(req.target, req.services, log, { noCache: mode.kind === "deploy" && mode.noCache, signal: deps.signal });
      } catch (e) {
        if (aborted()) return await cancelled();
        return await fail(`build failed, the running version was not touched: ${(e as Error).message}`);
      }
      if (aborted()) return await cancelled();
    } else {
      for (const s of req.services) {
        const ref = refOf(s);
        const entries = await keptImages(engine, project, s);
        const src = entries.find((e) => e.ref.endsWith(`:${mode.targetDeployId}`));
        if (!ref || !src) {
          return await fail(`the image for deployment ${mode.targetDeployId} (${s}) is no longer available`);
        }
        await engine.tagImage(src.ref, ref);
        log(`${s}: switched back to ${src.ref}`);
      }
    }

    // 5. Replace containers. From here the old containers are going away, so a cancel is no longer possible.
    deps.onCommit?.();
    await hooks.setStatus("starting");
    let problem: string | undefined;
    try {
      await engine.compose.up(req.target, { services: req.services, noBuild: true, noDeps: true, onLine: log });
    } catch (e) {
      problem = (e as Error).message;
    }

    // 6. Health gate
    if (!problem) {
      await hooks.setStatus("health_check");
      const g = await gate();
      if (!g.ok) problem = g.reason;
    }

    // 7a. Healthy: keep the new images tagged for later rollbacks
    if (!problem) {
      const after = await engine.listContainers();
      const inUse = new Set<string>();
      for (const s of req.services) {
        const c = findServiceContainers(after, project, s)[0];
        const ref = c?.image ?? refOf(s);
        if (c) inUse.add(c.imageId);
        if (ref) await engine.tagImage(ref, `${tagPrefix(project, s)}:${req.deployId}`).catch((e) => log(String(e)));
      }
      for (const s of req.services) await applyRetention(engine, project, s, opts.retention, inUse, log);
      await hooks.setStatus("live");
      log("live");
      return { status: "live" };
    }

    // 7b. Not healthy: put the old images back
    log(`new version failed: ${problem}`);
    if (snaps.length === 0) return await fail(`${problem} (nothing to roll back to)`);
    log("rolling back");
    try {
      for (const sn of snaps) await engine.tagImage(sn.prevTag, sn.imageRef);
      await engine.compose.up(req.target, { services: snaps.map((s) => s.service), noBuild: true, noDeps: true, onLine: log });
      const g = await gate(Math.min(opts.healthTimeoutMs, 90_000));
      if (!g.ok) return await fail(`${problem}; rollback also failed: ${g.reason}`);
    } catch (e) {
      return await fail(`${problem}; rollback also failed: ${(e as Error).message}`);
    }
    return await fail(`rolled back: ${problem}`, "rolled_back");
  } finally {
    deps.locks.release(project);
  }
}

export function runDeploy(req: DeployRequest, deps: DeployDeps, hooks: DeployHooks, options?: Partial<DeployOptions>) {
  return execute(req, { kind: "deploy", pull: req.pull, noCache: req.noCache }, deps, hooks, options);
}

export function runRollback(req: RollbackRequest, deps: DeployDeps, hooks: DeployHooks, options?: Partial<DeployOptions>) {
  return execute(req, { kind: "rollback", targetDeployId: req.targetDeployId }, deps, hooks, options);
}

export { idOfRef };
