import { describe, expect, test } from "bun:test";
import { FakeEngine, SecretBox, detectPlatform } from "@circe/core";
import { buildCtx } from "../src/context.ts";
import { DeployService } from "../src/deploys.ts";

async function boot() {
  const engine = new FakeEngine();
  for (const name of ["alpha", "beta"]) {
    engine.seedProject({ projectName: name, workdir: `/srv/${name}`, files: [`/srv/${name}/compose.yaml`] }, [{ name: "api", build: true, healthcheck: true }]);
  }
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
        git: { pull: async () => ({ before: "a", after: "b" }) },
        runShell: async () => {},
        deploy: { healthTimeoutMs: 30_000, healthPollMs: 1_000, stableMs: 2_000 },
      }),
  });
  const adopt = (name: string) =>
    ctx.store.createProject({ name, workdir: `/srv/${name}`, configFiles: [`/srv/${name}/compose.yaml`], adopted: true, services: [{ name: "api", dependsOn: [], deployable: true }] });
  return { engine, ctx, a: adopt("alpha"), b: adopt("beta") };
}

const tick = () => new Promise((r) => setTimeout(r, 5));
async function until(cond: () => boolean) {
  for (let i = 0; i < 400 && !cond(); i++) await tick();
  if (!cond()) throw new Error("timed out waiting");
}

describe("build queue", () => {
  test("builds run one at a time, in order", async () => {
    const { engine, ctx, a, b } = await boot();
    let release!: () => void;
    engine.buildGate = () => new Promise<void>((r) => (release = r));
    const d1 = ctx.deploys.start(a, { kind: "deploy" });
    const d2 = ctx.deploys.start(b, { kind: "deploy" });
    await until(() => !!release);
    expect(ctx.deploys.queue().map((q) => [q.projectName, q.state, q.position])).toEqual([["alpha", "building", 0], ["beta", "queued", 1]]);
    expect(ctx.store.getDeployment(d2.id)!.status).toBe("queued");
    engine.buildGate = null;
    release();
    await ctx.deploys.idle();
    expect(ctx.store.getDeployment(d1.id)!.status).toBe("live");
    expect(ctx.store.getDeployment(d2.id)!.status).toBe("live");
    expect(ctx.deploys.queue()).toEqual([]);
  });

  test("a project cannot queue itself twice", async () => {
    const { engine, ctx, a } = await boot();
    engine.buildGate = () => new Promise<void>(() => {});
    const d = ctx.deploys.start(a, { kind: "deploy" });
    expect(() => ctx.deploys.start(a, { kind: "deploy" })).toThrow(/already/);
    ctx.deploys.cancel(d.id);
    await ctx.deploys.idle();
  });

  test("cancelling a queued deployment removes it without running it", async () => {
    const { engine, ctx, a, b } = await boot();
    let release!: () => void;
    engine.buildGate = () => new Promise<void>((r) => (release = r));
    ctx.deploys.start(a, { kind: "deploy" });
    const d2 = ctx.deploys.start(b, { kind: "deploy" });
    await until(() => !!release);
    expect(ctx.deploys.cancel(d2.id)).toEqual({ ok: true });
    const row = ctx.store.getDeployment(d2.id)!;
    expect(row.status).toBe("cancelled");
    expect(row.finishedAt).not.toBeNull();
    engine.buildGate = null;
    release();
    await ctx.deploys.idle();
    expect(engine.calls.filter((c) => c.startsWith("build"))).toHaveLength(1);
  });

  test("killing a running build leaves the live version alone and starts the next one", async () => {
    const { engine, ctx, a, b } = await boot();
    const before = (await engine.listContainers()).find((c) => c.name === "alpha-api")!.imageId;
    engine.buildGate = () => new Promise<void>(() => {}); // never finishes by itself
    const d1 = ctx.deploys.start(a, { kind: "deploy" });
    const d2 = ctx.deploys.start(b, { kind: "deploy" });
    await tick();
    await tick();
    expect(ctx.deploys.cancel(d1.id)).toEqual({ ok: true });
    engine.buildGate = null;
    await ctx.deploys.idle();
    const killed = ctx.store.getDeployment(d1.id)!;
    expect(killed.status).toBe("cancelled");
    expect((await engine.listContainers()).find((c) => c.name === "alpha-api")!.imageId).toBe(before);
    expect(ctx.store.getDeployment(d2.id)!.status).toBe("live");
  });

  test("cancelFor drops only what is asked", async () => {
    const { engine, ctx, a, b } = await boot();
    engine.buildGate = () => new Promise<void>(() => {});
    ctx.deploys.start(a, { kind: "deploy" });
    ctx.deploys.start(b, { kind: "deploy" });
    await tick();
    expect(ctx.deploys.cancelFor(b.id, "running").stopped).toBe(0); // beta is only waiting
    expect(ctx.deploys.cancelFor(b.id, "queued").stopped).toBe(1);
    expect(ctx.deploys.cancelFor(a.id, "running").stopped).toBe(1);
    await ctx.deploys.idle();
  });

  test("a deployment that is replacing containers cannot be cancelled", async () => {
    const { ctx, a } = await boot();
    const { engine } = await Promise.resolve({ engine: ctx.engine as unknown as import("@circe/core").FakeEngine });
    let release!: () => void;
    let held = false;
    engine.upGate = () => ((held = true), new Promise<void>((r) => (release = r)));
    const d = ctx.deploys.start(a, { kind: "deploy" });
    await until(() => held);
    const r = ctx.deploys.cancel(d.id);
    expect(r.ok).toBe(false);
    expect(r.reason).toContain("cannot be stopped");
    engine.upGate = null;
    release();
    await ctx.deploys.idle();
  });
});
