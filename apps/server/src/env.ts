import { existsSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { ComposeTarget, SecretBox } from "@reploy/core";
import { targetOf } from "./deploys.ts";
import type { ProjectRow, ServiceRow, Store } from "./store.ts";

export type Scope = "runtime" | "build";
export const ENV_KEY = /^[A-Za-z_][A-Za-z0-9_]*$/;
const COMPOSE_FILES = ["compose.yaml", "compose.yml", "docker-compose.yaml", "docker-compose.yml"];

/** Parse pasted .env text. Supports comments, `export`, quotes and `\n` inside double quotes. */
export function parseDotenv(text: string): { key: string; value: string }[] {
  const out = new Map<string, string>();
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim().replace(/^export\s+/, "");
    if (!line || line.startsWith("#")) continue;
    const eq = line.indexOf("=");
    const key = line.slice(0, eq).trim();
    if (eq < 1 || !ENV_KEY.test(key)) throw new Error(`not a KEY=value line: ${key.slice(0, 40) || "(empty key)"}`);
    let v = line.slice(eq + 1).trim();
    const q = v[0];
    if ((q === '"' || q === "'") && v.length > 1 && v.endsWith(q)) {
      v = v.slice(1, -1);
      if (q === '"') v = v.replace(/\\n/g, "\n").replace(/\\"/g, '"');
    } else v = v.replace(/\s+#.*$/, "");
    out.set(key, v);
  }
  return [...out].map(([key, value]) => ({ key, value }));
}

export class EnvStore {
  constructor(
    private readonly store: Store,
    private readonly box: SecretBox,
    private readonly dataDir: string,
  ) {}

  list(serviceId: string): { key: string; scope: Scope; updatedAt: number }[] {
    return this.store.db.query("SELECT key, scope, updated_at AS updatedAt FROM env_vars WHERE service_id=? ORDER BY scope, key").all(serviceId) as any[];
  }

  async set(serviceId: string, scope: Scope, vars: { key: string; value: string }[]) {
    const sealed = await Promise.all(vars.map(async (v) => ({ key: v.key, value: await this.box.seal(v.value) })));
    this.store.db.transaction(() => {
      for (const v of sealed)
        this.store.db
          .query("INSERT INTO env_vars(service_id,key,value,scope,updated_at) VALUES(?,?,?,?,?) ON CONFLICT(service_id,key,scope) DO UPDATE SET value=excluded.value, updated_at=excluded.updated_at")
          .run(serviceId, v.key, v.value, scope, Date.now());
      this.store.updateService(serviceId, { envDirty: true });
    })();
  }

  remove(serviceId: string, scope: Scope, key: string) {
    this.store.db.query("DELETE FROM env_vars WHERE service_id=? AND scope=? AND key=?").run(serviceId, scope, key);
    this.store.updateService(serviceId, { envDirty: true });
  }

  async reveal(serviceId: string, scope: Scope, key: string): Promise<string | null> {
    const r = this.store.db.query("SELECT value FROM env_vars WHERE service_id=? AND scope=? AND key=?").get(serviceId, scope, key) as { value: string } | null;
    return r ? this.box.open(r.value) : null;
  }

  // ---- variables shared by every service of an environment ----------------

  listShared(environmentId: string): { key: string; updatedAt: number }[] {
    return this.store.db.query("SELECT key, updated_at AS updatedAt FROM shared_vars WHERE environment_id=? ORDER BY key").all(environmentId) as any[];
  }

  /** Make the stored set equal to `vars`: new keys are added, changed keys updated, missing keys removed. */
  async replace(owner: { service: string; scope: Scope } | { environment: string }, vars: { key: string; value: string }[]) {
    const sealed = await Promise.all(vars.map(async (v) => ({ key: v.key, value: await this.box.seal(v.value) })));
    const db = this.store.db;
    db.transaction(() => {
      if ("service" in owner) {
        db.query("DELETE FROM env_vars WHERE service_id=? AND scope=?").run(owner.service, owner.scope);
        for (const v of sealed) db.query("INSERT INTO env_vars(service_id,key,value,scope,updated_at) VALUES(?,?,?,?,?)").run(owner.service, v.key, v.value, owner.scope, Date.now());
        this.store.updateService(owner.service, { envDirty: true });
      } else {
        db.query("DELETE FROM shared_vars WHERE environment_id=?").run(owner.environment);
        for (const v of sealed) db.query("INSERT INTO shared_vars(environment_id,key,value,updated_at) VALUES(?,?,?,?)").run(owner.environment, v.key, v.value, Date.now());
        for (const s of this.store.listServices(this.store.getEnvironment(owner.environment)?.projectId ?? "")) if (s.environmentId === owner.environment) this.store.updateService(s.id, { envDirty: true });
      }
    })();
  }

  /** The stored variables as .env text. Callers must have checked the password first. */
  async text(owner: { service: string; scope: Scope } | { environment: string }): Promise<string> {
    const db = this.store.db;
    const rows = (
      "service" in owner
        ? db.query("SELECT key, value FROM env_vars WHERE service_id=? AND scope=? ORDER BY key").all(owner.service, owner.scope)
        : db.query("SELECT key, value FROM shared_vars WHERE environment_id=? ORDER BY key").all(owner.environment)
    ) as { key: string; value: string }[];
    const lines: string[] = [];
    for (const r of rows) {
      const v = await this.box.open(r.value);
      lines.push(`${r.key}=${/[\s#"'\\]/.test(v) || v === "" ? JSON.stringify(v) : v}`);
    }
    return lines.join("\n");
  }

  // ---- services created in Reploy -----------------------------------------

  /** Generated compose definition of a created service. Secrets are passed as references, never written out. */
  private async render(p: ProjectRow, s: ServiceRow, secret: (value: string, key: string) => string, volumes: Record<string, object>) {
    const spec = s.spec!;
    const def: Record<string, unknown> = { restart: "unless-stopped" };
    if (spec.kind === "app") {
      if (spec.source === "git") def.build = { context: join(p.workdir, s.name, spec.buildPath || ".") };
      else def.image = spec.image;
      return def;
    }
    const pw = spec.dbPassword ? await this.box.open(spec.dbPassword) : "";
    const user = spec.dbUser ?? "app";
    const db = spec.dbName ?? "app";
    const vol = `${s.name}-data`;
    const keep = (path: string) => ((volumes[vol] = {}), [`${vol}:${path}`]);
    def.image = spec.image;
    if (spec.externalPort) def.ports = [`${spec.externalPort}:${DB_PORT[spec.engine!]}`];
    switch (spec.engine) {
      case "postgres": {
        const major = Number(/(\d+)/.exec(spec.image?.split(":")[1] ?? "")?.[1] ?? 17);
        def.environment = { POSTGRES_USER: user, POSTGRES_DB: db, POSTGRES_PASSWORD: secret(pw, "DB_PASSWORD") };
        def.volumes = keep(major >= 18 ? "/var/lib/postgresql" : "/var/lib/postgresql/data");
        def.healthcheck = { test: ["CMD-SHELL", `pg_isready -U ${user} -d ${db}`], interval: "5s", timeout: "5s", retries: 12 };
        break;
      }
      case "mysql":
      case "mariadb": {
        const P = spec.engine === "mysql" ? "MYSQL" : "MARIADB";
        def.environment = { [`${P}_USER`]: user, [`${P}_DATABASE`]: db, [`${P}_PASSWORD`]: secret(pw, "DB_PASSWORD"), [`${P}_ROOT_PASSWORD`]: secret(pw, "DB_ROOT_PASSWORD") };
        def.volumes = keep("/var/lib/mysql");
        break;
      }
      case "mongo":
        def.environment = { MONGO_INITDB_ROOT_USERNAME: user, MONGO_INITDB_ROOT_PASSWORD: secret(pw, "DB_PASSWORD") };
        def.volumes = keep("/data/db");
        break;
      case "redis":
        def.command = ["redis-server", "--requirepass", secret(pw, "DB_PASSWORD"), "--appendonly", "yes"];
        def.volumes = keep("/data");
        break;
    }
    return def;
  }

  /**
   * The compose target for a project: the project's own files, plus one generated override that holds
   * services created in Reploy and stored variables. The override only holds `${REPLOY_...}` references;
   * the values travel in the compose process environment.
   */
  async target(p: ProjectRow): Promise<ComposeTarget> {
    const base = targetOf(p);
    const services: Record<string, Record<string, any>> = {};
    const volumes: Record<string, object> = {};
    const env: Record<string, string> = {};
    let n = 0;
    const secret = (value: string, key: string) => {
      const ref = `REPLOY_${++n}_${key}`;
      env[ref] = value;
      return `\${${ref}}`;
    };
    let touched = false;
    for (const s of this.store.listServices(p.id)) {
      const svc: Record<string, any> = s.spec ? await this.render(p, s, secret, volumes) : {};
      const rows = this.store.db.query("SELECT key, value, scope FROM env_vars WHERE service_id=? ORDER BY scope, key").all(s.id) as { key: string; value: string; scope: Scope }[];
      const shared = this.store.db.query("SELECT key, value FROM shared_vars WHERE environment_id=? ORDER BY key").all(s.environmentId) as { key: string; value: string }[];
      for (const r of shared) if (!rows.some((x) => x.scope === "runtime" && x.key === r.key)) rows.push({ ...r, scope: "runtime" }); // the service's own value wins
      for (const r of rows) {
        const ref = secret(await this.box.open(r.value), r.key);
        if (r.scope === "build") ((svc.build ??= {}) as { args?: Record<string, string> }).args = { ...((svc.build as any).args ?? {}), [r.key]: ref };
        else (svc.environment ??= {})[r.key] = ref;
      }
      if (Object.keys(svc).length) (services[s.name] = svc), (touched = true);
    }
    if (!touched) return base;

    // Passing -f replaces compose's default file lookup, so name the base file explicitly.
    let files = base.files ?? [];
    if (files.length === 0 && p.adopted) {
      const found = COMPOSE_FILES.map((f) => join(p.workdir, f)).find((f) => existsSync(f));
      if (!found) throw new Error(`no compose file found in ${p.workdir}`);
      files = [found];
    }
    const dir = join(this.dataDir, "overrides");
    await mkdir(dir, { recursive: true });
    const file = join(dir, `${p.id}.json`); // JSON is valid YAML
    await writeFile(file, JSON.stringify({ services, ...(Object.keys(volumes).length ? { volumes } : {}) }, null, 2));
    return { ...base, files: [...files, file], env: { ...(base.env ?? {}), ...env } };
  }
}

export const DB_PORT = { postgres: 5432, mysql: 3306, mariadb: 3306, mongo: 27017, redis: 6379 } as const;
