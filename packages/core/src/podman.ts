import { run, streamLines } from "./proc.ts";
import {
  EngineError,
  type ComposeApi,
  type ComposeConfig,
  type ComposeTarget,
  type ComposeUpOptions,
  type ContainerInfo,
  type ContainerState,
  type ContainerStats,
  type DiskUsage,
  type Engine,
  type EngineEvent,
  type EngineVersion,
  type Health,
  type ImageEntry,
  type PortMapping,
} from "./types.ts";

const STATES: ContainerState[] = ["running", "exited", "created", "paused", "restarting", "dead"];

function asState(s: unknown): ContainerState {
  const v = String(s ?? "").toLowerCase();
  return (STATES as string[]).includes(v) ? (v as ContainerState) : "unknown";
}

function healthFromStatus(status: string): Health {
  const m = /\((healthy|unhealthy|starting)\)/i.exec(status);
  return m ? (m[1]!.toLowerCase() as Health) : "none";
}

/** Convert one entry of `podman ps -a --format json`. Defensive: field names vary by version. */
export function parseContainer(p: Record<string, any>): ContainerInfo {
  const names: unknown = p.Names ?? p.Name;
  const name = Array.isArray(names) ? String(names[0] ?? "") : String(names ?? "");
  const ports: PortMapping[] = Array.isArray(p.Ports)
    ? p.Ports.map((x: any) => ({
        hostIp: String(x.host_ip ?? x.HostIp ?? ""),
        hostPort: Number(x.host_port ?? x.HostPort ?? 0),
        containerPort: Number(x.container_port ?? x.ContainerPort ?? 0),
        protocol: String(x.protocol ?? x.Protocol ?? "tcp"),
      }))
    : [];
  const started = p.StartedAt ?? p.Started ?? 0;
  return {
    id: String(p.Id ?? p.ID ?? ""),
    name,
    image: String(p.Image ?? ""),
    imageId: String(p.ImageID ?? p.ImageId ?? ""),
    state: asState(p.State),
    health: healthFromStatus(String(p.Status ?? "")),
    startedAt: typeof started === "number" ? started : Date.parse(String(started)) / 1000 || 0,
    labels: (p.Labels ?? {}) as Record<string, string>,
    ports,
  };
}

/** "1.5GB", "20.3MiB", "512kB" -> bytes. */
export function parseSize(s: string): number {
  const m = /([\d.]+)\s*([kmgt]?)(i?)b/i.exec(s);
  if (!m) return 0;
  const pow = ["", "k", "m", "g", "t"].indexOf(m[2]!.toLowerCase());
  return Math.round(Number(m[1]) * (m[3] ? 1024 : 1000) ** pow);
}

/** Field names differ between podman and docker style output, so accept both. */
export function parseStats(p: Record<string, any>): ContainerStats {
  const mem = String(p.mem_usage ?? p.MemUsage ?? "").split("/");
  return {
    name: String(p.name ?? p.Name ?? ""),
    cpu: parseFloat(String(p.cpu_percent ?? p.CPUPerc ?? p.CPU ?? "0")) || 0,
    memBytes: parseSize(mem[0] ?? ""),
    memLimitBytes: parseSize(mem[1] ?? ""),
    net: String(p.net_io ?? p.NetIO ?? ""),
    disk: String(p.block_io ?? p.BlockIO ?? ""),
  };
}

function composeArgs(t: ComposeTarget): string[] {
  const a = ["compose", "-p", t.projectName, "--project-directory", t.workdir];
  for (const f of t.files ?? []) a.push("-f", f);
  if (t.envFile) a.push("--env-file", t.envFile);
  return a;
}

export class PodmanEngine implements Engine {
  readonly kind = "podman";
  constructor(private readonly bin = "podman") {}

  private async must(args: string[], what: string) {
    const r = await run(this.bin, args);
    if (r.code !== 0) throw new EngineError(`${what} failed: ${r.stderr.trim() || r.stdout.trim()}`, r.code, r.stderr);
    return r;
  }

  async ready() {
    const r = await run(this.bin, ["info", "--format", "json"], { timeoutMs: 15_000 });
    return r.code === 0;
  }

  async version(): Promise<EngineVersion> {
    const out: EngineVersion = { client: "" };
    const v = await run(this.bin, ["version", "--format", "json"], { timeoutMs: 15_000 });
    if (v.code === 0) {
      try {
        const j = JSON.parse(v.stdout);
        out.client = j?.Client?.Version ?? "";
        out.server = j?.Server?.Version;
      } catch {}
    }
    const c = await run(this.bin, ["compose", "version"], { timeoutMs: 15_000 });
    if (c.code === 0) out.compose = (c.stdout.trim() || c.stderr.trim()).split("\n").pop();
    return out;
  }

  async listContainers() {
    const r = await this.must(["ps", "-a", "--format", "json"], "podman ps");
    const arr = JSON.parse(r.stdout || "[]");
    return (Array.isArray(arr) ? arr : []).map(parseContainer);
  }

  async startContainers(names: string[]) {
    if (names.length) await this.must(["start", ...names], "podman start");
  }
  async stopContainers(names: string[]) {
    if (names.length) await this.must(["stop", ...names], "podman stop");
  }
  async restartContainers(names: string[]) {
    if (names.length) await this.must(["restart", ...names], "podman restart");
  }

  async removeContainers(names: string[]) {
    if (names.length) await this.must(["rm", "-f", ...names], "podman rm");
  }

  /** `podman system df --format json` rows: Type, Size, Reclaimable. Docker-style names are accepted too. */
  async diskUsage(): Promise<DiskUsage> {
    const out: DiskUsage = { buildCache: 0, containers: 0, images: 0, volumes: 0 };
    const r = await run(this.bin, ["system", "df", "--format", "json"], { timeoutMs: 60_000 });
    if (r.code !== 0) return out;
    let rows: any[] = [];
    try {
      const j = JSON.parse(r.stdout || "[]");
      rows = Array.isArray(j) ? j : [];
    } catch {}
    for (const x of rows) {
      const type = String(x.Type ?? x.type ?? "").toLowerCase();
      const raw = x.RawSize ?? x.Size ?? x.size ?? 0;
      const size = typeof raw === "number" ? raw : parseSize(String(raw));
      if (type.includes("image")) out.images = size;
      else if (type.includes("container")) out.containers = size;
      else if (type.includes("volume")) out.volumes = size;
      else if (type.includes("cache")) out.buildCache = size;
    }
    return out;
  }

  async *logs(name: string, opts: { follow?: boolean; tail?: number; sinceSec?: number; signal?: AbortSignal } = {}) {
    const args = ["logs", "--timestamps", "--tail", String(opts.tail ?? 200)];
    if (opts.sinceSec) args.push("--since", `${Math.round(opts.sinceSec)}s`);
    if (opts.follow) args.push("--follow");
    args.push(name);
    yield* streamLines(this.bin, args, { signal: opts.signal });
  }

  async *events(signal?: AbortSignal): AsyncGenerator<EngineEvent> {
    for await (const line of streamLines(this.bin, ["events", "--format", "json", "--filter", "type=container"], { signal })) {
      try {
        const j = JSON.parse(line);
        yield {
          type: String(j.Type ?? j.type ?? ""),
          action: String(j.Status ?? j.status ?? j.Action ?? ""),
          name: String(j.Name ?? j.Actor?.Attributes?.name ?? ""),
          time: Number(j.time ?? j.Time ?? 0),
          attributes: (j.Attributes ?? j.Actor?.Attributes ?? {}) as Record<string, string>,
        };
      } catch {
        // ignore non-JSON lines
      }
    }
  }

  async tagImage(source: string, target: string) {
    await this.must(["tag", source, target], "podman tag");
  }

  async removeImage(ref: string) {
    await this.must(["rmi", ref], "podman rmi");
  }

  async listImages(refPrefix: string): Promise<ImageEntry[]> {
    const r = await this.must(["images", "--format", "json"], "podman images");
    const arr = JSON.parse(r.stdout || "[]") as any[];
    const out: ImageEntry[] = [];
    for (const img of arr) {
      const names: string[] = img.Names ?? img.names ?? [];
      for (const n of names) {
        if (n.startsWith(refPrefix) || n.includes(`/${refPrefix}`)) {
          out.push({ ref: n, id: String(img.Id ?? img.ID ?? ""), created: Number(img.Created ?? img.CreatedAt ?? 0) });
        }
      }
    }
    return out;
  }

  async stats() {
    const r = await this.must(["stats", "--no-stream", "--format", "json"], "podman stats");
    const arr = JSON.parse(r.stdout || "[]");
    return (Array.isArray(arr) ? arr : []).map(parseStats);
  }

  async exec(container: string, cmd: string[]) {
    return (await this.must(["exec", container, ...cmd], "podman exec")).stdout;
  }

  async volumesOf(container: string) {
    const out = (await this.must(["inspect", "--format", "{{json .Mounts}}", container], "podman inspect")).stdout.trim();
    const mounts = (JSON.parse(out || "[]") as { Type?: string; Name?: string }[]) ?? [];
    return mounts.filter((m) => m.Type === "volume" && m.Name).map((m) => m.Name!);
  }
  async exportVolume(volume: string, file: string) {
    await this.must(["volume", "export", volume, "--output", file], "podman volume export");
  }
  async importVolume(volume: string, file: string) {
    await this.must(["volume", "import", volume, file], "podman volume import");
  }
  async copyFrom(container: string, source: string, dest: string) {
    await this.must(["cp", `${container}:${source}`, dest], "podman cp");
  }

  async copyTo(container: string, source: string, dest: string) {
    await this.must(["cp", source, `${container}:${dest}`], "podman cp");
  }

  readonly compose: ComposeApi = {
    config: async (t: ComposeTarget): Promise<ComposeConfig> => {
      const r = await run(this.bin, [...composeArgs(t), "config", "--format", "json"], { cwd: t.workdir, env: t.env });
      if (r.code !== 0) throw new EngineError(`compose config failed: ${r.stderr.trim()}`, r.code, r.stderr);
      try {
        return JSON.parse(r.stdout) as ComposeConfig;
      } catch {
        throw new EngineError(
          "compose provider did not return JSON from `config --format json` (podman-compose? use docker-compose as the provider)",
        );
      }
    },

    configHashes: async (t: ComposeTarget) => {
      const r = await run(this.bin, [...composeArgs(t), "config", "--hash", "*"], { cwd: t.workdir, env: t.env });
      const out: Record<string, string> = {};
      if (r.code !== 0) return out;
      for (const line of r.stdout.split(/\r?\n/)) {
        const [svc, hash] = line.trim().split(/\s+/);
        if (svc && hash) out[svc] = hash;
      }
      return out;
    },

    build: async (t: ComposeTarget, services: string[], onLine?: (l: string) => void, o: { noCache?: boolean; signal?: AbortSignal } = {}) => {
      const r = await run(this.bin, [...composeArgs(t), "build", ...(o.noCache ? ["--no-cache"] : []), ...services], { cwd: t.workdir, env: t.env, onLine, signal: o.signal });
      if (o.signal?.aborted) throw new EngineError("build was cancelled");
      if (r.code !== 0) throw new EngineError(`compose build failed (exit ${r.code})`, r.code, r.stderr);
    },

    up: async (t: ComposeTarget, o: ComposeUpOptions = {}) => {
      const args = [...composeArgs(t), "up", "-d"];
      if (o.noBuild) args.push("--no-build");
      if (o.noRecreate) args.push("--no-recreate");
      if (o.noDeps) args.push("--no-deps");
      args.push(...(o.services ?? []));
      const r = await run(this.bin, args, { cwd: t.workdir, env: t.env, onLine: o.onLine, signal: o.signal });
      if (r.code !== 0) throw new EngineError(`compose up failed (exit ${r.code})`, r.code, r.stderr);
    },
  };
}
