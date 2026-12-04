import { existsSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { ComposeTarget, SecretBox } from "@reploy/core";
import { targetOf } from "./deploys.ts";
import type { ProjectRow, Store } from "./store.ts";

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

  /**
   * The compose target for a project, with stored variables applied. The override file on disk
   * only holds `${REPLOY_...}` references; the values travel in the compose process environment.
   */
  async target(p: ProjectRow): Promise<ComposeTarget> {
    const base = targetOf(p);
    const services: Record<string, { environment?: Record<string, string>; build?: { args: Record<string, string> } }> = {};
    const env: Record<string, string> = {};
    let n = 0;
    for (const s of this.store.listServices(p.id)) {
      const rows = this.store.db.query("SELECT key, value, scope FROM env_vars WHERE service_id=? ORDER BY scope, key").all(s.id) as { key: string; value: string; scope: Scope }[];
      for (const r of rows) {
        const ref = `REPLOY_${++n}_${r.key}`;
        env[ref] = await this.box.open(r.value);
        const svc = (services[s.name] ??= {});
        if (r.scope === "build") (svc.build ??= { args: {} }).args[r.key] = `\${${ref}}`;
        else (svc.environment ??= {})[r.key] = `\${${ref}}`;
      }
    }
    if (n === 0) return base;

    // Passing -f replaces compose's default file lookup, so name the base file explicitly.
    let files = base.files ?? [];
    if (files.length === 0) {
      const found = COMPOSE_FILES.map((f) => join(p.workdir, f)).find((f) => existsSync(f));
      if (!found) throw new Error(`no compose file found in ${p.workdir}`);
      files = [found];
    }
    const dir = join(this.dataDir, "overrides");
    await mkdir(dir, { recursive: true });
    const file = join(dir, `${p.id}.json`); // JSON is valid YAML
    await writeFile(file, JSON.stringify({ services }, null, 2));
    return { ...base, files: [...files, file], env };
  }
}
