import { randomBytes } from "node:crypto";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { Hono, type Context } from "hono";
import { deleteCookie, getCookie, setCookie } from "hono/cookie";
import { streamSSE } from "hono/streaming";
import {
  discoverComposeProjects,
  findServiceContainers,
  orderByDependencies,
  LABEL,
  type ContainerInfo,
} from "@circe/core";
import { MIN_PASSWORD } from "./auth.ts";
import { VERSION, type Ctx } from "./context.ts";
import { registerFeatures } from "./features.ts";
import { registerExtras } from "./extras-routes.ts";
import { registerGithub } from "./github-routes.ts";
import { REPO_NAME } from "./github.ts";
import { registerLocal } from "./local.ts";
import { registerSetup } from "./setup.ts";
import { dbEngine, projectStatus, serviceKind, serviceStatus } from "./status.ts";
import type { ProjectRow, ServiceRow, ServiceSpec } from "./store.ts";
import { serveUi } from "./ui.ts";

const COOKIE = "circe_session";

type Env = { Variables: { user: string } };

const bad = (c: Context, status: 400 | 401 | 403 | 404 | 409 | 429 | 500 | 502, error: string) => c.json({ error }, status);

function containerView(c: ContainerInfo) {
  return { name: c.name, state: c.state, health: c.health, image: c.image, startedAt: c.startedAt, ports: c.ports };
}

/** A service as the UI sees it: no sealed password, no webhook token. */
async function serviceViews(ctx: Ctx, p: ProjectRow, services: ServiceRow[]) {
  const all = await ctx.containers();
  return services.map(({ spec, webhookToken: _t, ...s }) => {
    const cs = findServiceContainers(all, p.name, s.name);
    const image = cs[0]?.image ?? spec?.image ?? "";
    const { dbPassword: _p, ...pub } = spec ?? ({} as NonNullable<typeof spec>);
    return {
      ...s,
      created: !!spec,
      spec: spec ? pub : null,
      kind: spec ? spec.kind : serviceKind(image),
      engine: spec?.engine ?? dbEngine(image),
      status: serviceStatus(cs),
      containers: cs.map(containerView),
    };
  });
}

/** `src/**`, `*.json`, `Dockerfile` or a plain folder name. */
export function watchMatches(pattern: string, file: string): boolean {
  const g = pattern.replace(/^\.?\//, "").replace(/\/$/, "");
  const re = g.replace(/[.+^${}()|[\]\\]/g, "\\$&").replace(/\*\*/g, "\0").replace(/\*/g, "[^/]*").replace(/\0/g, ".*");
  return new RegExp(`^${re}(/.*)?$`).test(file);
}

const NAME = /^[a-z0-9][a-z0-9_-]{0,39}$/;
const GIT_URL = /^(https?:\/\/|ssh:\/\/|git@|file:\/\/|\/|[A-Za-z]:[\\/])\S+$/;
const IMAGE = /^[a-z0-9][a-z0-9._/:@-]{0,200}$/;
const DB_DEFAULT = { postgres: "17", mysql: "8.4", mariadb: "11", mongo: "8", redis: "7" } as const;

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

  app.get("/api/ping", (c) => c.json({ ok: true, version: VERSION, now: Date.now(), tzOffsetMin: -new Date().getTimezoneOffset() }));

  // Git providers call this to redeploy a service. The token is the credential, so it is not behind a session.
  app.post("/api/webhooks/:token", async (c) => {
    const s = ctx.store.getServiceByToken(c.req.param("token"));
    const p = s ? ctx.store.getProject(s.projectId) : null;
    if (!s || !p || !s.autodeploy) return bad(c, 404, "not found");
    // GitHub and GitLab list the changed files per commit. Skip the push when none matches the watch paths.
    const watch = s.spec?.watchPaths ?? [];
    if (watch.length) {
      const payload = (await c.req.json().catch(() => null)) as { commits?: { added?: string[]; modified?: string[]; removed?: string[] }[] } | null;
      const files = (payload?.commits ?? []).flatMap((k) => [...(k.added ?? []), ...(k.modified ?? []), ...(k.removed ?? [])]);
      if (files.length && !files.some((f) => watch.some((w) => watchMatches(w, f)))) return c.json({ skipped: true });
    }
    try {
      const d = ctx.deploys.start(p, { kind: "deploy", services: [s.name] });
      ctx.store.audit("webhook", "deploy.start", `${p.name}/${s.name}`, d.id);
      return c.json({ id: d.id });
    } catch (e) {
      return bad(c, 409, (e as Error).message);
    }
  });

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

  registerLocal(app, ctx); // token-guarded, for the tray icon and second launches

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
        environments: ctx.store.listEnvironments(p.id),
        lastDeployment: ctx.store.listDeployments(p.id, 1)[0] ?? null,
      });
    }
    return c.json(out);
  });

  app.post("/api/projects", async (c) => {
    const b = await c.req.json().catch(() => ({}));
    const name = String(b.name ?? "").trim().toLowerCase().replace(/\s+/g, "-");
    if (!NAME.test(name)) return bad(c, 400, "use lowercase letters, digits, - and _ for the name (up to 40 characters)");
    if (ctx.store.getProjectByName(name)) return bad(c, 409, "a project with that name already exists");
    const workdir = join(ctx.cfg.dataDir, "projects", name);
    await mkdir(workdir, { recursive: true });
    const p = ctx.store.createProject({ name, workdir, configFiles: [], adopted: false, description: typeof b.description === "string" ? b.description : undefined, services: [] });
    if (Array.isArray(b.tags)) ctx.store.updateProject(p.id, { tags: b.tags.map(String) });
    ctx.store.audit(c.get("user"), "project.create", p.name);
    return c.json({ id: p.id });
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
      environments: ctx.store.listEnvironments(p.id),
      deployments: ctx.store.listDeployments(p.id),
      deploying: ctx.deploys.busy(p.id, p.name),
    });
  });

  app.patch("/api/projects/:id", async (c) => {
    const p = project(c);
    if (!p) return bad(c, 404, "no such project");
    const b = await c.req.json().catch(() => ({}));
    ctx.store.updateProject(p.id, {
      gitPull: typeof b.gitPull === "boolean" ? b.gitPull : undefined,
      backupCmd: typeof b.backupCmd === "string" ? b.backupCmd : undefined,
      description: typeof b.description === "string" ? b.description : undefined,
      tags: Array.isArray(b.tags) ? b.tags.map(String) : undefined,
      retention: typeof b.retention === "number" ? b.retention : undefined,
    });
    ctx.store.audit(c.get("user"), "project.update", p.name, JSON.stringify(b));
    return c.json({ ok: true });
  });

  app.delete("/api/projects/:id", async (c) => {
    const p = project(c);
    if (!p) return bad(c, 404, "no such project");
  // Adopted projects are only forgotten: their containers keep running. Projects made here are removed for real.
    if (!p.adopted) {
      try {
        const all = await ctx.containers(true);
        await ctx.engine.removeContainers(all.filter((k) => k.labels[LABEL.project] === p.name).map((k) => k.name));
      } catch (e) {
        return bad(c, 502, (e as Error).message);
      }
    }
    ctx.store.deleteProject(p.id);
    ctx.store.audit(c.get("user"), p.adopted ? "project.forget" : "project.delete", p.name);
    return c.json({ ok: true });
  });

  // ---- environments -----------------------------------------------------
  app.post("/api/projects/:id/environments", async (c) => {
    const p = project(c);
    if (!p) return bad(c, 404, "no such project");
    const name = String((await c.req.json().catch(() => ({}))).name ?? "").trim().toLowerCase();
    if (!NAME.test(name)) return bad(c, 400, "use lowercase letters, digits, - and _ for the name");
    if (ctx.store.listEnvironments(p.id).some((e) => e.name === name)) return bad(c, 409, "that environment already exists");
    const e = ctx.store.createEnvironment(p.id, name);
    ctx.store.audit(c.get("user"), "environment.create", `${p.name}/${name}`);
    return c.json(e);
  });

  app.delete("/api/environments/:id", (c) => {
    const e = ctx.store.getEnvironment(c.req.param("id"));
    if (!e) return bad(c, 404, "no such environment");
    if (ctx.store.listEnvironments(e.projectId).length < 2) return bad(c, 409, "a project needs at least one environment");
    if (ctx.store.listServices(e.projectId).some((s) => s.environmentId === e.id)) return bad(c, 409, "move or delete its services first");
    ctx.store.deleteEnvironment(e.id);
    ctx.store.audit(c.get("user"), "environment.delete", e.name);
    return c.json({ ok: true });
  });

  // ---- create a service inside a project ---------------------------------
  app.post("/api/projects/:id/services", async (c) => {
    const p = project(c);
    if (!p) return bad(c, 404, "no such project");
    const b = await c.req.json().catch(() => ({}));
    const name = String(b.name ?? "").trim().toLowerCase().replace(/\s+/g, "-");
    if (!NAME.test(name)) return bad(c, 400, "use lowercase letters, digits, - and _ for the name (up to 40 characters)");
    if (ctx.store.listServices(p.id).some((s) => s.name === name)) return bad(c, 409, "this project already has a service with that name");
    const envs = ctx.store.listEnvironments(p.id);
    const env = envs.find((e) => e.id === b.environmentId) ?? envs[0]!;

    let spec: ServiceSpec;
    if (b.type === "database") {
      const engine = String(b.engine ?? "") as keyof typeof DB_DEFAULT;
      if (!(engine in DB_DEFAULT)) return bad(c, 400, "choose PostgreSQL, MySQL, MariaDB, MongoDB or Redis");
      const version = String(b.version ?? "").trim() || DB_DEFAULT[engine];
      if (!/^[A-Za-z0-9._-]{1,40}$/.test(version)) return bad(c, 400, "that version does not look right");
      const word = (v: unknown, fallback: string) => String(v ?? "").trim().replace(/[^A-Za-z0-9_]/g, "_").slice(0, 32) || fallback;
      spec = {
        kind: "database",
        source: "docker",
        engine,
        image: `${engine === "postgres" ? "postgres" : engine}:${version}`,
        dbUser: engine === "redis" ? "default" : word(b.dbUser, "app"),
        dbName: engine === "redis" ? "0" : word(b.dbName, name.replace(/-/g, "_")),
        dbPassword: await ctx.box.seal(typeof b.password === "string" && b.password ? b.password : randomBytes(18).toString("base64url")),
        externalPort: null,
      };
    } else if (b.source === "docker") {
      const image = String(b.image ?? "").trim();
      if (!IMAGE.test(image)) return bad(c, 400, "enter an image such as nginx:1.27");
      spec = { kind: "app", source: "docker", image, port: Number(b.port) || undefined };
    } else {
      let repo = String(b.repo ?? "").trim();
      const github = b.source === "github";
      if (github) {
        if (!REPO_NAME.test(repo)) return bad(c, 400, "choose a repository such as owner/app");
        if (!ctx.github.settings().connected) return bad(c, 409, "connect GitHub first under Git Providers");
        repo = `https://github.com/${repo}.git`;
      }
      if (!GIT_URL.test(repo)) return bad(c, 400, "enter a repository URL such as https://github.com/you/app.git");
      spec = { kind: "app", source: "git", github: github || undefined, repo, branch: String(b.branch ?? "").trim() || "main", buildPath: String(b.buildPath ?? "").trim().replace(/^\/+/, "") || ".", sshKeyId: b.sshKeyId ? String(b.sshKeyId) : null, port: Number(b.port) || undefined, watchPaths: [], submodules: false };
      if (spec.buildPath!.split(/[\\/]/).includes("..")) return bad(c, 400, "the build path must stay inside the repository");
    }
    const s = ctx.store.createService({ projectId: p.id, environmentId: env.id, name, spec, deployable: true });
    ctx.store.audit(c.get("user"), "service.create", `${p.name}/${name}`, spec.kind === "database" ? spec.engine : spec.source);
    return c.json({ id: s.id });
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
    if (typeof b.autodeploy === "boolean") ctx.store.updateService(f.s.id, { autodeploy: b.autodeploy });
    if (typeof b.cleanCache === "boolean") ctx.store.updateService(f.s.id, { cleanCache: b.cleanCache });
    if (b.source && f.s.spec && f.s.spec.kind === "app") {
      const sp = { ...f.s.spec };
      const src = b.source as Record<string, unknown>;
      if (src.type === "docker") {
        if (!IMAGE.test(String(src.image ?? ""))) return bad(c, 400, "enter an image such as nginx:1.27");
        Object.assign(sp, { source: "docker", image: String(src.image) });
      } else {
        const repo = String(src.repo ?? "").trim();
        if (!GIT_URL.test(repo)) return bad(c, 400, "enter a repository URL such as https://github.com/you/app.git");
        const buildPath = String(src.buildPath ?? "").trim().replace(/^\/+/, "") || ".";
        if (buildPath.split(/[\\/]/).includes("..")) return bad(c, 400, "the build path must stay inside the repository");
        Object.assign(sp, {
          source: "git",
          github: repo.startsWith("https://github.com/") && !src.sshKeyId ? (sp.github ?? false) : false,
          repo,
          branch: String(src.branch ?? "").trim() || "main",
          buildPath,
          sshKeyId: src.sshKeyId ? String(src.sshKeyId) : null,
          watchPaths: Array.isArray(src.watchPaths) ? src.watchPaths.map(String).slice(0, 20) : [],
          submodules: !!src.submodules,
        });
      }
      if (src.port !== undefined) sp.port = Number(src.port) || undefined;
      ctx.store.updateService(f.s.id, { spec: sp, envDirty: true });
    }
    if (f.s.spec?.kind === "database" && b.externalPort !== undefined) {
      const port = b.externalPort === null || b.externalPort === "" ? null : Number(b.externalPort);
      if (port !== null && !(Number.isInteger(port) && port > 1023 && port < 65536)) return bad(c, 400, "the external port must be between 1024 and 65535");
      ctx.store.updateService(f.s.id, { spec: { ...f.s.spec, externalPort: port }, envDirty: true });
    }
    ctx.store.audit(c.get("user"), "service.update", `${f.p.name}/${f.s.name}`, JSON.stringify(b));
    return c.json({ ok: true });
  });

  app.delete("/api/services/:id", async (c) => {
    const f = service(c);
    if (!f) return bad(c, 404, "no such service");
    if (!f.s.spec) return bad(c, 409, "this service comes from your own compose file. Remove it there, or use Stop managing on the project.");
    try {
      const all = await ctx.containers(true);
      await ctx.engine.removeContainers(findServiceContainers(all, f.p.name, f.s.name).map((k) => k.name));
    } catch (e) {
      return bad(c, 502, (e as Error).message);
    }
    ctx.store.deleteService(f.s.id);
    ctx.store.audit(c.get("user"), "service.delete", `${f.p.name}/${f.s.name}`);
    await ctx.containers(true);
    return c.json({ ok: true });
  });

  app.get("/api/services/:id/logs", (c) => {
    const f = service(c);
    if (!f) return bad(c, 404, "no such service");
    const follow = c.req.query("follow") !== "0";
    const tail = Math.min(Number(c.req.query("tail") ?? 200) || 200, 5000);
    const sinceSec = Number(c.req.query("since") ?? 0) || undefined;
    const want = c.req.query("container");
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
        const target = cs.find((k) => k.name === want) ?? cs[0]!;
        for await (const line of ctx.engine.logs(target.name, { follow, tail, sinceSec, signal: ac.signal })) {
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
      const d = ctx.deploys.start(p, {
        kind: "deploy",
        services: Array.isArray(b.services) ? b.services.map(String) : undefined,
        pull: typeof b.pull === "boolean" ? b.pull : undefined,
        noCache: typeof b.noCache === "boolean" ? b.noCache : undefined,
      });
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

  app.get("/api/queue", (c) => c.json(ctx.deploys.queue()));

  app.post("/api/deployments/:id/cancel", (c) => {
    const d = ctx.store.getDeployment(c.req.param("id"));
    if (!d) return bad(c, 404, "no such deployment");
    const r = ctx.deploys.cancel(d.id);
    if (!r.ok) return bad(c, 409, r.reason ?? "cannot cancel");
    ctx.store.audit(c.get("user"), "deploy.cancel", d.id);
    return c.json({ ok: true });
  });

  // Kill the build in progress, drop what is waiting, or both.
  app.post("/api/projects/:id/cancel", async (c) => {
    const p = project(c);
    if (!p) return bad(c, 404, "no such project");
    const b = await c.req.json().catch(() => ({}));
    const what = b.what === "running" || b.what === "queued" ? b.what : "all";
    const r = ctx.deploys.cancelFor(p.id, what);
    ctx.store.audit(c.get("user"), "deploy.cancel", p.name, `${what}: ${r.stopped} stopped`);
    return c.json(r);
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
              deploying: ctx.deploys.busy(p.id, p.name),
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
  registerGithub(app, ctx);
  registerExtras(app, ctx);
  registerSetup(app, ctx);

  app.get("/api/audit", (c) => c.json(ctx.store.listAudit(Math.min(Number(c.req.query("limit")) || 200, 1000))));

  app.all("/api/*", (c) => bad(c, 404, "not found"));

  // ---- web UI -----------------------------------------------------------
  app.get("*", (c) => serveUi(new URL(c.req.url).pathname));

  return app;
}

export { MIN_PASSWORD };
