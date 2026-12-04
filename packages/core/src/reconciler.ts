import { findServiceContainers, orderByDependencies } from "./adopt.ts";
import { LABEL, type ComposeTarget, type Engine } from "./types.ts";

export interface DesiredService {
  name: string;
  desired: "running" | "stopped";
}

export interface DesiredProject {
  target: ComposeTarget;
  desired: "running" | "stopped";
  services: DesiredService[];
}

export interface ReconcileOptions {
  /** Wait this long for the engine (Podman machine) to answer. */
  engineTimeoutMs?: number;
  pollMs?: number;
  /** Called to start the engine (e.g. `podman machine start`) when it is not ready. */
  ensureEngine?: () => Promise<void>;
  sleep?: (ms: number) => Promise<void>;
  log?: (line: string) => void;
}

export interface ReconcileReport {
  engineReady: boolean;
  actions: string[];
  errors: string[];
}

export async function waitForEngine(engine: Engine, o: ReconcileOptions = {}): Promise<boolean> {
  const sleep = o.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  if (await engine.ready()) return true;
  o.log?.("engine not ready, trying to start it");
  await o.ensureEngine?.().catch((e) => o.log?.(`ensureEngine: ${(e as Error).message}`));
  const deadline = (o.engineTimeoutMs ?? 120_000) / (o.pollMs ?? 3_000);
  for (let i = 0; i < deadline; i++) {
    if (await engine.ready()) return true;
    await sleep(o.pollMs ?? 3_000);
  }
  return false;
}

/**
 * Bring actual state in line with desired state. Safe to run any number of times:
 * it never rebuilds or recreates a container that already exists.
 */
export async function reconcile(engine: Engine, projects: DesiredProject[], o: ReconcileOptions = {}): Promise<ReconcileReport> {
  const report: ReconcileReport = { engineReady: false, actions: [], errors: [] };
  const log = (l: string) => {
    report.actions.push(l);
    o.log?.(l);
  };

  report.engineReady = await waitForEngine(engine, o);
  if (!report.engineReady) {
    report.errors.push("engine did not come up in time");
    return report;
  }

  const all = await engine.listContainers();
  for (const p of projects) {
    const name = p.target.projectName;
    try {
      if (p.desired === "stopped") {
        const toStop = p.services.flatMap((s) =>
          findServiceContainers(all, name, s.name).filter((c) => c.state === "running").map((c) => c.name),
        );
        if (toStop.length) {
          log(`${name}: stopping ${toStop.join(", ")}`);
          await engine.stopContainers(toStop);
        }
        continue;
      }

      const wanted = p.services.filter((s) => s.desired === "running");
      const missing = wanted.filter((s) => findServiceContainers(all, name, s.name).length === 0);
      if (missing.length) {
        log(`${name}: creating missing ${missing.map((s) => s.name).join(", ")}`);
        await engine.compose.up(p.target, { services: missing.map((s) => s.name), noBuild: false, noRecreate: true });
      }

      // Existing but not running: start in dependency order.
      const deps = new Map<string, string[]>();
      for (const c of all) {
        if (c.labels[LABEL.project] !== name) continue;
        const svc = c.labels[LABEL.service];
        if (svc) deps.set(svc, (c.labels[LABEL.dependsOn] ?? "").split(",").map((x) => x.split(":")[0]!).filter(Boolean));
      }
      const stopped = wanted.filter((s) => findServiceContainers(all, name, s.name).some((c) => c.state !== "running"));
      const ordered = orderByDependencies(stopped.map((s) => ({ name: s.name, dependsOn: deps.get(s.name) ?? [] })));
      for (const s of ordered) {
        const names = findServiceContainers(all, name, s.name)
          .filter((c) => c.state !== "running")
          .map((c) => c.name);
        log(`${name}: starting ${s.name}`);
        await engine.startContainers(names);
      }

      for (const s of p.services.filter((x) => x.desired === "stopped")) {
        const names = findServiceContainers(all, name, s.name)
          .filter((c) => c.state === "running")
          .map((c) => c.name);
        if (names.length) {
          log(`${name}: stopping ${s.name}`);
          await engine.stopContainers(names);
        }
      }
    } catch (e) {
      report.errors.push(`${name}: ${(e as Error).message}`);
    }
  }
  return report;
}
