import type { Context, Hono } from "hono";
import type { Ctx } from "./context.ts";
import { GitHub, REPO_NAME } from "./github.ts";

/** GitHub connection, repository lookups and the automatic deploy check. All need a session. */
export function registerGithub(app: Hono<any>, ctx: Ctx) {
  const who = (c: Context) => c.get("user") as string;
  const fail = (c: Context, e: unknown, status: 400 | 404 | 409 | 502 = 400) => c.json({ error: e instanceof Error ? e.message : String(e) }, status);
  const body = (c: Context) => c.req.json().catch(() => ({})) as Promise<Record<string, any>>;

  app.get("/api/github", (c) => c.json({ ...ctx.github.settings(), quietHours: ctx.autodeploy.quietHours() }));

  app.post("/api/github/client-id", async (c) => {
    const b = await body(c);
    try {
      ctx.github.setClientId(String(b.clientId ?? ""));
      await ctx.github.setClientSecret(String(b.clientSecret ?? ""));
    } catch (e) {
      return fail(c, e);
    }
    ctx.store.audit(who(c), "github.client-id");
    return c.json({ ok: true });
  });

  // Sign in through the browser: Circe sends you to GitHub, GitHub sends you back here.
  const origin = (c: Context) => new URL(c.req.url).origin;
  app.get("/api/github/authorize", (c) => {
    try {
      return c.redirect(ctx.github.authorizeUrl(GitHub.callback(origin(c))));
    } catch (e) {
      return c.redirect(`/?gh_error=${encodeURIComponent((e as Error).message)}#/github`);
    }
  });
  app.get("/api/github/callback", async (c) => {
    const back = (q = "") => c.redirect(`/${q}#/github`);
    const denied = c.req.query("error_description") ?? c.req.query("error");
    if (denied) return back(`?gh_error=${encodeURIComponent(denied)}`);
    try {
      const login = await ctx.github.finishWeb(c.req.query("code") ?? "", c.req.query("state") ?? "", GitHub.callback(origin(c)));
      ctx.store.audit(who(c), "github.connect", `${login} (browser)`);
      return back();
    } catch (e) {
      return back(`?gh_error=${encodeURIComponent((e as Error).message)}`);
    }
  });

  app.post("/api/github/device/start", async (c) => {
    try {
      return c.json(await ctx.github.startDevice());
    } catch (e) {
      return fail(c, e, 502);
    }
  });

  app.post("/api/github/device/poll", async (c) => {
    try {
      const r = await ctx.github.pollDevice();
      if (r.status === "ok") ctx.store.audit(who(c), "github.connect", r.login);
      return c.json(r);
    } catch (e) {
      return fail(c, e, 502);
    }
  });

  app.post("/api/github/token", async (c) => {
    const b = await body(c);
    try {
      const login = await ctx.github.connectWithToken(String(b.token ?? ""));
      ctx.store.audit(who(c), "github.connect", `${login} (token)`);
      return c.json({ login });
    } catch (e) {
      return fail(c, e);
    }
  });

  app.delete("/api/github", (c) => {
    ctx.github.disconnect();
    ctx.store.audit(who(c), "github.disconnect");
    return c.json({ ok: true });
  });

  app.get("/api/github/repos", async (c) => {
    try {
      return c.json(await ctx.github.repos(c.req.query("q") ?? ""));
    } catch (e) {
      return fail(c, e, 502);
    }
  });

  app.get("/api/github/branches", async (c) => {
    const repo = c.req.query("repo") ?? "";
    if (!REPO_NAME.test(repo)) return fail(c, "that is not a repository name like owner/app");
    try {
      return c.json(await ctx.github.branches(repo));
    } catch (e) {
      return fail(c, e, 502);
    }
  });

  app.post("/api/autodeploy/quiet", async (c) => {
    const b = await body(c);
    try {
      ctx.autodeploy.setQuietHours(String(b.quietHours ?? "").trim());
    } catch (e) {
      return fail(c, e);
    }
    ctx.store.audit(who(c), "autodeploy.quiet", String(b.quietHours ?? ""));
    return c.json({ ok: true });
  });

  app.post("/api/autodeploy/check", async (c) => {
    const r = await ctx.autodeploy.check();
    await ctx.previews.syncAll().catch(() => {});
    return c.json(r);
  });
}
