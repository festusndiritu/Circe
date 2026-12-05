import { describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { FakeEngine, SecretBox, detectPlatform, parseSize } from "@reploy/core";
import { createApp } from "../src/app.ts";
import { nextRun } from "../src/backups.ts";
import { withRule } from "../src/cloudflare.ts";
import { buildCtx } from "../src/context.ts";
import { DeployService } from "../src/deploys.ts";
import { parseDotenv } from "../src/env.ts";

const PW = "correct horse battery";

async function boot(cf?: { ingress: any[]; records: any[] }) {
  const engine = new FakeEngine();
  engine.seedProject({ projectName: "pava", workdir: "/srv/pava", files: ["/srv/pava/compose.yaml"] }, [
    { name: "db", image: "docker.io/library/postgres:18", healthcheck: true },
    { name: "web", build: true, dependsOn: ["db"] },
  ]);
  const dataDir = mkdtempSync(join(tmpdir(), "reploy-"));
  const ok = (result: unknown) => Response.json({ success: true, result });
  const ctx = buildCtx({
    cfg: { dataDir, host: "127.0.0.1", port: 0, dev: true },
    engine,
    platform: detectPlatform(),
    box: await SecretBox.fromKey(SecretBox.newKey()),
    dbPath: ":memory:",
    fetch: async (url, init) => {
      const method = init?.method ?? "GET";
      if (url.includes("/configurations")) {
        if (method === "PUT") cf!.ingress = JSON.parse(init!.body as string).config.ingress;
        return ok({ config: { ingress: cf!.ingress } });
      }
      if (url.includes("/zones?name=")) return ok(url.endsWith("name=example.com") ? [{ id: "zone1" }] : []);
      if (method === "POST") return (cf!.records.push({ id: "rec1", ...JSON.parse(init!.body as string) }), ok({ id: "rec1" }));
      if (method === "DELETE") return ((cf!.records = cf!.records.filter((r) => !url.endsWith(r.id))), ok({}));
      const name = new URL(url).searchParams.get("name");
      return ok(cf!.records.filter((r) => r.name === name));
    },
  });
  const app = createApp(ctx);
  let cookie = "";
  const call = async (path: string, body?: unknown, method?: string) => {
    const res = await app.request(path, {
      method: method ?? (body !== undefined ? "POST" : "GET"),
      headers: { "content-type": "application/json", ...(cookie ? { cookie } : {}) },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    cookie = res.headers.get("set-cookie")?.split(";")[0] ?? cookie;
    return { status: res.status, body: (await res.json()) as any };
  };
  await call("/api/auth/setup", { username: "admin", password: PW });
  const id = (await call("/api/projects/adopt", { name: "pava" })).body.id;
  const project = (await call(`/api/projects/${id}`)).body;
  const svc = (n: string) => project.services.find((s: any) => s.name === n).id as string;
  return { engine, ctx, call, id, svc, dataDir };
}

describe("environment", () => {
  test("parses .env text", () => {
    expect(parseDotenv('# c\nexport A=1\nB="two\\nlines"\nC=x # note\nD=\'a#b\'')).toEqual([
      { key: "A", value: "1" }, { key: "B", value: "two\nlines" }, { key: "C", value: "x" }, { key: "D", value: "a#b" },
    ]);
    expect(() => parseDotenv("not a line")).toThrow();
  });

  test("values are sealed, never written to disk, and reveal needs the password", async () => {
    const s = await boot();
    await s.call(`/api/services/${s.svc("web")}/env`, { text: "TOKEN=hunter2secret" });
    expect(JSON.stringify(s.ctx.store.db.query("SELECT * FROM env_vars").all())).not.toContain("hunter2secret");
    expect((await s.call(`/api/services/${s.svc("web")}/env`)).body.dirty).toBe(true);

    expect((await s.call(`/api/services/${s.svc("web")}/apply`, {})).status).toBe(200);
    const t = s.engine.lastTarget!;
    expect(Object.values(t.env!)).toEqual(["hunter2secret"]);
    expect(readFileSync(t.files!.at(-1)!, "utf8")).not.toContain("hunter2secret");
    expect((await s.call(`/api/services/${s.svc("web")}/env`)).body.dirty).toBe(false);

    const reveal = (password: string) => s.call(`/api/services/${s.svc("web")}/env/reveal`, { key: "TOKEN", password });
    expect((await reveal("nope")).status).toBe(400);
    expect((await reveal(PW)).body.value).toBe("hunter2secret");
  });
});

describe("backups", () => {
  test("schedules the next run", () => {
    const from = new Date(2026, 11, 4, 10, 30).getTime(); // a Friday
    expect(nextRun({ schedule: "daily", hour: 2, weekday: 0 }, from)).toBe(new Date(2026, 11, 5, 2).getTime());
    expect(nextRun({ schedule: "weekly", hour: 3, weekday: 0 }, from)).toBe(new Date(2026, 11, 6, 3).getTime());
    expect(nextRun({ schedule: "manual", hour: 0, weekday: 0 }, from)).toBeNull();
  });

  test("dumps, keeps the newest N and restores", async () => {
    const s = await boot();
    const job = (await s.call(`/api/services/${s.svc("db")}/backups`, { database: "shop", schedule: "daily", keep: 2 })).body;
    for (let i = 0; i < 3; i++) expect((await s.call(`/api/backups/jobs/${job.id}/run`, {})).body.status).toBe("ok");
    const runs = (await s.call("/api/backups")).body.runs;
    expect(runs.length).toBe(2);

    expect((await s.call(`/api/backups/runs/${runs[0].id}/restore`, { mode: "new", database: "shop_test" })).status).toBe(200);
    expect((await s.call(`/api/backups/runs/${runs[0].id}/restore`, { mode: "replace", password: "bad" })).status).toBe(400);
    expect((await s.call(`/api/backups/runs/${runs[0].id}/restore`, { mode: "replace", password: PW })).status).toBe(200);
  });

  test("a failed dump is recorded and unsafe names are refused", async () => {
    const s = await boot();
    expect((await s.call(`/api/services/${s.svc("db")}/backups`, { database: "a; rm -rf /", schedule: "daily" })).status).toBe(400);
    const job = (await s.call(`/api/services/${s.svc("db")}/backups`, { database: "shop", schedule: "manual" })).body;
    s.engine.failExec = "pg_dump failed";
    expect((await s.call(`/api/backups/jobs/${job.id}/run`, {})).body.status).toBe("failed");
  });
});

describe("domains", () => {
  const manual = { hostname: "pava.example.com", service: "http://caddy:80" };
  const state = () => ({ ingress: [manual, { service: "http_status:404" }] as any[], records: [] as any[] });
  const connect = (s: Awaited<ReturnType<typeof boot>>) => s.call("/api/cloudflare", { accountId: "account123", tunnelId: "tunnel1234", token: "t0ken" });

  test("publishes and removes a route without touching hand-made ones", async () => {
    const cf = state();
    const s = await boot(cf);
    await connect(s);
    const d = (await s.call(`/api/services/${s.svc("web")}/domains`, { host: "shop.example.com", port: 3000 })).body;
    expect(d.status).toBe("synced");
    expect(cf.ingress.map((r) => r.hostname)).toEqual(["pava.example.com", "shop.example.com", undefined]);
    expect(cf.records[0].content).toBe("tunnel1234.cfargotunnel.com");
    await s.call(`/api/domains/${d.id}`, undefined, "DELETE");
    expect(cf.ingress.length).toBe(2);
    expect(cf.records.length).toBe(0);
  });

  test("refuses to take over an existing route", async () => {
    const cf = state();
    const s = await boot(cf);
    await connect(s);
    const d = (await s.call(`/api/services/${s.svc("web")}/domains`, { host: "pava.example.com", port: 3000 })).body;
    expect(d.status).toBe("error");
    expect(cf.ingress[0]).toEqual(manual);
  });

  test("path rules sit before the host rule and the catch-all stays last", () => {
    const out = withRule([manual, { service: "http_status:404" }], { host: "pava.example.com", path: "/api", target: "http://api:4000" });
    expect(out.map((r) => r.service)).toEqual(["http://api:4000", "http://caddy:80", "http_status:404"]);
  });
});

test("parses podman sizes", () => {
  expect(parseSize("1.5GB")).toBe(1_500_000_000);
  expect(parseSize("2MiB")).toBe(2 * 1024 ** 2);
});

describe("creating projects and services", () => {
  async function fresh() {
    const engine = new FakeEngine();
    const dataDir = mkdtempSync(join(tmpdir(), "reploy-new-"));
    let t = 0;
    const ctx = buildCtx({
      cfg: { dataDir, host: "127.0.0.1", port: 0, dev: true },
      engine,
      platform: detectPlatform(),
      box: await SecretBox.fromKey(SecretBox.newKey()),
      dbPath: ":memory:",
      deployService: (store, eng) =>
        new DeployService(store, eng, { sleep: async (ms) => void (t += ms), now: () => t, deploy: { healthTimeoutMs: 30_000, healthPollMs: 1_000, stableMs: 2_000 } }),
    });
    const app = createApp(ctx);
    let cookie = "";
    const call = async (path: string, body?: unknown, method?: string) => {
      const res = await app.request(path, {
        method: method ?? (body !== undefined ? "POST" : "GET"),
        headers: { "content-type": "application/json", ...(cookie ? { cookie } : {}) },
        body: body !== undefined ? JSON.stringify(body) : undefined,
      });
      cookie = res.headers.get("set-cookie")?.split(";")[0] ?? cookie;
      return { status: res.status, body: (await res.json()) as any };
    };
    await call("/api/auth/setup", { username: "admin", password: PW });
    const settle = async (id: string) => {
      for (let i = 0; i < 50; i++) {
        const d = (await call(`/api/deployments/${id}`)).body;
        if (d.finishedAt) return d;
        await new Promise((r) => setTimeout(r, 20));
      }
      throw new Error("deployment did not finish");
    };
    return { engine, ctx, call, dataDir, settle };
  }

  test("a new project starts empty, names are validated, duplicates refused", async () => {
    const s = await fresh();
    expect((await s.call("/api/projects", { name: "Bad Name!" })).status).toBe(400);
    const made = await s.call("/api/projects", { name: "shop", description: "Online store", tags: ["web", "prod"] });
    expect(made.status).toBe(200);
    expect((await s.call("/api/projects", { name: "shop" })).status).toBe(409);
    const p = (await s.call(`/api/projects/${made.body.id}`)).body;
    expect(p).toMatchObject({ name: "shop", description: "Online store", tags: ["web", "prod"], adopted: false, services: [] });
    expect(p.environments.map((e: any) => e.name)).toEqual(["production"]);
  });

  test("a database service deploys, keeps its password out of files and API output", async () => {
    const s = await fresh();
    const pid = (await s.call("/api/projects", { name: "shop" })).body.id;
    expect((await s.call(`/api/projects/${pid}/services`, { name: "db", type: "database", engine: "nope" })).status).toBe(400);
    const sid = (await s.call(`/api/projects/${pid}/services`, { name: "db", type: "database", engine: "postgres", dbUser: "shop", dbName: "shop" })).body.id;

    const listed = (await s.call(`/api/projects/${pid}`)).body.services[0];
    expect(listed).toMatchObject({ name: "db", kind: "database", engine: "postgres", created: true, status: "missing" });
    expect(JSON.stringify(listed)).not.toContain("dbPassword");

    const dep = (await s.call(`/api/projects/${pid}/deploy`, { services: ["db"] })).body;
    expect((await s.settle(dep.id)).status).toBe("live");
    await s.ctx.containers(true); // the list is cached for 2 seconds
    expect((await s.call(`/api/projects/${pid}`)).body.services[0].status).toBe("running");

    expect((await s.call(`/api/services/${sid}/credentials`)).body).toMatchObject({ user: "shop", database: "shop", host: "db", port: 5432, externalPort: null });
    expect((await s.call(`/api/services/${sid}/credentials/reveal`, { password: "wrong wrong wrong" })).status).toBe(400);
    const shown = (await s.call(`/api/services/${sid}/credentials/reveal`, { password: PW })).body;
    expect(shown.password.length).toBeGreaterThanOrEqual(20);
    expect(shown.internalUrl).toBe(`postgresql://shop:${encodeURIComponent(shown.password)}@db:5432/shop`);

    const file = readFileSync(join(s.dataDir, "overrides", `${pid}.json`), "utf8");
    expect(file).not.toContain(shown.password);
    expect(file).toContain("${REPLOY_");
    expect(JSON.parse(file).services.db.image).toBe("postgres:17");
    expect(Object.values(s.engine.lastTarget!.env!)).toContain(shown.password);
  });

  test("an app from a Docker image, an external database port, and deleting a service", async () => {
    const s = await fresh();
    const pid = (await s.call("/api/projects", { name: "shop" })).body.id;
    expect((await s.call(`/api/projects/${pid}/services`, { name: "web", type: "app", source: "docker", image: "--rm evil" })).status).toBe(400);
    const web = (await s.call(`/api/projects/${pid}/services`, { name: "web", type: "app", source: "docker", image: "nginx:1.27", port: 80 })).body.id;
    const db = (await s.call(`/api/projects/${pid}/services`, { name: "cache", type: "database", engine: "redis" })).body.id;
    expect((await s.call(`/api/services/${db}`, { externalPort: 80 }, "PATCH")).status).toBe(400);
    expect((await s.call(`/api/services/${db}`, { externalPort: 6380 }, "PATCH")).status).toBe(200);
    await s.settle((await s.call(`/api/projects/${pid}/deploy`, {})).body.id);
    expect(JSON.parse(readFileSync(join(s.dataDir, "overrides", `${pid}.json`), "utf8")).services.cache.ports).toEqual(["6380:6379"]);

    expect((await s.call(`/api/services/${web}`, undefined, "DELETE")).status).toBe(200);
    const left = (await s.call(`/api/projects/${pid}`)).body.services;
    expect(left.map((x: any) => x.name)).toEqual(["cache"]);
    expect(s.engine.calls.some((c) => c.startsWith("rm "))).toBe(true);
  });

  test("environments group services; shared variables reach every service but lose to its own", async () => {
    const s = await fresh();
    const pid = (await s.call("/api/projects", { name: "shop" })).body.id;
    const proj = (await s.call(`/api/projects/${pid}`)).body;
    const prod = proj.environments[0].id;
    const staging = (await s.call(`/api/projects/${pid}/environments`, { name: "staging" })).body;
    expect((await s.call(`/api/projects/${pid}/environments`, { name: "staging" })).status).toBe(409);
    const web = (await s.call(`/api/projects/${pid}/services`, { name: "web", type: "app", source: "docker", image: "nginx", environmentId: prod })).body.id;
    await s.call(`/api/projects/${pid}/services`, { name: "api", type: "app", source: "docker", image: "nginx", environmentId: staging.id });

    expect((await s.call(`/api/environments/${prod}`, undefined, "DELETE")).status).toBe(409); // still has a service
    expect((await s.call(`/api/environments/${staging.id}/vars`, { text: "A=1" }, "PUT")).status).toBe(200);
    expect((await s.call(`/api/environments/${prod}/vars`, { text: "SHARED=one\nMINE=shared" }, "PUT")).status).toBe(200);
    expect((await s.call(`/api/services/${web}/env`, { text: "MINE=own" }, "PUT")).status).toBe(200);
    expect((await s.call(`/api/services/${web}/env/text`, { password: PW })).body.text).toBe("MINE=own");
    expect((await s.call(`/api/environments/${prod}/vars/text`, { password: PW })).body.text).toBe("MINE=shared\nSHARED=one");

    const t = await s.ctx.env.target(s.ctx.store.getProject(pid)!);
    const doc = JSON.parse(readFileSync(t.files!.at(-1)!, "utf8"));
    expect(Object.keys(doc.services.web.environment).sort()).toEqual(["MINE", "SHARED"]);
    expect(Object.keys(doc.services.api.environment)).toEqual(["A"]); // staging's variable stays in staging
    expect(Object.values(t.env!).sort()).toEqual(["1", "one", "own"]);
    expect((await s.call(`/api/environments/${staging.id}`, undefined, "DELETE")).status).toBe(409);
  });

  test("webhooks deploy only when auto deploy is on; old deployments can be removed", async () => {
    const s = await fresh();
    const pid = (await s.call("/api/projects", { name: "shop" })).body.id;
    const sid = (await s.call(`/api/projects/${pid}/services`, { name: "web", type: "app", source: "docker", image: "nginx" })).body.id;
    const hook = (await s.call(`/api/services/${sid}/webhook`)).body;
    expect(hook.path).toMatch(/^\/api\/webhooks\/\w{20,}$/);
    expect((await s.call(hook.path, {})).status).toBe(404); // off by default
    await s.call(`/api/services/${sid}`, { autodeploy: true }, "PATCH");
    const run1 = await s.call(hook.path, {});
    expect(run1.status).toBe(200);
    await s.settle(run1.body.id);
    const rotated = (await s.call(`/api/services/${sid}/webhook`, {})).body;
    expect(rotated.path).not.toBe(hook.path);
    expect((await s.call(hook.path, {})).status).toBe(404);

    // watch paths: a push that touches only other files is skipped
    await s.call(`/api/services/${sid}`, { source: { type: "git", repo: "/nonexistent/repo.git", watchPaths: ["src/**", "Dockerfile"] } }, "PATCH");
    const push = (files: string[]) => s.call(rotated.path, { commits: [{ modified: files }] });
    expect((await push(["README.md"])).body).toEqual({ skipped: true });
    const hit = await push(["src/app/main.ts"]);
    expect(hit.status).toBe(200);
    await s.settle(hit.body.id);

    expect((await s.call(`/api/deployments/${run1.body.id}`, undefined, "DELETE")).status).toBe(200);
    expect((await s.call(`/api/deployments/${run1.body.id}`)).status).toBe(404);
    expect((await s.call(`/api/projects/${pid}/deployments/clear`, { service: "web" })).body.removed).toBe(1);
  });

  test("a service from Git is cloned on deploy and records the commit message", async () => {
    const s = await fresh();
    const repo = mkdtempSync(join(tmpdir(), "reploy-repo-"));
    const git = (...a: string[]) => Bun.spawnSync(["git", "-C", repo, "-c", "user.name=t", "-c", "user.email=t@t", ...a]);
    Bun.spawnSync(["git", "init", "-q", "-b", "main", repo]);
    await Bun.write(join(repo, "app", "Dockerfile"), "FROM scratch\n");
    git("add", "-A");
    git("commit", "-qm", "First version");

    const pid = (await s.call("/api/projects", { name: "shop" })).body.id;
    expect((await s.call(`/api/projects/${pid}/services`, { name: "web", type: "app", source: "git", repo: "--upload-pack=x" })).status).toBe(400);
    expect((await s.call(`/api/projects/${pid}/services`, { name: "web", type: "app", source: "git", repo, buildPath: "../etc" })).status).toBe(400);
    await s.call(`/api/projects/${pid}/services`, { name: "web", type: "app", source: "git", repo, branch: "main", buildPath: "app" });

    const d1 = await s.settle((await s.call(`/api/projects/${pid}/deploy`, { services: ["web"] })).body.id);
    expect(d1).toMatchObject({ status: "live", title: "First version" });
    expect(d1.commitAfter).toMatch(/^[0-9a-f]{40}$/);
    const doc = JSON.parse(readFileSync(s.engine.lastTarget!.files!.at(-1)!, "utf8"));
    expect(doc.services.web.build.context).toBe(join(s.ctx.store.getProject(pid)!.workdir, "web", "app"));

    await Bun.write(join(repo, "README.md"), "hi\n");
    git("add", "-A");
    git("commit", "-qm", "Update README.md");
    const d2 = await s.settle((await s.call(`/api/projects/${pid}/deploy`, { services: ["web"], noCache: true })).body.id);
    expect(d2.title).toBe("Update README.md");
    expect(d2.commitBefore).toBe(d1.commitAfter);
    expect(s.engine.calls.some((c) => c.includes("no-cache"))).toBe(true);
  });

  test("deleting a project made here removes its containers", async () => {
    const s = await fresh();
    const pid = (await s.call("/api/projects", { name: "shop" })).body.id;
    await s.call(`/api/projects/${pid}/services`, { name: "web", type: "app", source: "docker", image: "nginx" });
    await s.settle((await s.call(`/api/projects/${pid}/deploy`, {})).body.id);
    expect((await s.call("/api/containers")).body.some((k: any) => k.managed?.projectName === "shop")).toBe(true);
    expect((await s.call(`/api/projects/${pid}`, undefined, "DELETE")).status).toBe(200);
    expect((await s.call("/api/containers")).body).toEqual([]);
  });
});

describe("metrics and ssh keys", () => {
  test("metrics sample host usage and parse container I/O", async () => {
    const { parsePair } = await import("../src/status.ts");
    expect(parsePair("1.2MB / 840kB")).toEqual([1_200_000, 840_000]);
    expect(parsePair("2MiB / 1KiB")).toEqual([2 * 1024 ** 2, 1024]);
    const s = await boot();
    const m = (await s.call("/api/metrics")).body;
    expect(m.samples.length).toBeGreaterThan(0);
    expect(m.samples[0]).toMatchObject({ memTotal: expect.any(Number), diskTotal: expect.any(Number) });
    expect(m.docker.images).toBeGreaterThan(0);
  });

  test("a pasted key is stored sealed and never listed", async () => {
    const s = await boot();
    expect((await s.call("/api/ssh-keys", { name: "deploy", privateKey: "not a key" })).status).toBe(400);
    const pem = "-----BEGIN OPENSSH PRIVATE KEY-----\nAAAA\n-----END OPENSSH PRIVATE KEY-----";
    expect((await s.call("/api/ssh-keys", { name: "deploy", privateKey: pem })).status).toBe(200);
    expect((await s.call("/api/ssh-keys", { name: "deploy", privateKey: pem })).status).toBe(409);
    const list = (await s.call("/api/ssh-keys")).body;
    expect(list.map((k: any) => k.name)).toEqual(["deploy"]);
    expect(JSON.stringify(list)).not.toContain("AAAA");
    expect(JSON.stringify(s.ctx.store.db.query("SELECT private_key FROM ssh_keys").all())).not.toContain("AAAA");
  });
});
