import type { Context, Hono } from "hono";
import { getCookie } from "hono/cookie";
import { findServiceContainers, newId } from "@reploy/core";
import { MIN_PASSWORD } from "./auth.ts";
import type { Ctx } from "./context.ts";
import { ENV_KEY, parseDotenv, type Scope } from "./env.ts";
import { serviceKind } from "./status.ts";

export interface DomainRow {
  id: string;
  serviceId: string;
  serviceName: string;
  projectId: string;
  projectName: string;
  host: string;
  path: string;
  port: number;
  target: string;
  status: "pending" | "synced" | "error";
  error: string | null;
  dnsRecordId: string | null;
  zoneId: string | null;
}

const HOST = /^(?=.{1,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/;
const DOMAIN_SQL = `SELECT d.id, d.service_id AS serviceId, s.name AS serviceName, p.id AS projectId, p.name AS projectName,
  d.host, d.path, d.port, d.target, d.status, d.error, d.dns_record_id AS dnsRecordId, d.zone_id AS zoneId
  FROM domains d JOIN services s ON s.id = d.service_id JOIN projects p ON p.id = s.project_id`;

/** Environment, domains, backups, monitoring and account routes. All require a session. */
export function registerFeatures(app: Hono<any>, ctx: Ctx) {
  const db = ctx.store.db;
  const who = (c: Context) => c.get("user") as string;
  const fail = (c: Context, e: unknown, status: 400 | 404 | 409 | 502 = 400) => c.json({ error: e instanceof Error ? e.message : String(e) }, status);
  const body = (c: Context) => c.req.json().catch(() => ({})) as Promise<Record<string, any>>;
  const service = (id: string) => {
    const s = ctx.store.getService(id);
    const p = s ? ctx.store.getProject(s.projectId) : null;
    return s && p ? { s, p } : null;
  };
  const scopeOf = (v: unknown): Scope => (v === "build" ? "build" : "runtime");
  const passwordOk = async (c: Context, password: unknown) => (await ctx.auth.verify(who(c), String(password ?? "")));

  // ---- account ----------------------------------------------------------
  app.get("/api/account", (c) => {
    const u = db.query("SELECT username, created_at AS createdAt FROM users WHERE username=?").get(who(c));
    return c.json(u);
  });
  app.post("/api/account/password", async (c) => {
    const b = await body(c);
    if (!(await passwordOk(c, b.current))) return fail(c, "current password is wrong");
    try {
      await ctx.auth.changePassword(who(c), String(b.next ?? ""), getCookie(c, "reploy_session"));
    } catch (e) {
      return fail(c, e);
    }
    return c.json({ ok: true, min: MIN_PASSWORD });
  });

  // ---- deployments and monitoring ----------------------------------------
  app.get("/api/deployments", (c) => c.json(ctx.store.listAllDeployments(200)));

  app.get("/api/monitoring", async (c) => {
    try {
      const [stats, all] = await Promise.all([ctx.engine.stats(), ctx.containers()]);
      const out = [];
      for (const p of ctx.store.listProjects())
        for (const s of ctx.store.listServices(p.id))
          for (const k of findServiceContainers(all, p.name, s.name)) {
            const st = stats.find((x) => x.name === k.name);
            out.push({ projectId: p.id, projectName: p.name, serviceId: s.id, serviceName: s.name, state: k.state, startedAt: k.startedAt, stats: st ?? null });
          }
      return c.json(out);
    } catch (e) {
      return fail(c, e, 502);
    }
  });

  // ---- environment ------------------------------------------------------
  app.get("/api/services/:id/env", (c) => {
    const f = service(c.req.param("id"));
    return f ? c.json({ vars: ctx.env.list(f.s.id), dirty: f.s.envDirty }) : fail(c, "no such service", 404);
  });

  app.post("/api/services/:id/env", async (c) => {
    const f = service(c.req.param("id"));
    if (!f) return fail(c, "no such service", 404);
    const b = await body(c);
    try {
      const vars = typeof b.text === "string" ? parseDotenv(b.text) : [{ key: String(b.key ?? "").trim(), value: String(b.value ?? "") }];
      if (!vars.length) throw new Error("nothing to add");
      if (vars.some((v) => !ENV_KEY.test(v.key))) throw new Error("names may only contain letters, digits and _, and cannot start with a digit");
      await ctx.env.set(f.s.id, scopeOf(b.scope), vars);
      ctx.store.audit(who(c), "env.set", `${f.p.name}/${f.s.name}`, vars.map((v) => v.key).join(", "));
      return c.json({ count: vars.length });
    } catch (e) {
      return fail(c, e);
    }
  });

  app.delete("/api/services/:id/env", async (c) => {
    const f = service(c.req.param("id"));
    if (!f) return fail(c, "no such service", 404);
    const b = await body(c);
    ctx.env.remove(f.s.id, scopeOf(b.scope), String(b.key));
    ctx.store.audit(who(c), "env.remove", `${f.p.name}/${f.s.name}`, String(b.key));
    return c.json({ ok: true });
  });

  app.post("/api/services/:id/env/reveal", async (c) => {
    const f = service(c.req.param("id"));
    if (!f) return fail(c, "no such service", 404);
    const b = await body(c);
    if (!(await passwordOk(c, b.password))) return fail(c, "wrong password");
    const value = await ctx.env.reveal(f.s.id, scopeOf(b.scope), String(b.key));
    if (value === null) return fail(c, "no such variable", 404);
    ctx.store.audit(who(c), "env.reveal", `${f.p.name}/${f.s.name}`, String(b.key));
    return c.json({ value });
  });

  /** Recreate one container so changed runtime variables take effect. Build variables need a deploy. */
  app.post("/api/services/:id/apply", async (c) => {
    const f = service(c.req.param("id"));
    if (!f) return fail(c, "no such service", 404);
    if (!ctx.deploys.locks.tryAcquire(f.p.name)) return fail(c, "a deployment of this project is running", 409);
    try {
      await ctx.engine.compose.up(await ctx.env.target(f.p), { services: [f.s.name], noBuild: true, noDeps: true });
      ctx.store.updateService(f.s.id, { envDirty: false });
      ctx.store.audit(who(c), "env.apply", `${f.p.name}/${f.s.name}`);
      await ctx.containers(true);
      return c.json({ ok: true });
    } catch (e) {
      return fail(c, e, 502);
    } finally {
      ctx.deploys.locks.release(f.p.name);
    }
  });

  // ---- domains and Cloudflare -------------------------------------------
  app.get("/api/cloudflare", async (c) => {
    const settings = ctx.cloudflare.settings();
    if (!ctx.cloudflare.configured) return c.json({ ...settings, configured: false, ingress: [] });
    try {
      return c.json({ ...settings, configured: true, ingress: await ctx.cloudflare.ingress() });
    } catch (e) {
      return c.json({ ...settings, configured: true, ingress: [], error: (e as Error).message });
    }
  });
  app.post("/api/cloudflare", async (c) => {
    const b = await body(c);
    try {
      await ctx.cloudflare.save({ accountId: String(b.accountId ?? "").trim(), tunnelId: String(b.tunnelId ?? "").trim(), token: b.token ? String(b.token) : undefined });
    } catch (e) {
      return fail(c, e);
    }
    ctx.store.audit(who(c), "cloudflare.settings");
    return c.json({ ok: true });
  });

  const domains = (where = "", ...args: string[]) => db.query(`${DOMAIN_SQL} ${where} ORDER BY d.host, d.path`).all(...args) as DomainRow[];

  async function sync(d: DomainRow, owned: boolean) {
    try {
      const r = await ctx.cloudflare.publish(d, owned);
      db.query("UPDATE domains SET status='synced', error=NULL, zone_id=?, dns_record_id=COALESCE(?, dns_record_id) WHERE id=?").run(r.zoneId, r.createdRecordId, d.id);
    } catch (e) {
      db.query("UPDATE domains SET status='error', error=? WHERE id=?").run((e as Error).message, d.id);
    }
    return domains("WHERE d.id=?", d.id)[0]!;
  }

  app.get("/api/domains", (c) => {
    const s = c.req.query("service");
    return c.json(s ? domains("WHERE d.service_id=?", s) : domains());
  });

  app.post("/api/services/:id/domains", async (c) => {
    const f = service(c.req.param("id"));
    if (!f) return fail(c, "no such service", 404);
    const b = await body(c);
    const host = String(b.host ?? "").trim().toLowerCase();
    const path = String(b.path || "/").trim();
    const port = Number(b.port);
    const target = String(b.target ?? "").trim() || `http://${f.s.name}:${port}`;
    if (!HOST.test(host)) return fail(c, "enter a hostname such as shop.example.com");
    if (!/^\/[A-Za-z0-9._~/-]*$/.test(path)) return fail(c, "path must start with / and contain no spaces");
    if (!(Number.isInteger(port) && port > 0 && port < 65536)) return fail(c, "port must be between 1 and 65535");
    if (!/^https?:\/\/[A-Za-z0-9_.-]+(:\d+)?$/.test(target)) return fail(c, "target must look like http://caddy:80");
    if (domains("WHERE d.host=? AND d.path=?", host, path).length) return fail(c, "that hostname and path are already in use", 409);
    const id = newId("n");
    db.query("INSERT INTO domains(id,service_id,host,path,port,target,created_at) VALUES(?,?,?,?,?,?,?)").run(id, f.s.id, host, path, port, target, Date.now());
    ctx.store.audit(who(c), "domain.add", `${host}${path}`, target);
    const d = domains("WHERE d.id=?", id)[0]!;
    return c.json(ctx.cloudflare.configured ? await sync(d, false) : d);
  });

  app.post("/api/domains/:id/sync", async (c) => {
    const d = domains("WHERE d.id=?", c.req.param("id"))[0];
    return d ? c.json(await sync(d, !!d.zoneId)) : fail(c, "no such domain", 404);
  });

  app.post("/api/domains/:id/check", async (c) => {
    const d = domains("WHERE d.id=?", c.req.param("id"))[0];
    return d ? c.json(await ctx.cloudflare.check(d.host, d.path)) : fail(c, "no such domain", 404);
  });

  app.delete("/api/domains/:id", async (c) => {
    const d = domains("WHERE d.id=?", c.req.param("id"))[0];
    if (!d) return fail(c, "no such domain", 404);
    if (d.zoneId) {
      // Published at least once. The DNS record is shared by every path on the host: only remove it with the last one.
      const others = domains("WHERE d.host=? AND d.id<>?", d.host, d.id);
      try {
        await ctx.cloudflare.unpublish(d, d.dnsRecordId && d.zoneId && !others.length ? { zoneId: d.zoneId, id: d.dnsRecordId } : null);
      } catch (e) {
        return fail(c, e, 502);
      }
      if (d.dnsRecordId && others[0]) db.query("UPDATE domains SET dns_record_id=? WHERE id=?").run(d.dnsRecordId, others[0].id);
    }
    db.query("DELETE FROM domains WHERE id=?").run(d.id);
    ctx.store.audit(who(c), "domain.remove", `${d.host}${d.path}`);
    return c.json({ ok: true });
  });

  // ---- databases and backups --------------------------------------------
  app.get("/api/databases", async (c) => {
    const all = await ctx.containers().catch(() => []);
    const out = [];
    for (const p of ctx.store.listProjects())
      for (const s of ctx.store.listServices(p.id)) {
        const k = findServiceContainers(all, p.name, s.name)[0];
        if (!k || serviceKind(k.image) !== "database") continue;
        const last = ctx.backups.runs(s.id, 1)[0] ?? null;
        out.push({ serviceId: s.id, serviceName: s.name, projectId: p.id, projectName: p.name, image: k.image, state: k.state, jobs: ctx.backups.jobs(s.id).length, last });
      }
    return c.json(out);
  });

  const runView = (r: ReturnType<typeof ctx.backups.runs>[number]) => {
    const f = service(r.serviceId);
    return { ...r, serviceName: f?.s.name ?? "", projectName: f?.p.name ?? "", projectId: f?.p.id ?? "" };
  };
  app.get("/api/backups", (c) => {
    const s = c.req.query("service");
    const jobs = ctx.backups.jobs(s).map((j) => {
      const f = service(j.serviceId);
      return { ...j, serviceName: f?.s.name ?? "", projectName: f?.p.name ?? "", projectId: f?.p.id ?? "" };
    });
    return c.json({ jobs, runs: ctx.backups.runs(s).map(runView) });
  });

  const saveJob = async (c: Context, serviceId: string, id?: string) => {
    const b = await body(c);
    try {
      const j = ctx.backups.save(
        {
          serviceId,
          database: String(b.database ?? "").trim(),
          schedule: b.schedule,
          hour: Number(b.hour ?? 0),
          weekday: Number(b.weekday ?? 0),
          keep: Number(b.keep ?? 7),
          remote: String(b.remote ?? "").trim() || null,
          enabled: b.enabled !== false,
        },
        id,
      );
      ctx.store.audit(who(c), "backup.job.save", j.database);
      return c.json(j);
    } catch (e) {
      return fail(c, e);
    }
  };
  app.post("/api/services/:id/backups", (c) => (service(c.req.param("id")) ? saveJob(c, c.req.param("id")) : fail(c, "no such service", 404)));
  app.put("/api/backups/jobs/:id", (c) => {
    const j = ctx.backups.job(c.req.param("id"));
    return j ? saveJob(c, j.serviceId, j.id) : fail(c, "no such backup", 404);
  });
  app.delete("/api/backups/jobs/:id", (c) => {
    ctx.backups.remove(c.req.param("id"));
    ctx.store.audit(who(c), "backup.job.remove", c.req.param("id"));
    return c.json({ ok: true });
  });
  app.post("/api/backups/jobs/:id/run", async (c) => {
    const j = ctx.backups.job(c.req.param("id"));
    if (!j) return fail(c, "no such backup", 404);
    try {
      const r = await ctx.backups.backup(j.serviceId, j.database, j);
      ctx.store.audit(who(c), "backup.run", j.database, r.status);
      return c.json(r);
    } catch (e) {
      return fail(c, e, 409);
    }
  });
  app.post("/api/backups/runs/:id/restore", async (c) => {
    const b = await body(c);
    const mode = b.mode === "replace" ? "replace" : "new";
    if (mode === "replace" && !(await passwordOk(c, b.password))) return fail(c, "wrong password");
    try {
      const r = await ctx.backups.restore(c.req.param("id"), mode, String(b.database ?? ""));
      ctx.store.audit(who(c), `backup.restore.${mode}`, r.database, c.req.param("id"));
      return c.json(r);
    } catch (e) {
      return fail(c, e, 502);
    }
  });
}
