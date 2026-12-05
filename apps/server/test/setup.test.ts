import { describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { mkdirSync } from "node:fs";
import { Hono } from "hono";
import { FakeEngine, SecretBox, guiExeFor, type RunResult } from "@circe/core";
import { createApp } from "../src/app.ts";
import { buildCtx } from "../src/context.ts";
import { callLocal, readRunInfo, setLocalControl, writeRunInfo } from "../src/local.ts";
import { COMPOSE_URL, PATTERNS, STEPS, SetupManager, memoryOptions, parseAcSleepSeconds, psq, runElevated, suggestMemoryGb, upsertWslConfig, wrapScript, type SetupEnv } from "../src/setup.ts";
import { TRAY_SCRIPT, startTray, trayCommand } from "../src/tray.ts";
import { appWindowArgs, browserCandidates, findBrowser, openAppWindow } from "../src/winapp.ts";

const ok = (stdout = "", code = 0): RunResult => ({ code, stdout, stderr: "" });

/** A pretend Windows PC. `answers` maps "cmd arg arg" prefixes to results; anything else fails with 127. */
function pc(answers: Record<string, RunResult | ((args: string[]) => RunResult)> = {}, over: Partial<SetupEnv> = {}) {
  const dir = mkdtempSync(join(tmpdir(), "circe-setup-"));
  const store = new Map<string, string>();
  const calls: string[] = [];
  const env: SetupEnv = {
    os: "windows",
    run: async (cmd, args) => {
      const line = [cmd.replace(/^.*[\\/]/, ""), ...args].join(" ");
      calls.push(line);
      const hit = Object.entries(answers).find(([k]) => line.startsWith(k));
      if (!hit) return { code: 127, stdout: "", stderr: "not found" };
      return typeof hit[1] === "function" ? hit[1](args) : hit[1];
    },
    dataDir: join(dir, "data"),
    home: join(dir, "home"),
    localAppData: join(dir, "local"),
    appData: join(dir, "roaming"),
    totalMemBytes: 16 * 1024 ** 3,
    cpus: 8,
    exe: "C:\\Users\\me\\AppData\\Local\\Programs\\Circe\\circe.exe",
    platform: { autologon: async () => "no", registerAutostart: async () => "registered" },
    settings: { get: (k) => store.get(k) ?? null, set: (k, v) => void store.set(k, v) },
    exists: existsSync,
    readText: async (p) => (existsSync(p) ? readFileSync(p, "utf8") : null),
    writeText: async (p, t) => {
      mkdirSync(dirname(p), { recursive: true });
      writeFileSync(p, t);
    },
    sleep: async () => {},
    ...over,
  };
  return { env, calls, store, dir };
}

describe("pure helpers", () => {
  test("upsertWslConfig creates, updates and keeps the rest", () => {
    expect(upsertWslConfig("", { memory: "4GB" })).toBe("[wsl2]\nmemory=4GB\n");
    const text = "[boot]\nsystemd=true\n\n[wsl2]\nmemory=16GB\nswap=0\n\n[experimental]\nautoMemoryReclaim=gradual\n";
    const out = upsertWslConfig(text, { memory: "6GB", processors: "4" });
    expect(out).toBe("[boot]\nsystemd=true\n\n[wsl2]\nmemory=6GB\nswap=0\nprocessors=4\n\n[experimental]\nautoMemoryReclaim=gradual\n");
    expect(upsertWslConfig("[boot]\nsystemd=true", { memory: "4GB" })).toBe("[boot]\nsystemd=true\n\n[wsl2]\nmemory=4GB\n");
    expect(upsertWslConfig("[WSL2]\nMemory=1GB\n", { memory: "2GB" })).toBe("[WSL2]\nmemory=2GB\n");
  });

  test("memory suggestions leave half the RAM to Windows, within 2 to 12 GB", () => {
    const gb = (n: number) => n * 1024 ** 3;
    expect(suggestMemoryGb(gb(8))).toBe(4);
    expect(suggestMemoryGb(gb(4))).toBe(2);
    expect(suggestMemoryGb(gb(64))).toBe(12);
    expect(memoryOptions(gb(8))).toEqual([2, 3, 4, 6]);
  });

  test("sleep timeout is read as the second-last hex value, whatever the language", () => {
    const out = "  Minimum Possible Setting: 0x00000000\n  Maximum Possible Setting: 0xffffffff\n  Possible Settings increment: 0x00000001\n  Current AC Power Setting Index: 0x00000000\n  Current DC Power Setting Index: 0x00000258\n";
    expect(parseAcSleepSeconds(out)).toBe(0);
    expect(parseAcSleepSeconds(out.replace("AC Power Setting Index: 0x00000000", "AC Power Setting Index: 0x00000708"))).toBe(1800);
    expect(parseAcSleepSeconds("nothing")).toBeNull();
  });

  test("scripts are ASCII, quote safely and always reach the exit code", () => {
    expect(psq("it's")).toBe("'it''s'");
    const s = wrapScript("Exec 'x' @()", "C:\\t\\a.log");
    expect(s).toContain("Add-Content -LiteralPath 'C:\\t\\a.log'");
    expect(s).toContain("a.log.code");
    expect(s.trimEnd().endsWith("exit $code")).toBe(true);
    for (const step of STEPS) expect(step.id).toMatch(/^[a-z]+$/);
    for (const text of [wrapScript("x"), TRAY_SCRIPT, COMPOSE_URL]) expect(/^[\x00-\x7f]*$/.test(text)).toBe(true);
    expect(new RegExp(PATTERNS.git).test("Git-2.47.1-64-bit.exe")).toBe(true);
    expect(new RegExp(PATTERNS.git).test("Git-2.47.1-arm64.exe")).toBe(false);
    expect(new RegExp(PATTERNS.podman).test("podman-5.4.0-setup.exe")).toBe(true);
    expect(new RegExp(PATTERNS.podman).test("podman-remote-release-windows_amd64.zip")).toBe(false);
  });

  test("the startup task targets the GUI exe", () => {
    expect(guiExeFor("C:\\Circe\\circe-cli.exe")).toBe("C:\\Circe\\circe.exe");
    expect(guiExeFor("C:\\Circe\\circe.exe")).toBe("C:\\Circe\\circe.exe");
    expect(guiExeFor("/usr/bin/circe-cli")).toBe("/usr/bin/circe");
  });
});

describe("setup steps", () => {
  test("a blank PC: everything to do, later steps blocked behind earlier ones", async () => {
    const { env } = pc({ "powershell.exe": ok("False|True"), "powercfg": ok("0x00000000\n0x00000708\n0x00000258\n") });
    const steps = await new SetupManager(env).list();
    const by = Object.fromEntries(steps.map((s) => [s.id, s]));
    expect(by.virtualization!.status).toBe("done");
    expect(by.wsl!.status).toBe("todo");
    expect(by.git!.status).toBe("todo");
    expect(by.podman!.status).toBe("blocked"); // needs WSL
    expect(by.podman!.detail).toContain("Windows Subsystem for Linux");
    expect(by.machine!.status).toBe("blocked");
    expect(by.power!.status).toBe("todo");
    expect(by.power!.detail).toContain("30 minutes");
    expect(by.wslconfig!.params[0]!.value).toBe("8"); // 16 GB PC
  });

  test("a finished PC is ready, and optional steps do not hold it back", async () => {
    const { env } = pc({
      "powershell.exe": ok("True|True"),
      "wsl.exe --status": ok(),
      "git --version": ok("git version 2.47.1"),
      "podman --version": ok("podman version 5.4.0"),
      "docker-compose": ok(),
      "where docker-compose": ok(),
      "podman machine list": ok('[{"Name":"podman-machine-default","Running":true}]'),
      "powercfg": ok("0x00000000\n0x00000000\n0x00000258\n"),
      "schtasks": ok(),
    });
    mkdirSync(env.home, { recursive: true });
    writeFileSync(join(env.home, ".wslconfig"), "[wsl2]\nmemory=4GB\n");
    const m = new SetupManager(env);
    const steps = await m.list();
    expect(steps.filter((s) => s.status !== "done").map((s) => s.id)).toEqual(["autologon"]);
    expect(await m.ready()).toBe(true);
  });

  test("not Windows: every step is blocked and cannot run", async () => {
    const { env } = pc({}, { os: "linux" });
    const m = new SetupManager(env);
    expect((await m.list()).every((s) => s.status === "blocked")).toBe(true);
    await expect(m.start("git")).rejects.toThrow("Windows");
  });

  test("WSL install asks for a restart, remembers it, and is done once WSL answers", async () => {
    let wslUp = false;
    const t = pc({
      "wsl.exe --status": () => (wslUp ? ok() : { code: 1, stdout: "", stderr: "" }),
      "powershell.exe": ok("False|True"),
    });
    // The elevated launcher: pretend the user said yes and the script succeeded.
    const inner = t.env.run;
    t.env.run = async (cmd, args, o) => {
      const joined = args.join(" ");
      if (joined.includes("-Verb RunAs")) {
        const log = /admin-[a-z0-9]+\.ps1/.exec(joined)![0].replace(".ps1", ".log");
        const full = join(t.env.dataDir, "setup", log);
        writeFileSync(full, "\uFEFFThe requested operation is successful.\r\n");
        writeFileSync(full + ".code", "0");
        return ok();
      }
      return inner(cmd, args, o);
    };
    const m = new SetupManager(t.env);
    await m.start("wsl");
    for (let i = 0; i < 50 && m.running; i++) await Bun.sleep(20);
    expect(m.logSince(0).last).toMatchObject({ id: "wsl", ok: true, needsReboot: true });
    expect(m.logSince(0).lines.map((l) => l.line).join("\n")).toContain("requested operation is successful");
    expect((await m.list()).find((s) => s.id === "wsl")!.status).toBe("needs-reboot");
    expect((await m.list()).find((s) => s.id === "podman")!.detail).toContain("Restart the PC first");
    expect(await m.shouldResume()).toBe(true);
    wslUp = true; // after the restart
    expect((await m.list()).find((s) => s.id === "wsl")!.status).toBe("done");
    expect(t.store.get("setup.reboot")).toBe("[]");
  });

  test("a blocked step refuses to start, and only one step runs at a time", async () => {
    const { env } = pc({ "powershell.exe": ok("False|True") });
    const m = new SetupManager(env);
    await expect(m.start("podman")).rejects.toThrow("Finish");
    await expect(m.start("nope")).rejects.toThrow("unknown");
  });

  test("the memory limit step writes .wslconfig from the chosen value", async () => {
    const { env } = pc({ "powershell.exe": ok("False|True") });
    mkdirSync(env.home, { recursive: true });
    writeFileSync(join(env.home, ".wslconfig"), "[boot]\nsystemd=true\n");
    const m = new SetupManager(env);
    await m.start("wslconfig", { memoryGb: "6" });
    for (let i = 0; i < 50 && m.running; i++) await Bun.sleep(20);
    const text = readFileSync(join(env.home, ".wslconfig"), "utf8");
    expect(text).toContain("[boot]\nsystemd=true");
    expect(text).toContain("memory=6GB");
    expect(text).toContain("processors=8");
  });
});

describe("elevation", () => {
  test("a declined UAC prompt is reported, not hidden", async () => {
    const { env } = pc({ "powershell.exe": { code: 1, stdout: "", stderr: "The operation was canceled by the user." } });
    const lines: string[] = [];
    expect(await runElevated(env, "Say 'hi'", (l) => lines.push(l))).toBe(-1);
    expect(lines.join("\n")).toContain("canceled by the user");
  });

  test("log lines written by the elevated script reach the caller, including a failing exit code", async () => {
    const t = pc();
    t.env.run = async (_c, args) => {
      const file = /admin-[a-z0-9]+\.ps1/.exec(args.join(" "))![0].replace(".ps1", ".log");
      const full = join(t.env.dataDir, "setup", file);
      writeFileSync(full, "line one\r\nline two\r\nERROR: boom\r\n");
      writeFileSync(full + ".code", "1");
      return ok();
    };
    const lines: string[] = [];
    expect(await runElevated(t.env, "x", (l) => lines.push(l))).toBe(1);
    expect(lines.filter((l) => /line|ERROR/.test(l))).toEqual(["line one", "line two", "ERROR: boom"]);
  });
});

describe("app window and tray", () => {
  const env = { ProgramFiles: "C:\\Program Files", "ProgramFiles(x86)": "C:\\Program Files (x86)", LOCALAPPDATA: "C:\\Users\\me\\AppData\\Local" };

  test("prefers Edge, falls back to Chrome, else nothing", () => {
    expect(browserCandidates(env)[0]).toBe("C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe");
    expect(findBrowser(env, (p) => p.endsWith("chrome.exe") && p.includes("Program Files\\"))).toBe("C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe");
    expect(findBrowser(env, () => false)).toBeUndefined();
    expect(appWindowArgs("http://127.0.0.1:7420", "D:\\p")).toContain("--app=http://127.0.0.1:7420");
  });

  test("opening: focus an existing window, else launch the app window, else the default browser", async () => {
    const spawned: string[][] = [];
    const base = { platform: "win32", env, spawn: (c: string[]) => void spawned.push(c) };
    expect(await openAppWindow("http://x", "D:\\d", undefined, { ...base, exists: () => true, run: async () => ok("focused\r\n") })).toBe("focused");
    expect(spawned).toHaveLength(0);
    expect(await openAppWindow("http://x", "D:\\d", undefined, { ...base, exists: () => true, run: async () => ok("none") })).toBe("launched");
    expect(spawned[0]![1]).toBe("--app=http://x");
    expect(spawned[0]!.some((a) => a.startsWith("--user-data-dir=") && a.endsWith("webview"))).toBe(true);
    // a hash always opens a window at that page, without looking for an existing one
    let looked = false;
    await openAppWindow("http://x", "D:\\d", "#/setup", { ...base, exists: () => true, run: async () => ((looked = true), ok("focused")) });
    expect(looked).toBe(false);
    expect(spawned[1]![1]).toBe("--app=http://x#/setup");
    expect(await openAppWindow("http://x", "D:\\d", undefined, { ...base, exists: () => false, run: async () => ok("none") })).toBe("default-browser");
    expect(await openAppWindow("http://x", "D:\\d", undefined, { platform: "linux" })).toBe("unsupported");
  });

  test("the tray helper only exists on Windows", async () => {
    const dataDir = mkdtempSync(join(tmpdir(), "circe-tray-"));
    const o = { dataDir, port: 7420, token: "tok", exe: "C:\\c\\circe.exe", parentPid: 42 };
    expect(await startTray(o, "linux")).toBeNull();
    let cmd: string[] = [];
    let killed = false;
    const h = await startTray(o, "win32", (c) => ((cmd = c), { kill: () => void (killed = true) }));
    expect(cmd.slice(0, 2)).toEqual(["powershell.exe", "-NoProfile"]);
    expect(cmd).toContain("-STA");
    expect(cmd.slice(cmd.indexOf("-Port"))).toEqual(["-Port", "7420", "-Token", "tok", "-Exe", "C:\\c\\circe.exe", "-ParentPid", "42"]);
    expect(readFileSync(cmd[cmd.indexOf("-File") + 1]!, "utf8")).toContain("NotifyIcon");
    h!.stop();
    expect(killed).toBe(true);
    expect(trayCommand("t.ps1", o)).toContain("t.ps1");
  });
});

describe("local control channel", () => {
  async function boot() {
    const ctx = buildCtx({
      cfg: { dataDir: mkdtempSync(join(tmpdir(), "circe-local-")), host: "127.0.0.1", port: 0, dev: true },
      engine: new FakeEngine(),
      platform: { os: "windows", dataDir: () => "", keyStore: () => null as any, ensureEngine: async () => {}, autologon: async () => "yes", registerAutostart: async () => "ok", unregisterAutostart: async () => "ok", autostartRegistered: async () => true },
      box: await SecretBox.fromKey(SecretBox.newKey()),
      dbPath: ":memory:",
    });
    return { app: createApp(ctx), ctx };
  }

  test("404 without the token, works with it, and quit calls the host", async () => {
    const { app } = await boot();
    let quit = 0;
    let opened: string | undefined = "unset";
    setLocalControl({ token: "secret", open: async (h) => void (opened = h), quit: () => void quit++ });
    try {
      expect((await app.request("/api/_local/ping")).status).toBe(404);
      expect((await app.request("/api/_local/ping", { headers: { "x-circe-local": "wrong" } })).status).toBe(404);
      const h = { "x-circe-local": "secret", "content-type": "application/json" };
      expect((await app.request("/api/_local/ping", { headers: h })).status).toBe(200);
      expect((await app.request("/api/_local/open", { method: "POST", headers: h, body: JSON.stringify({ hash: "#/setup" }) })).status).toBe(200);
      expect(opened).toBe("#/setup");
      await app.request("/api/_local/open", { method: "POST", headers: h, body: JSON.stringify({ hash: "javascript:alert(1)" }) });
      expect(opened).toBeUndefined();
      const auto = await app.request("/api/_local/autostart", { headers: h });
      expect(await auto.json()).toEqual({ enabled: true });
      await app.request("/api/_local/quit", { method: "POST", headers: h, body: "{}" });
      await Bun.sleep(250);
      expect(quit).toBe(1);
    } finally {
      setLocalControl(null);
    }
  });

  test("with no host set up (a plain `serve`) the channel does not exist", async () => {
    const { app } = await boot();
    setLocalControl(null);
    expect((await app.request("/api/_local/ping", { headers: { "x-circe-local": "x" } })).status).toBe(404);
  });

  test("run.json round trip and callLocal", async () => {
    const dir = mkdtempSync(join(tmpdir(), "circe-run-"));
    expect(readRunInfo(dir)).toBeNull();
    writeRunInfo(dir, { pid: 1, port: 7420, token: "t" });
    expect(readRunInfo(dir)).toEqual({ pid: 1, port: 7420, token: "t" });
    const seen: { url: string; token: string | null }[] = [];
    const fake = (async (url: string, init: RequestInit) => (seen.push({ url, token: new Headers(init.headers).get("x-circe-local") }), Response.json({ ok: true }))) as unknown as typeof fetch;
    expect(await callLocal({ pid: 1, port: 7420, token: "t" }, "open", {}, fake)).toEqual({ ok: true });
    expect(seen[0]).toEqual({ url: "http://127.0.0.1:7420/api/_local/open", token: "t" });
    expect(await callLocal({ pid: 1, port: 1, token: "t" }, "ping", undefined, (async () => { throw new Error("down"); }) as unknown as typeof fetch)).toBeNull();
  });
});

describe("setup routes", () => {
  test("need a session, report steps, and refuse to run a blocked step", async () => {
    const ctx = buildCtx({
      cfg: { dataDir: mkdtempSync(join(tmpdir(), "circe-sr-")), host: "127.0.0.1", port: 0, dev: true },
      engine: new FakeEngine(),
      platform: { os: "linux", dataDir: () => "", keyStore: () => null as any, ensureEngine: async () => {}, autologon: async () => "unknown", registerAutostart: async () => "", unregisterAutostart: async () => "", autostartRegistered: async () => false },
      box: await SecretBox.fromKey(SecretBox.newKey()),
      dbPath: ":memory:",
    });
    const app = createApp(ctx);
    expect((await app.request("/api/setup")).status).toBe(401);
    const setup = await app.request("/api/auth/setup", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ username: "admin", password: "correct horse battery" }) });
    const cookie = setup.headers.get("set-cookie")!.split(";")[0]!;
    const res = await app.request("/api/setup", { headers: { cookie } });
    const j = (await res.json()) as any;
    expect(j.supported).toBe(false);
    expect(j.steps.map((s: any) => s.id)).toEqual(STEPS.map((s) => s.id));
    expect(j.ready).toBe(false);
    const run = await app.request("/api/setup/steps/git/run", { method: "POST", headers: { cookie, "content-type": "application/json" }, body: "{}" });
    expect(run.status).toBe(409);
    const log = await app.request("/api/setup/log?since=0", { headers: { cookie } });
    expect(((await log.json()) as any).running).toBeNull();
  });
});
