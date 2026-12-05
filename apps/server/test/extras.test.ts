import { describe, expect, test } from "bun:test";
import { mkdtemp, mkdir, readFile, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { FakeEngine, LABEL, SecretBox, detectPlatform, type GitProvider } from "@circe/core";
import { buildCtx } from "../src/context.ts";
import { nextCron, parseCron } from "../src/cron.ts";
import { DeployService } from "../src/deploys.ts";
import { cleanPatchPath } from "../src/patches.ts";

const json = (o: unknown, status = 200) => new Response(JSON.stringify(o), { status, headers: { "content-type": "application/json" } });

async function boot(routes: (url: string) => Response = () => json({}, 404)) {
  const engine = new FakeEngine();
  const dataDir = await mkdtemp(join(tmpdir(), "circe-x-"));
  const syncs: string[] = [];
  const git: GitProvider = {
    pull: async () => ({ before: "a", after: "b" }),
    sync: async (dir, src) => {
      syncs.push(`${src.branch}`);
      await mkdir(dir, { recursive: true });
      await writeFile(join(dir, "Dockerfile"), "FROM scratch\n");
      await mkdir(join(dir, ".git"), { recursive: true });
      return { before: "", after: "c0ffee00", title: "t" };
    },
    head: async () => "c0ffee00",
  };
  const ctx = buildCtx({
    cfg: { dataDir, host: "127.0.0.1", port: 0, dev: true },
    engine,
    platform: detectPlatform(),
    box: await SecretBox.fromKey(SecretBox.newKey()),
    dbPath: ":memory:",
    fetch: async (u) => routes(u),
    git,
    deployService: (store, eng) => new DeployService(store, eng, { git, runShell: async () => {}, sleep: async () => {}, deploy: { healthPollMs: 1, stableMs: 1, healthTimeoutMs: 1000 } }),
  });
  const p = ctx.store.createProject({ name: "shop", workdir: join(dataDir, "shop"), configFiles: [], adopted: false, services: [] });
  const env = ctx.store.listEnvironments(p.id)[0]!;
  const s = ctx.store.createService({ projectId: p.id, environmentId: env.id, name: "web", deployable: true, spec: { kind: "app", source: "git", repo: "https://github.com/festus/pava.git", branch: "main", github: true, port: 3000 } as any });
  const run = (state: "running" | "exited" = "running") =>
    (engine as any).containers.set("shop-web", { id: "c1", name: "shop-web", image: "x", imageId: "i", state, health: "none", startedAt: 1, labels: { [LABEL.project]: "shop", [LABEL.service]: "web" }, ports: [] });
  return { ctx, engine, p, s, dataDir, syncs, run };
}

describe("cron", () => {
  const at = (s: string) => new Date(s).getTime();
  test("parses lists, ranges and steps; refuses nonsense", () => {
    expect(parseCron("*/15 * * * *")).not.toBeNull();
    expect(parseCron("0 3 * * 1-5")).not.toBeNull();
    expect(parseCron("0 0 1,15 * *")).not.toBeNull();
    for (const bad of ["", "* * * *", "61 * * * *", "* 25 * * *", "a b c d e", "*/0 * * * *", "5-1 * * * *"]) expect(parseCron(bad)).toBeNull();
  });
  test("finds the next run", () => {
    const from = new Date(2026, 0, 5, 10, 7).getTime(); // a Monday
    expect(new Date(nextCron("*/15 * * * *", from)!).getMinutes()).toBe(15);
    const d = new Date(nextCron("30 3 * * *", from)!);
    expect([d.getDate(), d.getHours(), d.getMinutes()]).toEqual([6, 3, 30]);
    const w = new Date(nextCron("0 9 * * 6", from)!); // Saturday
    expect([w.getDay(), w.getHours()]).toEqual([6, 9]);
    expect(nextCron("junk", from)).toBeNull();
    expect(at("2026-01-01")).toBeGreaterThan(0);
  });
});

describe("schedules", () => {
  test("rejects bad input, runs a command in the container and keeps the output", async () => {
    const { ctx, engine, s, run } = await boot();
    expect(() => ctx.schedules.save({ serviceId: s.id, name: "x", cron: "nope", command: "ls", enabled: true })).toThrow();
    expect(() => ctx.schedules.save({ serviceId: s.id, name: "x", cron: "* * * * *", command: "  ", enabled: true })).toThrow();
    const sch = ctx.schedules.save({ serviceId: s.id, name: "Nightly", cron: "0 3 * * *", command: "node cleanup.js", enabled: true });
    expect(sch.nextRun).toBeGreaterThan(Date.now());
    const failed = await ctx.schedules.run(sch.id); // nothing running yet
    expect(failed.status).toBe("failed");
    run();
    engine.execOutput = "cleaned 4 files\n";
    const ok = await ctx.schedules.run(sch.id);
    expect(ok).toMatchObject({ status: "ok", output: "cleaned 4 files\n" });
    expect(engine.execs.at(-1)).toEqual(["shop-web", "sh", "-c", "node cleanup.js"]);
    expect(ctx.schedules.list(s.id)[0]!.last?.status).toBe("ok");
  });
  test("tick runs what is due, once, and moves the next run forward", async () => {
    const { ctx, engine, s, run } = await boot();
    run();
    const sch = ctx.schedules.save({ serviceId: s.id, name: "n", cron: "* * * * *", command: "true", enabled: true });
    ctx.store.db.query("UPDATE schedules SET next_run=? WHERE id=?").run(Date.now() - 1000, sch.id);
    await ctx.schedules.tick();
    expect(engine.execs).toHaveLength(1);
    expect(ctx.schedules.get(sch.id)!.nextRun).toBeGreaterThan(Date.now());
    await ctx.schedules.tick();
    expect(engine.execs).toHaveLength(1);
  });
  test("a command that fails is recorded as failed", async () => {
    const { ctx, engine, s, run } = await boot();
    run();
    engine.failExec = "exit 2";
    const sch = ctx.schedules.save({ serviceId: s.id, name: "n", cron: "* * * * *", command: "false", enabled: true });
    expect((await ctx.schedules.run(sch.id)).status).toBe("failed");
  });
});

describe("patches", () => {
  test("paths stay inside the repository", () => {
    expect(cleanPatchPath("config/app.conf")).toBe("config/app.conf");
    expect(cleanPatchPath("./Dockerfile")).toBe("Dockerfile");
    for (const bad of ["../x", "a/../../x", "/etc/passwd", "C:\\x", ".git/config", ".GIT/hooks/x", "", "."]) expect(() => cleanPatchPath(bad)).toThrow();
  });
  test("applied to the fresh checkout on every deploy", async () => {
    const { ctx, p, s, dataDir } = await boot((u) => (u.endsWith("/user") ? json({ login: "f" }) : json({}, 404)));
    await ctx.github.connectWithToken("github_pat_" + "a".repeat(40));
    ctx.patches.save({ serviceId: s.id, path: "Dockerfile", kind: "replace", content: "FROM alpine\n", enabled: true });
    ctx.patches.save({ serviceId: s.id, path: "docs/big.md", kind: "delete", content: "", enabled: true });
    ctx.patches.save({ serviceId: s.id, path: "off.txt", kind: "replace", content: "no", enabled: false });
    expect(() => ctx.patches.save({ serviceId: s.id, path: "Dockerfile", kind: "replace", content: "x", enabled: true })).toThrow(/already patches/);
    ctx.deploys.start(p, { kind: "deploy", services: ["web"] });
    await ctx.deploys.idle();
    const d = ctx.store.listDeployments(p.id)[0]!;
    expect(d.status).toBe("live");
    const dir = join(p.workdir, "web");
    expect(await readFile(join(dir, "Dockerfile"), "utf8")).toBe("FROM alpine\n");
    expect(existsSync(join(dir, "off.txt"))).toBe(false);
    expect(ctx.store.getLog(d.id).map((l: any) => l.line).join("\n")).toContain("patch: replaced Dockerfile");
    expect(dataDir).toBeTruthy();
  });
});

describe("volume backups", () => {
  test("backs up a mounted volume, refuses others, prunes and restores", async () => {
    const { ctx, engine, s, run } = await boot();
    run();
    engine.volumeMap.set("shop-web", ["shop_uploads"]);
    expect(await ctx.volumeBackups.volumes(s.id)).toEqual(["shop_uploads"]);
    expect(await ctx.volumeBackups.backup(s.id, "someone_elses")).toMatchObject({ status: "failed", error: expect.stringContaining("does not use") });
    expect(engine.calls.some((c) => c.includes("someone_elses"))).toBe(false);
    await expect(ctx.volumeBackups.backup(s.id, "../x")).rejects.toThrow();
    const job = ctx.volumeBackups.save({ serviceId: s.id, volume: "shop_uploads", schedule: "manual", hour: 3, weekday: 0, keep: 2, remote: null, enabled: true });
    const first = await ctx.volumeBackups.backup(s.id, "shop_uploads", job);
    expect(first.status).toBe("ok");
    expect(existsSync(first.file!)).toBe(true);
    await Bun.sleep(5);
    await ctx.volumeBackups.backup(s.id, "shop_uploads", job);
    await Bun.sleep(5);
    await ctx.volumeBackups.backup(s.id, "shop_uploads", job);
    const files = ctx.volumeBackups.runs(s.id).filter((r) => r.status === "ok" && existsSync(r.file ?? "/nope"));
    expect(files.length).toBe(2); // keep: 2
    await ctx.volumeBackups.restore(files[0]!.id);
    expect(engine.imported.at(-1)!.volume).toBe("shop_uploads");
    expect(() => ctx.volumeBackups.save({ serviceId: s.id, volume: "bad name", schedule: "daily", hour: 3, weekday: 0, keep: 7, remote: null, enabled: true })).toThrow();
  });
});

describe("preview deployments", () => {
  const pr = (n: number, sha: string, fork = false) => ({ number: n, title: `PR ${n}`, head: { ref: `feat-${n}`, sha, repo: { full_name: fork ? "evil/pava" : "festus/pava" } } });
  test("a pull request gets its own service and address, which go when it closes", async () => {
    let open: any[] = [pr(7, "aaaa1111"), pr(8, "bbbb2222", true)];
    const { ctx, p, s, syncs } = await boot((u) => (u.endsWith("/user") ? json({ login: "f" }) : u.includes("/pulls") ? json(open) : json({}, 404)));
    await ctx.github.connectWithToken("github_pat_" + "a".repeat(40));
    expect(() => ctx.previews.save(s, { enabled: true, domain: "not a domain", limit: 3 })).toThrow();
    ctx.previews.save(s, { enabled: true, domain: "preview.example.com", limit: 3 });
    await ctx.previews.sync(ctx.store.getService(s.id)!);
    await ctx.deploys.idle();
    let kids = ctx.previews.list(ctx.store.getService(s.id)!);
    expect(kids.map((k) => k.pr)).toEqual([7]); // the fork is left out
    expect(kids[0]!.url).toBe("https://web-pr-7.preview.example.com");
    expect(syncs).toContain("feat-7");
    // same commit: no second deployment
    const n = ctx.store.listDeployments(p.id).length;
    await ctx.previews.sync(ctx.store.getService(s.id)!);
    await ctx.deploys.idle();
    expect(ctx.store.listDeployments(p.id).length).toBe(n);
    // new commit: deploys again
    open = [pr(7, "cccc3333")];
    await ctx.previews.sync(ctx.store.getService(s.id)!);
    await ctx.deploys.idle();
    expect(ctx.store.listDeployments(p.id).length).toBe(n + 1);
    // closed: gone
    open = [];
    await ctx.previews.sync(ctx.store.getService(s.id)!);
    kids = ctx.previews.list(ctx.store.getService(s.id)!);
    expect(kids).toHaveLength(0);
    expect(ctx.store.listServices(p.id).map((x) => x.name)).toEqual(["web"]);
  });
  test("only services created from GitHub can have previews", async () => {
    const { ctx, p } = await boot();
    const env = ctx.store.listEnvironments(p.id)[0]!;
    const plain = ctx.store.createService({ projectId: p.id, environmentId: env.id, name: "db", deployable: true, spec: { kind: "app", source: "git", repo: "https://example.com/x.git", branch: "main" } as any });
    expect(() => ctx.previews.save(plain, { enabled: true, domain: "p.example.com", limit: 2 })).toThrow(/GitHub/);
  });
});
