import { beforeEach, describe, expect, test } from "bun:test";
import {
  FakeEngine,
  ProjectLocks,
  runDeploy,
  runRollback,
  type ComposeTarget,
  type DeployDeps,
  type DeployHooks,
  type DeployStatus,
} from "../src/index.ts";

const target: ComposeTarget = { projectName: "pava", workdir: "/srv/pava" };

function setup() {
  const engine = new FakeEngine();
  engine.seedProject(target, [
    { name: "db", image: "docker.io/library/postgres:17", healthcheck: true },
    { name: "api", build: true, healthcheck: true, dependsOn: ["db"] },
    { name: "web", build: true, dependsOn: ["api"] },
  ]);
  const statuses: DeployStatus[] = [];
  const lines: string[] = [];
  const hooks: DeployHooks = { setStatus: (s) => void statuses.push(s), log: (l) => void lines.push(l) };
  let t = 0;
  const deps: DeployDeps = {
    engine,
    locks: new ProjectLocks(),
    sleep: async (ms) => void (t += ms),
    now: () => t,
  };
  return { engine, statuses, lines, hooks, deps };
}

const fast = { healthTimeoutMs: 30_000, healthPollMs: 1_000, stableMs: 3_000 };

describe("deploy pipeline", () => {
  let s: ReturnType<typeof setup>;
  beforeEach(() => {
    s = setup();
  });

  test("healthy deploy replaces containers and ends live", async () => {
    const before = (await s.engine.listContainers()).find((c) => c.name === "pava-api")!.imageId;
    const r = await runDeploy({ deployId: "d1", target, services: ["api", "web"], pull: false }, s.deps, s.hooks, fast);
    expect(r.status).toBe("live");
    expect(s.statuses).toEqual(["building", "starting", "health_check", "live"]);
    const after = (await s.engine.listContainers()).find((c) => c.name === "pava-api")!.imageId;
    expect(after).not.toBe(before);
    // db was never touched
    expect(s.engine.calls.some((c) => c.includes("db"))).toBe(false);
  });

  test("failed build leaves the running version alone", async () => {
    s.engine.failBuildFor.add("api");
    const before = await s.engine.listContainers();
    const r = await runDeploy({ deployId: "d1", target, services: ["api"], pull: false }, s.deps, s.hooks, fast);
    expect(r.status).toBe("failed");
    expect(r.error).toContain("not touched");
    expect(await s.engine.listContainers()).toEqual(before);
    expect(s.engine.calls.some((c) => c.startsWith("up"))).toBe(false);
  });

  test("unhealthy new version is rolled back to the old image", async () => {
    const old = (await s.engine.listContainers()).find((c) => c.name === "pava-api")!.imageId;
    s.engine.nextBuildHealth = "unhealthy";
    const r = await runDeploy({ deployId: "d2", target, services: ["api"], pull: false }, s.deps, s.hooks, fast);
    expect(r.status).toBe("rolled_back");
    expect(s.statuses.at(-1)).toBe("rolled_back");
    const now = (await s.engine.listContainers()).find((c) => c.name === "pava-api")!;
    expect(now.imageId).toBe(old);
    expect(now.health).toBe("healthy");
  });

  test("service without healthcheck that crash-loops is rolled back", async () => {
    s.engine.nextBuildHealth = "unhealthy";
    const r = await runDeploy({ deployId: "d3", target, services: ["web"], pull: false }, s.deps, s.hooks, fast);
    expect(r.status).toBe("rolled_back");
    expect(r.error).toContain("restarting");
  });

  test("failed backup aborts before anything is touched", async () => {
    s.deps.backup = async () => {
      throw new Error("disk full");
    };
    const r = await runDeploy({ deployId: "d4", target, services: ["api"], pull: false }, s.deps, s.hooks, fast);
    expect(r.status).toBe("failed");
    expect(r.error).toContain("disk full");
    expect(s.engine.calls).toEqual([]);
  });

  test("a second deploy of the same project is refused while one runs", async () => {
    s.deps.locks.tryAcquire("pava");
    const r = await runDeploy({ deployId: "d5", target, services: ["api"], pull: false }, s.deps, s.hooks, fast);
    expect(r.status).toBe("failed");
    expect(r.error).toContain("another deployment is running");
  });

  test("lock is released after a failure", async () => {
    s.engine.failBuildFor.add("api");
    await runDeploy({ deployId: "d6", target, services: ["api"], pull: false }, s.deps, s.hooks, fast);
    expect(s.deps.locks.isHeld("pava")).toBe(false);
  });

  test("manual rollback returns to an earlier deployment without rebuilding", async () => {
    const v0 = (await s.engine.listContainers()).find((c) => c.name === "pava-api")!.imageId;
    await runDeploy({ deployId: "d7", target, services: ["api"], pull: false }, s.deps, s.hooks, fast);
    const v1 = (await s.engine.listContainers()).find((c) => c.name === "pava-api")!.imageId;
    await runDeploy({ deployId: "d8", target, services: ["api"], pull: false }, s.deps, s.hooks, fast);
    expect((await s.engine.listContainers()).find((c) => c.name === "pava-api")!.imageId).not.toBe(v1);

    s.engine.calls.length = 0;
    const r = await runRollback({ deployId: "r1", target, services: ["api"], targetDeployId: "d7" }, s.deps, s.hooks, fast);
    expect(r.status).toBe("live");
    expect((await s.engine.listContainers()).find((c) => c.name === "pava-api")!.imageId).toBe(v1);
    expect(s.engine.calls.some((c) => c.startsWith("build"))).toBe(false);
    expect(v0).not.toBe(v1);
  });

  test("rollback still finds images tagged before the rename", async () => {
    const before = (await s.engine.listContainers()).find((c) => c.name === "pava-api")!.imageId;
    await s.engine.tagImage(before, "reploy/pava-api:old1");
    await runDeploy({ deployId: "d9", target, services: ["api"], pull: false }, s.deps, s.hooks, fast);
    const r = await runRollback({ deployId: "r3", target, services: ["api"], targetDeployId: "old1" }, s.deps, s.hooks, fast);
    expect(r.status).toBe("live");
    expect((await s.engine.listContainers()).find((c) => c.name === "pava-api")!.imageId).toBe(before);
  });

  test("rollback to a pruned deployment is refused", async () => {
    const r = await runRollback({ deployId: "r2", target, services: ["api"], targetDeployId: "dnope" }, s.deps, s.hooks, fast);
    expect(r.status).toBe("failed");
    expect(r.error).toContain("no longer available");
  });

  test("retention keeps only the newest images", async () => {
    for (let i = 0; i < 6; i++) {
      await runDeploy({ deployId: `dr${i}`, target, services: ["api"], pull: false }, s.deps, s.hooks, { ...fast, retention: 2 });
    }
    const entries = await s.engine.listImages("circe/pava-api");
    const ids = new Set(entries.map((e) => e.id));
    expect(ids.size).toBeLessThanOrEqual(2);
    // the live image is always kept
    const live = (await s.engine.listContainers()).find((c) => c.name === "pava-api")!.imageId;
    expect(ids.has(live)).toBe(true);
  });
});
