import os from "node:os";
import { statfs } from "node:fs/promises";
import type { ContainerInfo, Engine } from "@reploy/core";

export type ServiceStatus = "running" | "starting" | "unhealthy" | "restarting" | "stopped" | "missing";
export type ProjectStatus = "running" | "degraded" | "stopped" | "empty";

export function serviceStatus(containers: ContainerInfo[]): ServiceStatus {
  if (containers.length === 0) return "missing";
  if (containers.some((c) => c.state === "restarting")) return "restarting";
  if (containers.some((c) => c.state === "running" && c.health === "unhealthy")) return "unhealthy";
  if (containers.some((c) => c.state === "running" && c.health === "starting")) return "starting";
  if (containers.every((c) => c.state === "running")) return "running";
  return "stopped";
}

export function projectStatus(statuses: ServiceStatus[]): ProjectStatus {
  if (statuses.length === 0) return "empty";
  if (statuses.every((s) => s === "running")) return "running";
  if (statuses.every((s) => s === "stopped" || s === "missing")) return "stopped";
  return "degraded";
}

export type ServiceKind = "database" | "proxy" | "tunnel" | "app";

/** Which database a container image is, for the icon and credentials. */
export function dbEngine(image: string): "postgres" | "mysql" | "mariadb" | "mongo" | "redis" | null {
  const name = image.split("/").pop()!.split(":")[0]!.toLowerCase();
  if (/^(postgres|postgis|pgvector|timescaledb)/.test(name)) return "postgres";
  if (/^mysql/.test(name)) return "mysql";
  if (/^mariadb/.test(name)) return "mariadb";
  if (/^mongo/.test(name)) return "mongo";
  if (/^(redis|valkey)/.test(name)) return "redis";
  return null;
}

export function serviceKind(image: string): ServiceKind {
  const name = image.split("/").pop()!.split(":")[0]!.toLowerCase();
  if (/^(postgres|postgis|pgvector|timescaledb|mysql|mariadb|redis|valkey|mongo)/.test(name)) return "database";
  if (/^(caddy|nginx|traefik|haproxy)$/.test(name)) return "proxy";
  if (/^cloudflared$/.test(name)) return "tunnel";
  return "app";
}

export interface MetricSample {
  t: number;
  /** Host CPU in use, 0-100. */
  cpu: number;
  memUsed: number;
  memTotal: number;
  diskUsed: number;
  diskTotal: number;
  /** Cumulative bytes over all running containers. */
  netIn: number;
  netOut: number;
  blockRead: number;
  blockWrite: number;
}

/** "1.2MB / 840kB" -> [1200000, 840000] */
export function parsePair(s: string): [number, number] {
  const one = (x: string) => {
    const m = /([\d.]+)\s*([kmgt]?)(i?)b/i.exec(x ?? "");
    if (!m) return 0;
    return Math.round(Number(m[1]) * (m[3] ? 1024 : 1000) ** ["", "k", "m", "g", "t"].indexOf(m[2]!.toLowerCase()));
  };
  const [a, b] = s.split("/");
  return [one(a ?? ""), one(b ?? "")];
}

/** Keeps the last half hour of host and container usage in memory, one sample every 5 seconds. */
export class Metrics {
  readonly samples: MetricSample[] = [];
  private lastCpu: { idle: number; total: number } | null = null;
  private timer: ReturnType<typeof setInterval> | null = null;

  constructor(
    private readonly engine: Engine,
    private readonly dataDir: string,
    private readonly keep = 360,
  ) {}

  start(everyMs = 5000) {
    void this.sample();
    this.timer = setInterval(() => void this.sample(), everyMs);
    this.timer.unref?.();
  }
  stop() {
    if (this.timer) clearInterval(this.timer);
  }

  private hostCpu(): number {
    let idle = 0;
    let total = 0;
    for (const c of os.cpus()) {
      for (const v of Object.values(c.times)) total += v;
      idle += c.times.idle;
    }
    const prev = this.lastCpu;
    this.lastCpu = { idle, total };
    if (!prev || total === prev.total) return 0;
    return Math.max(0, Math.min(100, (1 - (idle - prev.idle) / (total - prev.total)) * 100));
  }

  async sample(): Promise<MetricSample> {
    let disk = { used: 0, total: 0 };
    try {
      const fsInfo = await statfs(this.dataDir);
      disk = { total: fsInfo.blocks * fsInfo.bsize, used: (fsInfo.blocks - fsInfo.bfree) * fsInfo.bsize };
    } catch {}
    let netIn = 0, netOut = 0, blockRead = 0, blockWrite = 0;
    try {
      for (const c of await this.engine.stats()) {
        const n = parsePair(c.net);
        const d = parsePair(c.disk);
        netIn += n[0]; netOut += n[1]; blockRead += d[0]; blockWrite += d[1];
      }
    } catch {}
    const s: MetricSample = {
      t: Date.now(),
      cpu: Math.round(this.hostCpu() * 100) / 100,
      memUsed: os.totalmem() - os.freemem(),
      memTotal: os.totalmem(),
      diskUsed: disk.used,
      diskTotal: disk.total,
      netIn, netOut, blockRead, blockWrite,
    };
    this.samples.push(s);
    if (this.samples.length > this.keep) this.samples.splice(0, this.samples.length - this.keep);
    return s;
  }
}
