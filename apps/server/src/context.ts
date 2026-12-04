import { join } from "node:path";
import { runDoctor, type Check, type ContainerInfo, type Engine, type Platform, type SecretBox } from "@reploy/core";
import { Auth } from "./auth.ts";
import { DeployService } from "./deploys.ts";
import { openDb } from "./db.ts";
import { Store } from "./store.ts";

export const VERSION = "0.1.0";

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
}): Ctx {
  const db = openDb(o.dbPath ?? join(o.cfg.dataDir, "reploy.db"));
  const store = new Store(db);
  store.failStaleDeployments();
  const deploys = o.deployService?.(store, o.engine) ?? new DeployService(store, o.engine);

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
