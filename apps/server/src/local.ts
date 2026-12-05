/**
 * Localhost-only control channel between the running server and its helpers (the tray icon, a second `circe.exe`
 * launch, `circe quit`, the installer). A per-run random token is written to <dataDir>/run.json, which only the
 * signed-in user can read; without that token every /api/_local route answers 404.
 */
import { randomBytes } from "node:crypto";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Context, Hono } from "hono";
import type { Ctx } from "./context.ts";

export interface LocalControl {
  token: string;
  /** Show the app window, optionally at a hash route such as "#/setup". */
  open(hash?: string): Promise<void>;
  quit(): void;
}

export interface RunInfo {
  pid: number;
  port: number;
  token: string;
}

let control: LocalControl | null = null;

export const setLocalControl = (c: LocalControl | null) => void (control = c);
export const newToken = () => randomBytes(24).toString("hex");

const runFile = (dataDir: string) => join(dataDir, "run.json");

export function writeRunInfo(dataDir: string, info: RunInfo) {
  mkdirSync(dataDir, { recursive: true });
  writeFileSync(runFile(dataDir), JSON.stringify(info), { mode: 0o600 });
}

export function readRunInfo(dataDir: string): RunInfo | null {
  try {
    const j = JSON.parse(readFileSync(runFile(dataDir), "utf8")) as RunInfo;
    return j && typeof j.port === "number" && typeof j.token === "string" ? j : null;
  } catch {
    return null;
  }
}

export const clearRunInfo = (dataDir: string) => rmSync(runFile(dataDir), { force: true });

/** Call a running instance. Returns the parsed JSON, or null when it is not reachable. */
export async function callLocal(info: RunInfo, path: string, body?: unknown, fetcher: typeof fetch = fetch): Promise<any | null> {
  try {
    const res = await fetcher(`http://127.0.0.1:${info.port}/api/_local/${path}`, {
      method: body === undefined ? "GET" : "POST",
      headers: { "x-circe-local": info.token, "content-type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(5000),
    });
    return res.ok ? await res.json().catch(() => ({})) : null;
  } catch {
    return null;
  }
}

/** Is a Circe server answering on this port? */
export async function isRunning(port: number, fetcher: typeof fetch = fetch): Promise<boolean> {
  try {
    const res = await fetcher(`http://127.0.0.1:${port}/api/ping`, { signal: AbortSignal.timeout(1500) });
    const j = (await res.json()) as { ok?: boolean };
    return res.ok && !!j.ok;
  } catch {
    return false;
  }
}

export function registerLocal(app: Hono<any>, ctx: Ctx) {
  app.use("/api/_local/*", async (c, next) => {
    if (!control || c.req.header("x-circe-local") !== control.token) return c.json({ error: "not found" }, 404);
    await next();
  });
  const body = (c: Context) => c.req.json().catch(() => ({})) as Promise<Record<string, any>>;

  app.get("/api/_local/ping", (c) => c.json({ ok: true }));

  app.post("/api/_local/open", async (c) => {
    const b = await body(c);
    await control!.open(typeof b.hash === "string" && b.hash.startsWith("#/") ? b.hash : undefined);
    return c.json({ ok: true });
  });

  app.post("/api/_local/quit", (c) => {
    setTimeout(() => control?.quit(), 150);
    return c.json({ ok: true });
  });

  app.get("/api/_local/autostart", async (c) => c.json({ enabled: await ctx.platform.autostartRegistered() }));

  app.post("/api/_local/autostart", async (c) => {
    const b = await body(c);
    try {
      if (b.enabled) {
        const { guiExeFor } = await import("@circe/core");
        await ctx.platform.registerAutostart(guiExeFor(process.execPath), ["--background"]);
      } else await ctx.platform.unregisterAutostart();
      return c.json({ enabled: await ctx.platform.autostartRegistered() });
    } catch (e) {
      return c.json({ error: (e as Error).message }, 500);
    }
  });
}
