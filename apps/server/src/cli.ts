#!/usr/bin/env bun
import { resolve } from "node:path";
import {
  LEGACY,
  PodmanEngine,
  preferExisting,
  detectPlatform,
  discoverComposeProjects,
  loadOrCreateBox,
  reconcile,
  runDoctor,
  type DesiredProject,
  type Engine,
} from "@circe/core";
import { createApp } from "./app.ts";
import { VERSION, buildCtx, type Config } from "./context.ts";
import { DeployService } from "./deploys.ts";
import { demoEngine } from "./demo.ts";
import { initLogger, log } from "./logger.ts";

const HELP = `Circe ${VERSION}: deploy and run your apps from a small control panel

  circe [serve]     Start the control panel (default)
  circe doctor      Check this PC is ready to be a server
  circe discover    List compose projects Podman is already running
  circe spike       Read-only compatibility report for this PC (paste it to your developer)
  circe install     Start Circe automatically when you sign in to Windows
  circe uninstall   Remove the startup task
  circe version

Options for serve:
  --port <n>         Port (default 7420)
  --host <addr>      Address to listen on (default 127.0.0.1, this PC only)
  --dev              Keep data in ./.circe-dev instead of the user data folder
  --fake             Use a pretend engine with demo data (no Podman needed)
  --no-reconcile     Do not start stopped projects at boot
`;

/** `CIRCE_*`, falling back to the variable name used before the rename. */
const env = (name: string) => process.env[`CIRCE_${name}`] ?? process.env[`${LEGACY.slug.toUpperCase()}_${name}`];

function parse(argv: string[]) {
  const flags = new Map<string, string | true>();
  const rest: string[] = [];
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]!;
    if (a.startsWith("--")) {
      const next = argv[i + 1];
      if (next !== undefined && !next.startsWith("--") && ["--port", "--host", "--project", "--workdir", "--container"].includes(a)) {
        flags.set(a.slice(2), next);
        i++;
      } else flags.set(a.slice(2), true);
    } else rest.push(a);
  }
  return { cmd: rest[0] ?? "serve", flags };
}

const MARK: Record<string, string> = { pass: "[ ok ]", warn: "[warn]", fail: "[FAIL]", info: "[ -- ]" };

async function main() {
  const { cmd, flags } = parse(process.argv.slice(2));
  const platform = detectPlatform();

  switch (cmd) {
    case "version":
      console.log(VERSION);
      return;

    case "help":
    case "--help":
      console.log(HELP);
      return;

    case "doctor": {
      const checks = await runDoctor(new PodmanEngine(), platform);
      if (flags.has("json")) {
        console.log(JSON.stringify(checks, null, 2));
        return;
      }
      for (const c of checks) {
        console.log(`${MARK[c.status]} ${c.label}: ${c.detail}`);
        if (c.fix && c.status !== "pass") console.log(`         -> ${c.fix}`);
      }
      process.exitCode = checks.some((c) => c.status === "fail") ? 1 : 0;
      return;
    }

    case "discover": {
      const found = discoverComposeProjects(await new PodmanEngine().listContainers());
      if (flags.has("json")) console.log(JSON.stringify(found, null, 2));
      else if (found.length === 0) console.log("No compose projects found.");
      else
        for (const p of found) {
          console.log(`${p.name}  (${p.workdir || "unknown folder"})`);
          for (const s of p.services) console.log(`  - ${s.name}${s.dependsOn.length ? `  after: ${s.dependsOn.join(", ")}` : ""}`);
        }
      return;
    }

    case "spike": {
      const { runSpikes } = await import("./spike.ts");
      const str = (k: string) => (typeof flags.get(k) === "string" ? (flags.get(k) as string) : undefined);
      const report = await runSpikes({ project: str("project"), workdir: str("workdir"), container: str("container") }, platform);
      console.log(report);
      const file = resolve("circe-spike-report.txt");
      await Bun.write(file, report + "\n");
      console.log(`\nSaved to ${file}`);
      return;
    }

    case "install": {
      if (!/circe/i.test(process.execPath)) {
        console.error("`install` registers the compiled circe executable. Run it from circe.exe, not from `bun run`.");
        process.exitCode = 1;
        return;
      }
      console.log(await platform.registerAutostart(process.execPath, ["serve"]));
      const checks = await runDoctor(new PodmanEngine(), platform);
      for (const c of checks.filter((x) => x.status === "warn" || x.status === "fail")) {
        console.log(`${MARK[c.status]} ${c.label}: ${c.detail}${c.fix ? `\n         -> ${c.fix}` : ""}`);
      }
      console.log("\nStart it now with:  circe serve   then open http://127.0.0.1:7420");
      return;
    }

    case "uninstall":
      console.log(await platform.unregisterAutostart());
      return;

    case "serve":
      return serve(flags, platform);

    default:
      console.error(`Unknown command: ${cmd}\n\n${HELP}`);
      process.exitCode = 2;
  }
}

async function serve(flags: Map<string, string | true>, platform: ReturnType<typeof detectPlatform>) {
  const dev = flags.has("dev");
  const fake = flags.has("fake");
  const cfg: Config = {
    dataDir: resolve(env("DATA_DIR") ?? (dev || fake ? preferExisting(".", ".circe-dev", `.${LEGACY.slug}-dev`) : platform.dataDir())),
    host: typeof flags.get("host") === "string" ? (flags.get("host") as string) : "127.0.0.1",
    port: Number(flags.get("port") ?? env("PORT") ?? 7420),
    dev: dev || fake,
  };
  initLogger(cfg.dataDir);
  log(`Circe ${VERSION} starting (data: ${cfg.dataDir}${fake ? ", fake engine" : ""})`);

  const engine: Engine = fake ? demoEngine() : new PodmanEngine();
  const box = await loadOrCreateBox(platform.keyStore(cfg.dataDir));
  const ctx = buildCtx({
    cfg,
    engine,
    platform,
    box,
    // Demo mode must not run real git or backup commands against folders that do not exist.
    deployService: fake
      ? (store, eng) =>
          new DeployService(store, eng, {
            git: {
              pull: async () => ({ before: "1111111111111111", after: "2222222222222222" }),
              sync: async () => ({ before: "1111111111111111", after: "2222222222222222", title: "Update README.md" }),
            },
            runShell: async () => {},
            deploy: { healthPollMs: 500, stableMs: 1500 },
          })
      : undefined,
  });
  const app = createApp(ctx);

  let server: ReturnType<typeof Bun.serve>;
  try {
    server = Bun.serve({ hostname: cfg.host, port: cfg.port, fetch: app.fetch, idleTimeout: 0 });
  } catch (e) {
    log(`Could not listen on ${cfg.host}:${cfg.port}: ${(e as Error).message}. Is Circe already running?`);
    process.exitCode = 1;
    return;
  }
  log(`Listening on http://${cfg.host}:${server.port}`);
  if (cfg.host !== "127.0.0.1" && cfg.host !== "localhost") log("WARNING: listening beyond this PC. Put it behind Cloudflare Access or a firewall.");

  // Bring projects back after a boot. Apps keep running without us; this only repairs gaps.
  if (!flags.has("no-reconcile") && !fake) {
    void (async () => {
      const desired: DesiredProject[] = [];
      for (const p of ctx.store.listProjects()) {
        try {
          const services = ctx.store.listServices(p.id).map((s) => ({ name: s.name, desired: s.desired }));
          desired.push({ target: await ctx.env.target(p), desired: p.desired, services });
        } catch (e) {
          log(`reconcile: skipping ${p.name}: ${(e as Error).message}`);
        }
      }
      if (desired.length === 0) return;
      const r = await reconcile(engine, desired, { ensureEngine: () => platform.ensureEngine(), log });
      log(r.engineReady ? `reconcile done: ${r.actions.length} action(s), ${r.errors.length} error(s)` : "reconcile: engine did not come up");
      for (const e of r.errors) log(`reconcile error: ${e}`);
    })();
  }

  ctx.metrics.start();

  // Scheduled backups. A missed run (PC off) is picked up on the next tick.
  setInterval(() => void ctx.backups.tick().catch((e) => log(`backup scheduler: ${(e as Error).message}`)), 60_000);

  setInterval(() => void ctx.schedules.tick().catch((e) => log(`schedules: ${(e as Error).message}`)), 60_000);
  setInterval(() => void ctx.volumeBackups.tick().catch((e) => log(`volume backups: ${(e as Error).message}`)), 60_000);

  // New commits on branches of services with auto deploy on. Asks the remote, so nothing needs to be exposed.
  if (!fake) setInterval(() => void ctx.autodeploy.check().catch((e) => log(`autodeploy: ${(e as Error).message}`)), 2 * 60_000);

  if (!fake) setInterval(() => void ctx.previews.syncAll(log).catch((e) => log(`previews: ${(e as Error).message}`)), 2 * 60_000);

  const stop = () => {
    log("shutting down (your apps keep running)");
    server.stop();
    process.exit(0);
  };
  process.on("SIGINT", stop);
  process.on("SIGTERM", stop);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
