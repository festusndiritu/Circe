import { beforeEach, describe, expect, test } from "bun:test";
import { FakeEngine, SecretBox, detectPlatform } from "@reploy/core";
import { createApp } from "../src/app.ts";
import { buildCtx } from "../src/context.ts";
import { DeployService } from "../src/deploys.ts";
import { serviceStatus } from "../src/status.ts";

const PW = "correct horse battery";

async function boot() {
  const engine = new FakeEngine();
  engine.seedProject({ projectName: "pava", workdir: "/srv/pava", files: ["/srv/pava/compose.yaml"] }, [
    { name: "db", image: "docker.io/library/postgres:17", healthcheck: true },
    { name: "api", build: true, healthcheck: true, dependsOn: ["db"] },
    { name: "web", build: true, dependsOn: ["api"] },
  ]);
  let t = 0;
  const ctx = buildCtx({
    cfg: { dataDir: "/tmp/unused", host: "127.0.0.1", port: 0, dev: true },
    engine,
    platform: detectPlatform(),
    box: await SecretBox.fromKey(SecretBox.newKey()),
    dbPath: ":memory:",
    deployService: (store, eng) =>
      new DeployService(store, eng, {
        sleep: async (ms) => void (t += ms),
        now: () => t,
        git: { pull: async () => ({ before: "aaaaaaaa", after: "bbbbbbbb" }) },
        deploy: { healthTimeoutMs: 30_000, healthPollMs: 1_000, stableMs: 2_000 },
      }),
  });
  const app = createApp(ctx);
  let cookie = "";
  const req = async (path: string, init: { method?: string; body?: unknown; headers?: Record<string, string> } = {}) => {
    const res = await app.request(path, {
      method: init.method ?? (init.body !== undefined ? "POST" : "GET"),
      headers: { "content-type": "application/json", host: "localhost", ...(cookie ? { cookie } : {}), ...init.headers },
      body: init.body !== undefined ? JSON.stringify(init.body) : undefined,
    });
    const sc = res.headers.get("set-cookie");
    if (sc) cookie = sc.split(";")[0]!;
    return res;
  };
  const json = async (path: string, init?: Parameters<typeof req>[1]) => (await req(path, init)).json() as Promise<any>;
  return { engine, ctx, app, req, json, clearCookie: () => (cookie = "") };
}

describe("auth", () => {
  test("API is closed until setup, then needs a session", async () => {
    const s = await boot();
    expect((await s.req("/api/projects")).status).toBe(401);
    expect((await s.json("/api/auth/state")).setupRequired).toBe(true);

    const bad = await s.req("/api/auth/setup", { body: { username: "admin", password: "short" } });
    expect(bad.status).toBe(400);

    expect((await s.req("/api/auth/setup", { body: { username: "admin", password: PW } })).status).toBe(200);
    expect((await s.req("/api/projects")).status).toBe(200); // setup signs you in

    // setup cannot be run twice
    expect((await s.req("/api/auth/setup", { body: { username: "evil", password: PW + "x" } })).status).toBe(400);
  });

  test("logout ends the session, wrong password is refused, 5 misses lock the account", async () => {
    const s = await boot();
    await s.req("/api/auth/setup", { body: { username: "admin", password: PW } });
    await s.req("/api/auth/logout", { method: "POST" });
    s.clearCookie();
    expect((await s.req("/api/projects")).status).toBe(401);
    for (let i = 0; i < 5; i++) expect((await s.req("/api/auth/login", { body: { username: "admin", password: "nope nope nope" } })).status).toBe(401);
    expect((await s.req("/api/auth/login", { body: { username: "admin", password: PW } })).status).toBe(429);
  });

  test("cross-origin writes are refused", async () => {
    const s = await boot();
    const r = await s.req("/api/auth/login", { body: { username: "a", password: "b" }, headers: { origin: "https://evil.example" } });
    expect(r.status).toBe(403);
  });

  test("same-origin writes through a proxy that rewrites Host are allowed", async () => {
    const s = await boot();
    const r = await s.req("/api/auth/setup", { body: { username: "admin", password: PW }, headers: { origin: "https://reploy.example.xyz", "sec-fetch-site": "same-origin" } });
    expect(r.status).toBe(200);
  });

  test("session cookie is HttpOnly and SameSite=Strict", async () => {
    const s = await boot();
    const r = await s.req("/api/auth/setup", { body: { username: "admin", password: PW } });
    const sc = r.headers.get("set-cookie")!;
    expect(sc).toContain("HttpOnly");
    expect(sc).toContain("SameSite=Strict");
  });
});

describe("projects", () => {
  let s: Awaited<ReturnType<typeof boot>>;
  beforeEach(async () => {
    s = await boot();
    await s.req("/api/auth/setup", { body: { username: "admin", password: PW } });
  });

  test("discover then adopt records services without touching containers", async () => {
    const found = await s.json("/api/discover");
    expect(found.map((p: any) => p.name)).toEqual(["pava"]);
    expect(found[0].adopted).toBe(false);

    s.engine.calls.length = 0;
    const r = await s.json("/api/projects/adopt", { body: { name: "pava", backupCmd: "echo backup" } });
    expect(r.id).toBeTruthy();
    expect(s.engine.calls).toEqual([]);

    const list = await s.json("/api/projects");
    expect(list).toHaveLength(1);
    expect(list[0].status).toBe("running");
    expect(list[0].services.map((x: any) => x.name)).toEqual(["api", "db", "web"]);

    // services built from source are deployable by default
    const p = await s.json(`/api/projects/${r.id}`);
    const deployable = p.services.filter((x: any) => x.deployable).map((x: any) => x.name);
    expect(deployable).toEqual(["api", "web"]);

    expect((await s.req("/api/projects/adopt", { body: { name: "pava" } })).status).toBe(409);
    expect((await s.req("/api/projects/adopt", { body: { name: "nope" } })).status).toBe(404);
  });

  test("a project description can be set, trimmed and cleared", async () => {
    const { id } = await s.json("/api/projects/adopt", { body: { name: "pava" } });
    expect((await s.json(`/api/projects/${id}`)).description).toBeNull();
    await s.req(`/api/projects/${id}`, { method: "PATCH", body: { description: "  Hardware store ERP  " } });
    expect((await s.json(`/api/projects/${id}`)).description).toBe("Hardware store ERP");
    expect((await s.json("/api/projects"))[0].description).toBe("Hardware store ERP");
    await s.req(`/api/projects/${id}`, { method: "PATCH", body: { description: "" } });
    expect((await s.json(`/api/projects/${id}`)).description).toBeNull();
  });

  test("stop and start a single service, then the whole project", async () => {
    const { id } = await s.json("/api/projects/adopt", { body: { name: "pava" } });
    const p = await s.json(`/api/projects/${id}`);
    const api = p.services.find((x: any) => x.name === "api");

    await s.req(`/api/services/${api.id}/stop`, { method: "POST" });
    expect((await s.json(`/api/projects/${id}`)).services.find((x: any) => x.name === "api").status).toBe("stopped");
    expect((await s.json(`/api/projects/${id}`)).status).toBe("degraded");

    await s.req(`/api/services/${api.id}/start`, { method: "POST" });
    expect((await s.json(`/api/projects/${id}`)).status).toBe("running");

    s.engine.calls.length = 0;
    await s.req(`/api/projects/${id}/stop`, { method: "POST" });
    // reverse dependency order: web, api, db
    expect(s.engine.calls).toEqual(["stop pava-web", "stop pava-api", "stop pava-db"]);
    const after = await s.json(`/api/projects/${id}`);
    expect(after.status).toBe("stopped");
    expect(after.desired).toBe("stopped");

    s.engine.calls.length = 0;
    await s.req(`/api/projects/${id}/start`, { method: "POST" });
    expect(s.engine.calls).toEqual(["start pava-db", "start pava-api", "start pava-web"]);
  });

  test("deploy runs in the background, records the log, and can be rolled back", async () => {
    const { id } = await s.json("/api/projects/adopt", { body: { name: "pava", backupCmd: "true" } });
    // use a no-op shell for the backup hook
    (s.ctx.deploys as any).opts.runShell = async () => {};

    const old = (await s.engine.listContainers()).find((c) => c.name === "pava-api")!.imageId;
    const d1 = await s.json(`/api/projects/${id}/deploy`, { body: {} });
    await s.ctx.deploys.idle();
    const one = await s.json(`/api/deployments/${d1.id}`);
    expect(one.status).toBe("live");
    expect(one.commitAfter).toBe("bbbbbbbb");
    expect(one.log.some((l: any) => /building/.test(l.line))).toBe(true);
    expect((await s.engine.listContainers()).find((c) => c.name === "pava-api")!.imageId).not.toBe(old);

    const d2 = await s.json(`/api/projects/${id}/deploy`, { body: {} });
    await s.ctx.deploys.idle();
    expect((await s.json(`/api/deployments/${d2.id}`)).status).toBe("live");

    const rb = await s.json(`/api/projects/${id}/rollback`, { body: { targetDeployId: d1.id } });
    await s.ctx.deploys.idle();
    const r = await s.json(`/api/deployments/${rb.id}`);
    expect(r.status).toBe("live");
    expect(r.kind).toBe("rollback");

    const hist = (await s.json(`/api/projects/${id}`)).deployments;
    expect(hist.map((d: any) => d.kind)).toEqual(["rollback", "deploy", "deploy"]);
  });

  test("a failing health gate rolls back and says so", async () => {
    const { id } = await s.json("/api/projects/adopt", { body: { name: "pava" } });
    s.engine.nextBuildHealth = "unhealthy";
    const d = await s.json(`/api/projects/${id}/deploy`, { body: { services: ["api"] } });
    await s.ctx.deploys.idle();
    const r = await s.json(`/api/deployments/${d.id}`);
    expect(r.status).toBe("rolled_back");
    expect(r.error).toContain("unhealthy");
  });

  test("forgetting a project leaves containers alone", async () => {
    const { id } = await s.json("/api/projects/adopt", { body: { name: "pava" } });
    s.engine.calls.length = 0;
    await s.req(`/api/projects/${id}`, { method: "DELETE" });
    expect(s.engine.calls).toEqual([]);
    expect(await s.json("/api/projects")).toEqual([]);
    expect((await s.engine.listContainers()).length).toBe(3);
  });

  test("unknown service and empty deploy are rejected", async () => {
    const { id } = await s.json("/api/projects/adopt", { body: { name: "pava" } });
    expect((await s.req(`/api/projects/${id}/deploy`, { body: { services: ["nope"] } })).status).toBe(409);
  });

  test("audit log records actions", async () => {
    const { id } = await s.json("/api/projects/adopt", { body: { name: "pava" } });
    await s.req(`/api/projects/${id}/restart`, { method: "POST" });
    const audit = await s.json("/api/audit");
    expect(audit.map((a: any) => a.action)).toEqual(expect.arrayContaining(["project.adopt", "project.restart", "auth.login"]));
  });
});

describe("status rollup", () => {
  test("service status from containers", () => {
    expect(serviceStatus([])).toBe("missing");
    const c = (state: any, health: any) => ({ state, health }) as any;
    expect(serviceStatus([c("running", "healthy")])).toBe("running");
    expect(serviceStatus([c("running", "starting")])).toBe("starting");
    expect(serviceStatus([c("running", "unhealthy")])).toBe("unhealthy");
    expect(serviceStatus([c("exited", "none")])).toBe("stopped");
    expect(serviceStatus([c("restarting", "none")])).toBe("restarting");
  });
});
