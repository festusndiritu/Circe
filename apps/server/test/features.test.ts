import { describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { FakeEngine, SecretBox, detectPlatform, parseSize } from "@reploy/core";
import { createApp } from "../src/app.ts";
import { nextRun } from "../src/backups.ts";
import { withRule } from "../src/cloudflare.ts";
import { buildCtx } from "../src/context.ts";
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
