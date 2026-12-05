import { readFile } from "node:fs/promises";
import { join, resolve, sep } from "node:path";
import type { Context, Hono } from "hono";
import type { Ctx } from "./context.ts";
import { cleanPatchPath } from "./patches.ts";

/** Schedules, volume backups, patches and preview deployments of a service. All need a session. */
export function registerExtras(app: Hono<any>, ctx: Ctx) {
  const who = (c: Context) => c.get("user") as string;
  const fail = (c: Context, e: unknown, status: 400 | 404 | 409 | 502 = 400) => c.json({ error: e instanceof Error ? e.message : String(e) }, status);
  const body = (c: Context) => c.req.json().catch(() => ({})) as Promise<Record<string, any>>;
  const svc = (c: Context) => {
    const s = ctx.store.getService(c.req.param("id") ?? "");
    const p = s ? ctx.store.getProject(s.projectId) : null;
    return s && p ? { s, p } : null;
  };
  const num = (v: unknown, d: number) => (v === undefined || v === null || v === "" ? d : Number(v));

  // ---- schedules ----
  app.get("/api/services/:id/schedules", (c) => {
    const f = svc(c);
    return f ? c.json(ctx.schedules.list(f.s.id)) : fail(c, "no such service", 404);
  });
  app.post("/api/services/:id/schedules", async (c) => {
    const f = svc(c);
    if (!f) return fail(c, "no such service", 404);
    const b = await body(c);
    try {
      const r = ctx.schedules.save({ id: b.id ? String(b.id) : undefined, serviceId: f.s.id, name: String(b.name ?? ""), cron: String(b.cron ?? ""), command: String(b.command ?? ""), enabled: b.enabled !== false });
      ctx.store.audit(who(c), "schedule.save", `${f.p.name}/${f.s.name}: ${r.name}`);
      return c.json(r);
    } catch (e) {
      return fail(c, e);
    }
  });
  app.delete("/api/schedules/:id", (c) => {
    const s = ctx.schedules.get(c.req.param("id"));
    if (!s) return fail(c, "no such schedule", 404);
    ctx.schedules.remove(s.id);
    ctx.store.audit(who(c), "schedule.remove", s.name);
    return c.json({ ok: true });
  });
  app.post("/api/schedules/:id/run", async (c) => {
    const s = ctx.schedules.get(c.req.param("id"));
    if (!s) return fail(c, "no such schedule", 404);
    try {
      ctx.store.audit(who(c), "schedule.run", s.name);
      return c.json(await ctx.schedules.run(s.id));
    } catch (e) {
      return fail(c, e, 409);
    }
  });
  app.get("/api/schedules/:id/runs", (c) => (ctx.schedules.get(c.req.param("id")) ? c.json(ctx.schedules.runs(c.req.param("id"))) : fail(c, "no such schedule", 404)));

  // ---- volume backups ----
  app.get("/api/services/:id/volume-backups", async (c) => {
    const f = svc(c);
    if (!f) return fail(c, "no such service", 404);
    const volumes = await ctx.volumeBackups.volumes(f.s.id).catch(() => [] as string[]);
    return c.json({ volumes, jobs: ctx.volumeBackups.jobs(f.s.id), runs: ctx.volumeBackups.runs(f.s.id) });
  });
  app.post("/api/services/:id/volume-backups", async (c) => {
    const f = svc(c);
    if (!f) return fail(c, "no such service", 404);
    const b = await body(c);
    try {
      const j = ctx.volumeBackups.save(
        { serviceId: f.s.id, volume: String(b.volume ?? ""), schedule: b.schedule ?? "daily", hour: num(b.hour, 3), weekday: num(b.weekday, 0), keep: num(b.keep, 7), remote: b.remote ? String(b.remote) : null, enabled: b.enabled !== false },
        b.id ? String(b.id) : undefined,
      );
      ctx.store.audit(who(c), "volume-backup.save", `${f.p.name}/${f.s.name}: ${j.volume}`);
      return c.json(j);
    } catch (e) {
      return fail(c, e);
    }
  });
  app.delete("/api/volume-backups/:id", (c) => {
    if (!ctx.volumeBackups.job(c.req.param("id"))) return fail(c, "no such backup job", 404);
    ctx.volumeBackups.remove(c.req.param("id"));
    ctx.store.audit(who(c), "volume-backup.remove", c.req.param("id"));
    return c.json({ ok: true });
  });
  app.post("/api/services/:id/volume-backups/run", async (c) => {
    const f = svc(c);
    if (!f) return fail(c, "no such service", 404);
    const b = await body(c);
    try {
      ctx.store.audit(who(c), "volume-backup.run", `${f.p.name}/${f.s.name}: ${b.volume}`);
      return c.json(await ctx.volumeBackups.backup(f.s.id, String(b.volume ?? "")));
    } catch (e) {
      return fail(c, e, 409);
    }
  });
  app.post("/api/volume-backup-runs/:id/restore", async (c) => {
    const r = ctx.volumeBackups.getRun(c.req.param("id"));
    if (!r) return fail(c, "no such backup", 404);
    try {
      ctx.store.audit(who(c), "volume-backup.restore", `${r.volume} from ${r.id}`);
      await ctx.volumeBackups.restore(r.id);
      return c.json({ ok: true });
    } catch (e) {
      return fail(c, e, 409);
    }
  });

  // ---- patches ----
  app.get("/api/services/:id/patches", (c) => {
    const f = svc(c);
    return f ? c.json(ctx.patches.list(f.s.id)) : fail(c, "no such service", 404);
  });
  app.post("/api/services/:id/patches", async (c) => {
    const f = svc(c);
    if (!f) return fail(c, "no such service", 404);
    const b = await body(c);
    try {
      const r = ctx.patches.save({ id: b.id ? String(b.id) : undefined, serviceId: f.s.id, path: String(b.path ?? ""), kind: b.kind === "delete" ? "delete" : "replace", content: String(b.content ?? ""), enabled: b.enabled !== false });
      ctx.store.audit(who(c), "patch.save", `${f.p.name}/${f.s.name}: ${r.path}`);
      return c.json(r);
    } catch (e) {
      return fail(c, e);
    }
  });
  app.delete("/api/patches/:id", (c) => {
    ctx.patches.remove(c.req.param("id"));
    ctx.store.audit(who(c), "patch.remove", c.req.param("id"));
    return c.json({ ok: true });
  });
  /** The file as it is in the last checkout, to start a patch from. */
  app.get("/api/services/:id/patches/file", async (c) => {
    const f = svc(c);
    if (!f) return fail(c, "no such service", 404);
    try {
      const rel = cleanPatchPath(c.req.query("path") ?? "");
      const root = resolve(join(f.p.workdir, f.s.name));
      const file = resolve(join(root, rel));
      if (!file.startsWith(root + sep)) throw new Error("use a path inside the repository");
      const text = await readFile(file, "utf8").catch(() => null);
      if (text === null) return c.json({ found: false, content: "" });
      if (text.length > 512 * 1024) throw new Error("that file is larger than 512 KB");
      return c.json({ found: true, content: text });
    } catch (e) {
      return fail(c, e);
    }
  });

  // ---- previews ----
  app.get("/api/services/:id/previews", (c) => {
    const f = svc(c);
    return f ? c.json({ config: f.s.spec?.preview ?? { enabled: false, domain: "", limit: 3 }, previews: ctx.previews.list(f.s) }) : fail(c, "no such service", 404);
  });
  app.post("/api/services/:id/preview", async (c) => {
    const f = svc(c);
    if (!f) return fail(c, "no such service", 404);
    const b = await body(c);
    try {
      ctx.previews.save(f.s, { enabled: !!b.enabled, domain: String(b.domain ?? ""), limit: num(b.limit, 3) });
      ctx.store.audit(who(c), "preview.config", `${f.p.name}/${f.s.name}`);
      return c.json({ ok: true });
    } catch (e) {
      return fail(c, e);
    }
  });
  app.post("/api/services/:id/previews/sync", async (c) => {
    const f = svc(c);
    if (!f) return fail(c, "no such service", 404);
    const lines: string[] = [];
    try {
      await ctx.previews.sync(ctx.store.getService(f.s.id)!, (l) => lines.push(l));
      return c.json({ lines, previews: ctx.previews.list(f.s) });
    } catch (e) {
      return fail(c, e, 502);
    }
  });
  app.delete("/api/services/:id/previews/:child", async (c) => {
    const f = svc(c);
    const child = f && ctx.store.getService(c.req.param("child"));
    if (!f || !child || child.spec?.previewOf?.serviceId !== f.s.id) return fail(c, "no such preview", 404);
    await ctx.previews.remove(child, f.p.name);
    return c.json({ ok: true });
  });
}
