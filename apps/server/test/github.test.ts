import { describe, expect, test } from "bun:test";
import { FakeEngine, SecretBox, detectPlatform, gitEnv, type GitProvider } from "@circe/core";
import { inQuietHours } from "../src/autodeploy.ts";
import { createApp } from "../src/app.ts";
import { buildCtx } from "../src/context.ts";
import { DeployService } from "../src/deploys.ts";
import { GitHub } from "../src/github.ts";

const json = (o: unknown, status = 200) => new Response(JSON.stringify(o), { status, headers: { "content-type": "application/json" } });

async function boot(routes: (url: string, init?: RequestInit) => Response | Promise<Response>, git?: Partial<GitProvider>) {
  const engine = new FakeEngine();
  const calls: string[] = [];
  const gitProvider: GitProvider = {
    pull: async () => ({ before: "a", after: "b" }),
    sync: async (_d, src) => (calls.push(`sync ${src.url} token=${src.token ?? "none"}`), { before: "", after: "c0ffee00", title: "t" }),
    head: async () => "c0ffee00",
    ...git,
  };
  const ctx = buildCtx({
    cfg: { dataDir: "/tmp/unused", host: "127.0.0.1", port: 0, dev: true },
    engine,
    platform: detectPlatform(),
    box: await SecretBox.fromKey(SecretBox.newKey()),
    dbPath: ":memory:",
    fetch: async (u, i) => routes(u, i),
    git: gitProvider,
    deployService: (store, eng) => new DeployService(store, eng, { git: gitProvider, runShell: async () => {}, sleep: async () => {}, deploy: { healthPollMs: 1, stableMs: 1, healthTimeoutMs: 1000 } }),
  });
  return { ctx, calls, engine };
}

describe("GitHub sign-in", () => {
  test("device flow: code, pending, then connected", async () => {
    let polls = 0;
    const { ctx } = await boot((url) => {
      if (url.endsWith("/login/device/code")) return json({ device_code: "dc", user_code: "ABCD-1234", verification_uri: "https://github.com/login/device", expires_in: 900, interval: 1 });
      if (url.endsWith("/login/oauth/access_token")) return ++polls < 2 ? json({ error: "authorization_pending" }) : json({ access_token: "gho_" + "x".repeat(30) });
      if (url.endsWith("/user")) return json({ login: "festus" });
      return json({}, 404);
    });
    await expect(ctx.github.startDevice()).rejects.toThrow(/client ID/);
    ctx.github.setClientId("Ov23liABCDEFGHIJKLMN");
    const start = await ctx.github.startDevice();
    expect(start.userCode).toBe("ABCD-1234");
    expect((await ctx.github.pollDevice()).status).toBe("pending");
    await new Promise((r) => setTimeout(r, 1100));
    expect(await ctx.github.pollDevice()).toEqual({ status: "ok", login: "festus" });
    expect(ctx.github.settings()).toMatchObject({ connected: true, login: "festus" });
    expect(await ctx.github.token()).toStartWith("gho_");
    // the stored value is sealed, not the token itself
    expect(ctx.store.getSetting("gh.token")).not.toContain("gho_");
    ctx.github.disconnect();
    expect(ctx.github.settings().connected).toBe(false);
  });

  test("a pasted token is checked against GitHub before it is kept", async () => {
    const { ctx } = await boot((url) => (url.endsWith("/user") ? json({ message: "Bad credentials" }, 401) : json({}, 404)));
    await expect(ctx.github.connectWithToken("not a token")).rejects.toThrow(/does not look/);
    await expect(ctx.github.connectWithToken("ghp_" + "a".repeat(36))).rejects.toThrow(/rejected/);
    expect(ctx.github.settings().connected).toBe(false);
  });

  test("lists repositories and filters them", async () => {
    const { ctx } = await boot((url) => {
      if (url.endsWith("/user")) return json({ login: "festus" });
      if (url.includes("/user/repos")) return json([{ full_name: "festus/pava", private: true, default_branch: "main", clone_url: "https://github.com/festus/pava.git" }, { full_name: "festus/blog", private: false, default_branch: "trunk", clone_url: "x" }]);
      if (url.includes("/branches")) return json([{ name: "main" }, { name: "dev" }]);
      return json({}, 404);
    });
    await ctx.github.connectWithToken("github_pat_" + "a".repeat(40));
    expect((await ctx.github.repos()).map((r) => r.fullName)).toEqual(["festus/pava", "festus/blog"]);
    expect((await ctx.github.repos("PAV")).map((r) => r.fullName)).toEqual(["festus/pava"]);
    expect(await ctx.github.branches("festus/pava")).toEqual(["main", "dev"]);
    await expect(ctx.github.branches("../etc")).rejects.toThrow();
  });
});

describe("deploying from GitHub", () => {
  test("token goes to git as a header, not into the URL", () => {
    const env = gitEnv({ token: "tok" });
    expect(env.GIT_CONFIG_KEY_0).toBe("http.https://github.com/.extraheader");
    expect(env.GIT_CONFIG_VALUE_0).toBe(`AUTHORIZATION: basic ${Buffer.from("x-access-token:tok").toString("base64")}`);
    expect(gitEnv({}).GIT_CONFIG_COUNT).toBeUndefined();
  });

  test("a service created from a repository clones with the stored token", async () => {
    const { ctx, calls } = await boot((url) => (url.endsWith("/user") ? json({ login: "festus" }) : json({}, 404)));
    await ctx.github.connectWithToken("github_pat_" + "b".repeat(40));
    const app = createApp(ctx);
    let cookie = "";
    const req = async (path: string, body?: unknown) => {
      const res = await app.request(path, { method: body !== undefined ? "POST" : "GET", headers: { "content-type": "application/json", host: "localhost", ...(cookie ? { cookie } : {}) }, body: body !== undefined ? JSON.stringify(body) : undefined });
      const sc = res.headers.get("set-cookie");
      if (sc) cookie = sc.split(";")[0]!;
      return res;
    };
    await req("/api/auth/setup", { username: "admin", password: "correct horse battery" });
    const p = ctx.store.createProject({ name: "shop", workdir: "/tmp/shop", configFiles: [], adopted: false, services: [] });
    const r = await req(`/api/projects/${p.id}/services`, { name: "web", type: "app", source: "github", repo: "festus/pava", branch: "main" });
    expect(r.status).toBe(200);
    const s = ctx.store.listServices(p.id)[0]!;
    expect(s.spec).toMatchObject({ source: "git", github: true, repo: "https://github.com/festus/pava.git" });
    expect((await req(`/api/projects/${p.id}/services`, { name: "bad", type: "app", source: "github", repo: "../x" })).status).toBe(400);
    ctx.deploys.start(p, { kind: "deploy", services: ["web"] });
    await ctx.deploys.idle();
    expect(calls[0]).toContain("token=github_pat_");
    expect(calls[0]).toContain("https://github.com/festus/pava.git");
  });
});

describe("automatic deploys", () => {
  test("quiet hours, including across midnight", () => {
    expect(inQuietHours("8-18", 9)).toBe(true);
    expect(inQuietHours("8-18", 18)).toBe(false);
    expect(inQuietHours("22-6", 23)).toBe(true);
    expect(inQuietHours("22-6", 3)).toBe(true);
    expect(inQuietHours("22-6", 12)).toBe(false);
    expect(inQuietHours("", 12)).toBe(false);
    expect(inQuietHours("junk", 12)).toBe(false);
  });

  test("a new commit on the branch starts one deployment, once", async () => {
    let head = "aaaaaaaa";
    const { ctx } = await boot(() => json({}, 404), { head: async () => head });
    const p = ctx.store.createProject({ name: "shop", workdir: "/tmp/shop", configFiles: [], adopted: false, services: [] });
    const env = ctx.store.listEnvironments(p.id)[0]!;
    const s = ctx.store.createService({ projectId: p.id, environmentId: env.id, name: "web", deployable: true, spec: { kind: "app", source: "git", repo: "https://example.com/x.git", branch: "main" } });
    ctx.store.updateService(s.id, { autodeploy: true });

    expect((await ctx.autodeploy.check())[0]!.outcome).toBe("baseline"); // first look: nothing deployed by surprise
    expect((await ctx.autodeploy.check())[0]!.outcome).toBe("unchanged");
    head = "bbbbbbbb";
    const r = (await ctx.autodeploy.check())[0]!;
    expect(r.outcome).toBe("deployed");
    await ctx.deploys.idle();
    expect((await ctx.autodeploy.check())[0]!.outcome).toBe("unchanged"); // same commit: no second deployment
    expect(ctx.store.listDeployments(p.id)).toHaveLength(1);
  });

  test("quiet hours hold a deploy back until they end", async () => {
    let head = "aaaaaaaa";
    const { ctx } = await boot(() => json({}, 404), { head: async () => head });
    const p = ctx.store.createProject({ name: "shop", workdir: "/tmp/shop", configFiles: [], adopted: false, services: [] });
    const env = ctx.store.listEnvironments(p.id)[0]!;
    const s = ctx.store.createService({ projectId: p.id, environmentId: env.id, name: "web", deployable: true, spec: { kind: "app", source: "git", repo: "https://example.com/x.git", branch: "main" } });
    ctx.store.updateService(s.id, { autodeploy: true });
    await ctx.autodeploy.check();
    head = "bbbbbbbb";
    ctx.autodeploy.setQuietHours(`0-24`.replace("24", "23")); // 0-23: only 23:00 is open
    const hour = new Date().getHours();
    const r = (await ctx.autodeploy.check())[0]!;
    expect(r.outcome).toBe(hour < 23 ? "quiet" : "deployed");
    await ctx.deploys.idle();
  });
});

describe("GitHub browser sign-in", () => {
  test("sends you to GitHub, takes the code back, and refuses a made-up or reused state", async () => {
    const calls: { url: string; body?: any }[] = [];
    const { ctx } = await boot(async (url, init) => {
      calls.push({ url, body: init?.body ? JSON.parse(String(init.body)) : undefined });
      if (url.endsWith("/login/oauth/access_token")) return json({ access_token: "gho_" + "a".repeat(36) });
      if (url.endsWith("/user")) return json({ login: "festus" });
      return json({}, 404);
    });
    expect(() => ctx.github.authorizeUrl("http://127.0.0.1:7420/api/github/callback")).toThrow(/secret/);
    ctx.github.setClientId("Ov23liABCDEFGHIJKLMN");
    await ctx.github.setClientSecret("s".repeat(40));
    expect(ctx.github.settings().hasSecret).toBe(true);
    const cb = GitHub.callback("http://127.0.0.1:7420");
    const u = new URL(ctx.github.authorizeUrl(cb));
    expect(u.origin + u.pathname).toBe("https://github.com/login/oauth/authorize");
    expect(u.searchParams.get("redirect_uri")).toBe(cb);
    const state = u.searchParams.get("state")!;
    await expect(ctx.github.finishWeb("code1", "forged", cb)).rejects.toThrow(/old|not started/);
    expect(await ctx.github.finishWeb("code1", state, cb)).toBe("festus");
    expect(calls.find((c) => c.url.endsWith("access_token"))!.body).toMatchObject({ code: "code1", client_secret: "s".repeat(40), redirect_uri: cb });
    expect(ctx.github.settings()).toMatchObject({ connected: true, login: "festus" });
    await expect(ctx.github.finishWeb("code1", state, cb)).rejects.toThrow(); // single use
  });
});
