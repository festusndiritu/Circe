import { Hono, type Context } from "hono";
import { deleteCookie, getCookie, setCookie } from "hono/cookie";
import { streamSSE } from "hono/streaming";
import {
  discoverComposeProjects,
  findServiceContainers,
  orderByDependencies,
  type ContainerInfo,
} from "@reploy/core";
import { MIN_PASSWORD } from "./auth.ts";
import { VERSION, type Ctx } from "./context.ts";
import { registerFeatures } from "./features.ts";
import { projectStatus, serviceKind, serviceStatus } from "./status.ts";
import type { ProjectRow, ServiceRow } from "./store.ts";
import { serveUi } from "./ui.ts";

const COOKIE = "reploy_session";

type Env = { Variables: { user: string } };

const bad = (c: Context, status: 400 | 401 | 403 | 404 | 409 | 429 | 500 | 502, error: string) => c.json({ error }, status);

function containerView(c: ContainerInfo) {
  return { name: c.name, state: c.state, health: c.health, image: c.image, startedAt: c.startedAt, ports: c.ports };
}

async function serviceViews(ctx: Ctx, p: ProjectRow, services: ServiceRow[]) {
  const all = await ctx.containers();
  return services.map((s) => {
    const cs = findServiceContainers(all, p.name, s.name);
    return { ...s, kind: serviceKind(cs[0]?.image ?? ""), status: serviceStatus(cs), containers: cs.map(containerView) };
  });
}

/** Start, stop or restart services in dependency order (reverse for stop). */
async function act(ctx: Ctx, p: ProjectRow, services: ServiceRow[], action: "start" | "stop" | "restart") {
  const target = await ctx.env.target(p);
  const ordered = orderByDependencies(services);
  if (action === "stop") ordered.reverse();
  for (const s of ordered) {
    const all = await ctx.containers(true);
    const names = findServiceContainers(all, p.name, s.name).map((c) => c.name);
    if (names.length === 0) {
      if (action !== "stop") await ctx.engine.compose.up(target, { services: [s.name], noRecreate: true });
      continue;
    }
    if (action === "start") await ctx.engine.startContainers(names);
    else if (action === "stop") await ctx.engine.stopContainers(names);
    else await ctx.engine.restartContainers(names);
  }
  await ctx.containers(true);
}

export function createApp(ctx: Ctx) {
  const app = new Hono<Env>();

  // Security headers on everything
  app.use("*", async (c, next) => {
    await next();
    c.header("X-Content-Type-Options", "nosniff");
    c.header("X-Frame-Options", "DENY");
    c.header("Referrer-Policy", "same-origin");
    if (c.req.path.startsWith("/api/")) c.header("Cache-Control", "no-store");
    else
      c.header(
        "Content-Security-Policy",
        "default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; frame-ancestors 'none'",
      );
  });

  // CSRF: browsers always send Origin on cross-site writes. It must match the Host we were addressed as, or the
  // browser must say Sec-Fetch-Site: same-origin (pages cannot forge it). Behind a proxy or Cloudflare tunnel the
  // Host header is rewritten, so Host alone would refuse the real UI.
  app.use("/api/*", async (c, next) => {
    const m = c.req.method;
    if (m !== "GET" && m !== "HEAD" && m !== "OPTIONS") {
      const origin = c.req.header("origin");
      if (origin) {
        let host = "";
        try {
          host = new URL(origin).host;
        } catch {}
        if (c.req.header("sec-fetch-site") !== "same-origin" && host !== c.req.header("host")) return bad(c, 403, "cross-origin request refused");
      }
    }
    await next();
  });

  app.get("/api/ping", (c) => c.json({ ok: true, version: VERSION }));

  // ---- auth -------------------------------------------------------------
  app.get("/api/auth/state", (c) => {
    const u = ctx.auth.validate(getCookie(c, COOKIE));
    return c.json({ setupRequired: !ctx.auth.hasUsers(), authenticated: !!u, username: u?.username ?? null, version: VERSION });
  });

  const setSession = (c: Context, token: string) =>
    setCookie(c, COOKIE, token, { httpOnly: true, sameSite: "Strict", path: "/", maxAge: 12 * 3600, secure: c.req.url.startsWith("https:") });

  app.post("/api/auth/setup", async (c) => {
    const b = await c.req.json().catch(() => ({}));
    try {
      await ctx.auth.setup(String(b.username ?? ""), String(b.password ?? ""));
    } catch (e) {
      return bad(c, 400, (e as Error).message);
    }
    const r = await ctx.auth.login(String(b.username), String(b.password));
    if (r.ok) setSession(c, r.token);
    return c.json({ ok: true });
  });

  app.post("/api/auth/login", async (c) => {
    const b = await c.req.json().catch(() => ({}));
    const r = await ctx.auth.login(String(b.username ?? ""), String(b.password ?? ""));
    if (!r.ok) {
      if (r.reason === "locked") return bad(c, 429, `Too many attempts. Try again in ${Math.ceil((r.retryAfterSec ?? 60) / 60)} minute(s).`);
      return bad(c, 401, "Wrong username or password");
    }
    setSession(c, r.token);
    return c.json({ ok: true, username: r.username });
  });

  app.post("/api/auth/logout", (c) => {
    ctx.auth.logout(getCookie(c, COOKIE));
    deleteCookie(c, COOKIE, { path: "/" });
    return c.json({ ok: true });
  });

  // Everything below needs a session
  app.use("/api/*", async (c, next) => {
    const u = ctx.auth.validate(getCookie(c, COOKIE));
    if (!u) return bad(c, 401, "not signed in");
    c.set("user", u.username);
    await next();
  });

  // ---- host -------------------------------------------------------------
  app.get("/api/host", async (c) => {
    const checks = await ctx.hostChecks(c.req.query("refresh") === "1");
    const v = await ctx.engine.version().catch(() => null);
    return c.json({ os: ctx.platform.os, engine: ctx.engine.kind, version: v, checks });
  });

  // ---- projects ---------------------------------------------------------
  app.get("/api/discover", async (c) => {
    let found;
    try {
      found = discoverComposeProjects(await ctx.containers(true));
    } catch (e) {
      return bad(c, 502, `could not list containers: ${(e as Error).message}`);
    }
    const adopted = new Set(ctx.store.listProjects().map((p) => p.name));
    return c.json(found.map((p) => ({ ...p, adopted: adopted.has(p.name) })));
  });

  app.post("/api/projects/adopt", async (c) => {
    const b = await c.req.json().catch(() => ({}));
    const name = String(b.name ?? "");
    if (ctx.store.getProjectByName(name)) return bad(c, 409, "that project is already managed");
    let found;
    try {
      found = discoverComposeProjects(await ctx.containers(true)).find((p) => p.name === name);
    } catch (e) {
      return bad(c, 502, (e as Error).message);
    }
    if (!found) return bad(c, 404, "no compose project with that name is known to the engine");

    // Which services are built from source? Best effort: needs a compose provider that prints JSON.
    let built = new Set<string>();
    try {
      const cfg = await ctx.engine.compose.config({ projectName: found.name, workdir: found.workdir, files: found.configFiles, envFile: found.envFile });
      built = new Set(Object.entries(cfg.services).filter(([, s]) => s.build).map(([n]) => n));
    } catch {
      /* the user can tick services by hand */
    }

    // Adoption only records what exists. No container is touched.
    const p = ctx.store.createProject({
      name: found.name,
      workdir: found.workdir,
      configFiles: found.configFiles,
      envFile: found.envFile,
      adopted: true,
      backupCmd: typeof b.backupCmd === "string" && b.backupCmd.trim() ? b.backupCmd.trim() : undefined,
      services: found.services.map((s) => ({ name: s.name, dependsOn: s.dependsOn, deployable: built.has(s.name) })),
    });
    ctx.store.audit(c.get("user"), "project.adopt", p.name);
    return c.json({ id: p.id });
  });

  app.get("/api/projects", async (c) => {
    const out = [];
    for (const p of ctx.store.listProjects()) {
      const services = await serviceViews(ctx, p, ctx.store.listServices(p.id)).catch(() => []);
      out.push({
        ...p,
        status: projectStatus(services.map((s) => s.status)),
        services: services.map((s) => ({ id: s.id, name: s.name, status: s.status, kind: s.kind })),
        lastDeployment: ctx.store.listDeployments(p.id, 1)[0] ?? null,
      });
    }
    return c.json(out);
  });

  const project = (c: Context<Env>): ProjectRow | null => ctx.store.getProject(c.req.param("id") ?? "");

  app.get("/api/projects/:id", async (c) => {
    const p = project(c);
    if (!p) return bad(c, 404, "no such project");
    const services = await serviceViews(ctx, p, ctx.store.listServices(p.id)).catch(() => []);
    return c.json({
      ...p,
      status: projectStatus(services.map((s) => s.status)),
      services,
      deployments: ctx.store.listDeployments(p.id),
      deploying: ctx.deploys.locks.isHeld(p.name),
    });
  });

  app.patch("/api/projects/:id", async (c) => {
    const p = project(c);
    if (!p) return bad(c, 404, "no such project");
    const b = await c.req.json().catch(() => ({}));
    ctx.store.updateProject(p.id, {
      gitPull: typeof b.gitPull === "boolean" ? b.gitPull : undefined,
      backupCmd: typeof b.backupCmd === "string" ? b.backupCmd : undefined,
    });
    ctx.store.audit(c.get("user"), "project.update", p.name, JSON.stringify(b));
    return c.json({ ok: true });
  });

  app.delete("/api/projects/:id", (c) => {
    const p = project(c);
    if (!p) return bad(c, 404, "no such project");
    ctx.store.deleteProject(p.id); // forgets it; containers keep running
    ctx.store.audit(c.get("user"), "project.forget", p.name);
    return c.json({ ok: true });
  });

  app.post("/api/projects/:id/:action{start|stop|restart}", async (c) => {
    const p = project(c);
    if (!p) return bad(c, 404, "no such project");
    const action = c.req.param("action") as "start" | "stop" | "restart";
    const services = ctx.store.listServices(p.id);
    try {
      await act(ctx, p, services, action);
    } catch (e) {
      return bad(c, 502, (e as Error).message);
    }
    if (action !== "restart") {
      const desired = action === "start" ? "running" : "stopped";
      ctx.store.updateProject(p.id, { desired });
      for (const s of services) ctx.store.updateService(s.id, { desired });
    }
    ctx.store.audit(c.get("user"), `project.${action}`, p.name);
    return c.json({ ok: true });
  });

  // ---- services ---------------------------------------------------------
  const service = (c: Context<Env>) => {
    const s = ctx.store.getService(c.req.param("id") ?? "");
    const p = s ? ctx.store.getProject(s.projectId) : null;
    return s && p ? { s, p } : null;
  };

  app.post("/api/services/:id/:action{start|stop|restart}", async (c) => {
    const f = service(c);
    if (!f) return bad(c, 404, "no such service");
    const action = c.req.param("action") as "start" | "stop" | "restart";
    try {
      await act(ctx, f.p, [f.s], action);
    } catch (e) {
      return bad(c, 502, (e as Error).message);
    }
    if (action !== "restart") ctx.store.updateService(f.s.id, { desired: action === "start" ? "running" : "stopped" });
    ctx.store.audit(c.get("user"), `service.${action}`, `${f.p.name}/${f.s.name}`);
    return c.json({ ok: true });
  });

  app.patch("/api/services/:id", async (c) => {
    const f = service(c);
    if (!f) return bad(c, 404, "no such service");
    const b = await c.req.json().catch(() => ({}));
    if (typeof b.deployable === "boolean") ctx.store.updateService(f.s.id, { deployable: b.deployable });
    ctx.store.audit(c.get("user"), "service.update", `${f.p.name}/${f.s.name}`, JSON.stringify(b));
    return c.json({ ok: true });
  });

  app.get("/api/services/:id/logs", (c) => {
    const f = service(c);
    if (!f) return bad(c, 404, "no such service");
    const follow = c.req.query("follow") !== "0";
    const tail = Math.min(Number(c.req.query("tail") ?? 200) || 200, 5000);
    return streamSSE(c, async (stream) => {
      const all = await ctx.containers(true);
      const cs = findServiceContainers(all, f.p.name, f.s.name);
      if (cs.length === 0) {
        await stream.writeSSE({ event: "end", data: "no container for this service" });
        return;
      }
      const ac = new AbortController();
      stream.onAbort(() => ac.abort());
      try {
        for await (const line of ctx.engine.logs(cs[0]!.name, { follow, tail, signal: ac.signal })) {
          await stream.writeSSE({ data: line });
        }
      } catch (e) {
        if (!ac.signal.aborted) await stream.writeSSE({ event: "error", data: (e as Error).message });
      }
      await stream.writeSSE({ event: "end", data: "" });
    });
  });

  // ---- deployments ------------------------------------------------------
  app.post("/api/projects/:id/deploy", async (c) => {
    const p = project(c);
    if (!p) return bad(c, 404, "no such project");
    const b = await c.req.json().catch(() => ({}));
    try {
      const d = ctx.deploys.start(p, { kind: "deploy", services: Array.isArray(b.services) ? b.services.map(String) : undefined });
      ctx.store.audit(c.get("user"), "deploy.start", p.name, d.id);
      return c.json({ id: d.id });
    } catch (e) {
      return bad(c, 409, (e as Error).message);
    }
  });

  app.post("/api/projects/:id/rollback", async (c) => {
    const p = project(c);
    if (!p) return bad(c, 404, "no such project");
    const b = await c.req.json().catch(() => ({}));
    const target = ctx.store.getDeployment(String(b.targetDeployId ?? ""));
    if (!target || target.projectId !== p.id) return bad(c, 404, "no such deployment");
    try {
      const d = ctx.deploys.start(p, { kind: "rollback", services: target.services, targetDeployId: target.id });
      ctx.store.audit(c.get("user"), "deploy.rollback", p.name, `${d.id} -> ${target.id}`);
      return c.json({ id: d.id });
    } catch (e) {
      return bad(c, 409, (e as Error).message);
    }
  });

  app.get("/api/deployments/:id", (c) => {
    const d = ctx.store.getDeployment(c.req.param("id"));
    if (!d) return bad(c, 404, "no such deployment");
    return c.json({ ...d, log: ctx.store.getLog(d.id) });
  });

  app.get("/api/deployments/:id/stream", (c) => {
    const d = ctx.store.getDeployment(c.req.param("id"));
    if (!d) return bad(c, 404, "no such deployment");
    return streamSSE(c, async (stream) => {
      let last = 0;
      let finished = false;
      const queue: string[] = [];
      let wake: (() => void) | null = null;
      const unsub = ctx.deploys.subscribe(d.id, (e) => {
        if (e.type === "line") {
          if (e.seq > last) {
            last = e.seq;
            queue.push(JSON.stringify({ type: "line", ts: e.ts, line: e.line }));
          }
        } else {
          queue.push(JSON.stringify(e));
          if (e.done) finished = true;
        }
        wake?.();
      });
      stream.onAbort(() => {
        finished = true;
        unsub();
        wake?.();
      });
      for (const l of ctx.store.getLog(d.id)) {
        last = l.seq;
        await stream.writeSSE({ data: JSON.stringify({ type: "line", ts: l.ts, line: l.line }) });
      }
      const cur = ctx.store.getDeployment(d.id)!;
      await stream.writeSSE({ data: JSON.stringify({ type: "status", status: cur.status, error: cur.error ?? undefined, done: !!cur.finishedAt }) });
      if (cur.finishedAt) finished = true;
      while (!finished || queue.length) {
        while (queue.length) await stream.writeSSE({ data: queue.shift()! });
        if (finished) break;
        await new Promise<void>((r) => (wake = r));
      }
      unsub();
    });
  });

  // ---- live status feed -------------------------------------------------
  app.get("/api/events", (c) =>
    streamSSE(c, async (stream) => {
      let alive = true;
      stream.onAbort(() => {
        alive = false;
      });
      let lastJson = "";
      while (alive) {
        try {
          const projects = [];
          for (const p of ctx.store.listProjects()) {
            const services = await serviceViews(ctx, p, ctx.store.listServices(p.id));
            projects.push({
              id: p.id,
              status: projectStatus(services.map((s) => s.status)),
              deploying: ctx.deploys.locks.isHeld(p.name),
              services: services.map((s) => ({ id: s.id, status: s.status })),
            });
          }
          const json = JSON.stringify(projects);
          if (json !== lastJson) {
            lastJson = json;
            await stream.writeSSE({ event: "status", data: json });
          } else {
            await stream.writeSSE({ event: "ping", data: "" });
          }
        } catch (e) {
          await stream.writeSSE({ event: "error", data: (e as Error).message });
        }
        await stream.sleep(3000);
      }
    }),
  );

  registerFeatures(app, ctx);

  app.get("/api/audit", (c) => c.json(ctx.store.listAudit(200)));

  app.all("/api/*", (c) => bad(c, 404, "not found"));

  // ---- web UI -----------------------------------------------------------
  app.get("*", (c) => serveUi(new URL(c.req.url).pathname));

  return app;
}

export { MIN_PASSWORD };
