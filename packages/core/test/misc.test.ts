import { describe, expect, test } from "bun:test";
import {
  FakeEngine,
  SecretBox,
  discoverComposeProjects,
  parseContainer,
  parseDependsOn,
  reconcile,
  run,
  streamLines,
  type ComposeTarget,
} from "../src/index.ts";

const target: ComposeTarget = { projectName: "pava", workdir: "C:\\pava-hardware" };

describe("adoption", () => {
  test("discovers a compose project from labels and orders by dependency", async () => {
    const e = new FakeEngine();
    e.seedProject(target, [
      { name: "web", build: true, dependsOn: ["api"] },
      { name: "api", build: true, dependsOn: ["db"], healthcheck: true },
      { name: "db", healthcheck: true },
    ]);
    const found = discoverComposeProjects(await e.listContainers());
    expect(found).toHaveLength(1);
    expect(found[0]!.name).toBe("pava");
    expect(found[0]!.workdir).toBe("C:\\pava-hardware");
    expect(found[0]!.services.map((s) => s.name)).toEqual(["db", "api", "web"]);
    expect(found[0]!.services.find((s) => s.name === "db")!.hasHealthcheck).toBe(true);
  });

  test("ignores containers that were not started by compose", () => {
    const c = parseContainer({ Id: "1", Names: ["loose"], Image: "x", State: "running", Labels: {} });
    expect(discoverComposeProjects([c])).toEqual([]);
  });

  test("parses depends_on labels", () => {
    expect(parseDependsOn("db:service_healthy:false,web:service_started:true")).toEqual(["db", "web"]);
    expect(parseDependsOn(undefined)).toEqual([]);
  });

  test("parses podman ps JSON", () => {
    const c = parseContainer({
      Id: "abc",
      Names: ["pava-db"],
      Image: "docker.io/library/postgres:18",
      ImageID: "sha",
      State: "running",
      Status: "Up 15 seconds (healthy)",
      StartedAt: 1700000000,
      Labels: { "com.docker.compose.project": "pava" },
      Ports: [{ host_ip: "127.0.0.1", host_port: 5432, container_port: 5432, protocol: "tcp" }],
    });
    expect(c.name).toBe("pava-db");
    expect(c.health).toBe("healthy");
    expect(c.ports[0]!.hostPort).toBe(5432);
  });
});

describe("reconciler", () => {
  const desired = (state: "running" | "stopped" = "running") => [
    {
      target,
      desired: state,
      services: [
        { name: "db", desired: "running" as const },
        { name: "api", desired: "running" as const },
        { name: "web", desired: "running" as const },
      ],
    },
  ];
  const seed = (e: FakeEngine) =>
    e.seedProject(target, [{ name: "db", healthcheck: true }, { name: "api", dependsOn: ["db"] }, { name: "web", dependsOn: ["api"] }]);

  test("starts stopped containers in dependency order", async () => {
    const e = new FakeEngine();
    seed(e);
    for (const n of ["pava-db", "pava-api", "pava-web"]) e.setState(n, "exited");
    const r = await reconcile(e, desired());
    expect(r.errors).toEqual([]);
    const starts = e.calls.filter((c) => c.startsWith("start"));
    expect(starts).toEqual(["start pava-db", "start pava-api", "start pava-web"]);
  });

  test("does nothing when everything runs", async () => {
    const e = new FakeEngine();
    seed(e);
    const r = await reconcile(e, desired());
    expect(r.actions).toEqual([]);
    expect(e.calls).toEqual([]);
  });

  test("waits for the engine and reports failure if it never comes up", async () => {
    const e = new FakeEngine();
    e.isReady = false;
    let ensured = 0;
    const r = await reconcile(e, desired(), {
      engineTimeoutMs: 3,
      pollMs: 1,
      sleep: async () => {},
      ensureEngine: async () => void ensured++,
    });
    expect(r.engineReady).toBe(false);
    expect(ensured).toBe(1);
  });

  test("brings the engine up via ensureEngine", async () => {
    const e = new FakeEngine();
    seed(e);
    e.isReady = false;
    const r = await reconcile(e, desired(), {
      sleep: async () => {},
      ensureEngine: async () => void (e.isReady = true),
    });
    expect(r.engineReady).toBe(true);
  });

  test("stops projects marked stopped", async () => {
    const e = new FakeEngine();
    seed(e);
    await reconcile(e, desired("stopped"));
    expect((await e.listContainers()).every((c) => c.state === "exited")).toBe(true);
  });
});

describe("secrets", () => {
  test("round-trips and rejects tampering", async () => {
    const box = await SecretBox.fromKey(SecretBox.newKey());
    const t = await box.seal("hunter2");
    expect(t.startsWith("v1.")).toBe(true);
    expect(t).not.toContain("hunter2");
    expect(await box.open(t)).toBe("hunter2");
    const other = await SecretBox.fromKey(SecretBox.newKey());
    await expect(other.open(t)).rejects.toThrow();
    const bad = t.slice(0, -4) + "AAAA";
    await expect(box.open(bad)).rejects.toThrow();
  });

  test("same plaintext seals to different tokens", async () => {
    const box = await SecretBox.fromKey(SecretBox.newKey());
    expect(await box.seal("x")).not.toBe(await box.seal("x"));
  });
});

describe("process helpers", () => {
  test("run captures output and exit code", async () => {
    const r = await run("sh", ["-c", "echo hi; echo err 1>&2; exit 3"]);
    expect(r.code).toBe(3);
    expect(r.stdout.trim()).toBe("hi");
    expect(r.stderr.trim()).toBe("err");
  });

  test("run reports a missing binary instead of throwing", async () => {
    const r = await run("definitely-not-a-real-binary-xyz", []);
    expect(r.code).toBe(127);
  });

  test("streamLines yields lines and stops on abort", async () => {
    const ac = new AbortController();
    const got: string[] = [];
    for await (const l of streamLines("sh", ["-c", "echo a; echo b; sleep 30"], { signal: ac.signal })) {
      got.push(l);
      if (got.length === 2) ac.abort();
    }
    expect(got).toEqual(["a", "b"]);
  });
});
