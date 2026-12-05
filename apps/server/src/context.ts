import { mkdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { LEGACY, preferExisting, runDoctor, type Check, type ContainerInfo, type Engine, type Platform, type SecretBox } from "@circe/core";
import { Auth } from "./auth.ts";
import { AutoDeploy } from "./autodeploy.ts";
import { GitHub } from "./github.ts";
import { Patches } from "./patches.ts";
import { Previews } from "./previews.ts";
import { Schedules } from "./schedules.ts";
import { VolumeBackups } from "./volumebackups.ts";
import { Backups } from "./backups.ts";
import { Cloudflare, type Fetch } from "./cloudflare.ts";
import { DeployService } from "./deploys.ts";
import { EnvStore } from "./env.ts";
import { openDb } from "./db.ts";
import { Metrics } from "./status.ts";
import { Store } from "./store.ts";

export const VERSION = "0.2.0";

export interface Config {
  dataDir: string;
  host: string;
  port: number;
  dev: boolean;
}

export interface Ctx {
  cfg: Config;
  store: Store;
  engine: Engine;
  platform: Platform;
  box: SecretBox;
  auth: Auth;
  deploys: DeployService;
  env: EnvStore;
  backups: Backups;
  cloudflare: Cloudflare;
  github: GitHub;
  autodeploy: AutoDeploy;
  schedules: Schedules;
  volumeBackups: VolumeBackups;
  patches: Patches;
  previews: Previews;
  metrics: Metrics;
  containers(force?: boolean): Promise<ContainerInfo[]>;
  hostChecks(force?: boolean): Promise<Check[]>;
}

export function buildCtx(o: {
  cfg: Config;
  engine: Engine;
  platform: Platform;
  box: SecretBox;
  dbPath?: string;
  deployService?: (store: Store, engine: Engine) => DeployService;
  fetch?: Fetch;
  rclone?: (args: string[]) => Promise<void>;
  git?: import("@circe/core").GitProvider;
}): Ctx {
  const db = openDb(o.dbPath ?? preferExisting(o.cfg.dataDir, "circe.db", `${LEGACY.slug}.db`));
  const store = new Store(db);
  store.failStaleDeployments();
  const deploys = o.deployService?.(store, o.engine) ?? new DeployService(store, o.engine);

  const env = new EnvStore(store, o.box, o.cfg.dataDir);
  deploys.prepare = (p) => env.target(p);
  const backups = new Backups(store, o.engine, o.cfg.dataDir, o.rclone);
  backups.failStale();
  const cloudflare = new Cloudflare(store, o.box, o.fetch);
  const github = new GitHub(store, o.box, o.fetch);
  deploys.githubToken = () => github.token();
  const schedules = new Schedules(store, o.engine);
  schedules.failStale();
  const volumeBackups = new VolumeBackups(store, o.engine, o.cfg.dataDir, o.rclone);
  volumeBackups.failStale();
  const patches = new Patches(store);
  deploys.patches = (id, dir) => patches.apply(id, dir);
  const previews = new Previews(store, o.engine, deploys, github, cloudflare);
  const metrics = new Metrics(o.engine, o.cfg.dataDir);
  deploys.keyFile = async (id) => {
    const row = store.db.query("SELECT private_key AS k FROM ssh_keys WHERE id=?").get(id) as { k: string } | null;
    if (!row) throw new Error("the SSH key chosen for this service no longer exists");
    const dir = join(o.cfg.dataDir, "tmp");
    await mkdir(dir, { recursive: true });
    const file = join(dir, `key-${id}-${Date.now()}`);
    await writeFile(file, (await o.box.open(row.k)).replace(/\r?\n/g, "\n").replace(/\n?$/, "\n"), { mode: 0o600 });
    return { file, done: () => rm(file, { force: true }) };
  };

  const autodeploy = new AutoDeploy(store, deploys, { git: o.git, githubToken: () => github.token(), keyFile: (id) => deploys.keyFile(id) });

  let cache: { at: number; value: ContainerInfo[] } | null = null;
  let inflight: Promise<ContainerInfo[]> | null = null;
  let hostCache: { at: number; value: Check[] } | null = null;

  return {
    cfg: o.cfg,
    store,
    engine: o.engine,
    platform: o.platform,
    box: o.box,
    auth: new Auth(store),
    deploys,
    env,
    backups,
    cloudflare,
    github,
    autodeploy,
    schedules,
    volumeBackups,
    patches,
    previews,
    metrics,
    async containers(force = false) {
      if (!force && cache && Date.now() - cache.at < 2_000) return cache.value;
      inflight ??= o.engine
        .listContainers()
        .then((v) => {
          cache = { at: Date.now(), value: v };
          return v;
        })
        .finally(() => {
          inflight = null;
        });
      return inflight;
    },
    async hostChecks(force = false) {
      if (!force && hostCache && Date.now() - hostCache.at < 30_000) return hostCache.value;
      const value = await runDoctor(o.engine, o.platform);
      hostCache = { at: Date.now(), value };
      return value;
    },
  };
}
