import {
  EngineError,
  LABEL,
  type ComposeApi,
  type ComposeConfig,
  type ComposeTarget,
  type ComposeUpOptions,
  type ContainerInfo,
  type DiskUsage,
  type Engine,
  type EngineEvent,
  type EngineVersion,
  type Health,
  type ImageEntry,
} from "./types.ts";

export interface FakeServiceSpec {
  name: string;
  build?: boolean;
  healthcheck?: boolean;
  image?: string;
  dependsOn?: string[];
}

/**
 * In-memory engine for tests and for developing the UI without Podman.
 * Models just enough of compose: images by tag, containers recreated when the tag moves.
 */
export class FakeEngine implements Engine {
  readonly kind = "fake";
  isReady = true;
  clock = 1_000_000;
  /** Health the next built image will have once running. */
  nextBuildHealth: Health = "healthy";
  failBuildFor = new Set<string>();
  /** When set, every build waits for this before finishing. Aborting the build's signal ends the wait. */
  buildGate: (() => Promise<void>) | null = null;
  /** Like buildGate, for `up`: holds the moment containers are being replaced. */
  upGate: (() => Promise<void>) | null = null;
  failUp = false;

  private idSeq = 0;
  private images = new Map<string, string>(); // ref -> id
  private imageCreated = new Map<string, number>(); // id -> created
  private imageHealth = new Map<string, Health>(); // id -> health when run
  private containers = new Map<string, ContainerInfo>();
  private specs = new Map<string, Map<string, FakeServiceSpec>>(); // project -> services
  private targets = new Map<string, ComposeTarget>();
  readonly calls: string[] = [];

  private newId(p: string) {
    return `${p}${(++this.idSeq).toString().padStart(4, "0")}`;
  }

  seedProject(t: ComposeTarget, services: FakeServiceSpec[]) {
    this.targets.set(t.projectName, t);
    const m = new Map<string, FakeServiceSpec>();
    for (const s of services) {
      m.set(s.name, s);
      const ref = this.imageRef(t.projectName, s);
      const id = this.images.get(ref) ?? this.newId("img");
      this.images.set(ref, id);
      this.imageCreated.set(id, this.clock++);
      this.imageHealth.set(id, "healthy");
    }
    this.specs.set(t.projectName, m);
    for (const s of services) this.createContainer(t, s);
  }

  private imageRef(project: string, s: FakeServiceSpec) {
    return s.image ?? `docker.io/library/${project}-${s.name}:latest`;
  }

  private createContainer(t: ComposeTarget, s: FakeServiceSpec) {
    const ref = this.imageRef(t.projectName, s);
    const imageId = this.images.get(ref)!;
    const name = `${t.projectName}-${s.name}`;
    const healthWhenRun = this.imageHealth.get(imageId) ?? "healthy";
    const crashing = healthWhenRun === "unhealthy" && !s.healthcheck;
    this.containers.set(name, {
      id: this.newId("ctr"),
      name,
      image: ref,
      imageId,
      state: crashing ? "restarting" : "running",
      health: s.healthcheck ? healthWhenRun : "none",
      startedAt: this.clock,
      labels: {
        [LABEL.project]: t.projectName,
        [LABEL.service]: s.name,
        [LABEL.workdir]: t.workdir,
        [LABEL.configFiles]: (t.files ?? []).join(","),
        [LABEL.dependsOn]: (s.dependsOn ?? []).map((d) => `${d}:service_started:false`).join(","),
      },
      ports: [],
    });
  }

  /** Test helper: crash or stop a container. */
  setState(name: string, state: ContainerInfo["state"]) {
    const c = this.containers.get(name);
    if (c) c.state = state;
  }

  imageIdOf(ref: string) {
    return this.images.get(ref);
  }

  async ready() {
    return this.isReady;
  }
  async version(): Promise<EngineVersion> {
    return { client: "fake-1.0", server: "fake-1.0", compose: "fake-compose" };
  }
  async listContainers() {
    return [...this.containers.values()].map((c) => ({ ...c, labels: { ...c.labels } }));
  }
  private each(names: string[], fn: (c: ContainerInfo) => void) {
    for (const n of names) {
      const c = this.containers.get(n);
      if (!c) throw new EngineError(`no such container: ${n}`);
      fn(c);
    }
  }
  async startContainers(names: string[]) {
    this.calls.push(`start ${names.join(",")}`);
    this.each(names, (c) => (c.state = "running"));
  }
  async stopContainers(names: string[]) {
    this.calls.push(`stop ${names.join(",")}`);
    this.each(names, (c) => (c.state = "exited"));
  }
  async restartContainers(names: string[]) {
    this.calls.push(`restart ${names.join(",")}`);
    this.each(names, (c) => {
      c.state = "running";
      c.startedAt = this.clock;
    });
  }
  async removeContainers(names: string[]) {
    this.calls.push(`rm ${names.join(",")}`);
    for (const n of names) this.containers.delete(n);
  }
  async diskUsage(): Promise<DiskUsage> {
    return { buildCache: 3.2 * 1024 ** 3, containers: 0.4 * 1024 ** 3, images: 14 * 1024 ** 3, volumes: 4.3 * 1024 ** 3 };
  }

  /**
   * Created projects have no seeded spec: learn their services from the last compose file,
   * which Circe writes as JSON (valid YAML). Called before every compose operation.
   */
  private async learn(t: ComposeTarget) {
    const file = (t.files ?? []).at(-1);
    if (!file) return;
    let doc: any;
    try {
      doc = JSON.parse(await Bun.file(file).text());
    } catch {
      return;
    }
    let m = this.specs.get(t.projectName);
    if (!m) this.specs.set(t.projectName, (m = new Map()));
    this.targets.set(t.projectName, t);
    for (const [name, def] of Object.entries<any>(doc.services ?? {})) {
      if (m.has(name) || !(def.image || def.build)) continue;
      const s: FakeServiceSpec = { name, build: !!def.build, image: def.image, healthcheck: !!def.healthcheck };
      m.set(name, s);
      const ref = this.imageRef(t.projectName, s);
      if (!this.images.has(ref)) {
        const id = this.newId("img");
        this.images.set(ref, id);
        this.imageCreated.set(id, this.clock++);
        this.imageHealth.set(id, "healthy");
      }
    }
  }

  async *logs(name: string, opts: { follow?: boolean; signal?: AbortSignal } = {}) {
    yield `${name}: log line 1`;
    yield `${name}: log line 2`;
    if (opts.follow) {
      await new Promise<void>((r) => {
        if (opts.signal?.aborted) return r();
        opts.signal?.addEventListener("abort", () => r(), { once: true });
      });
    }
  }
  async *events(signal?: AbortSignal): AsyncGenerator<EngineEvent> {
    await new Promise<void>((r) => {
      if (signal?.aborted) return r();
      signal?.addEventListener("abort", () => r(), { once: true });
    });
  }

  private resolveId(src: string) {
    const byRef = this.images.get(src);
    if (byRef) return byRef;
    if (this.imageCreated.has(src)) return src;
    throw new EngineError(`no such image: ${src}`);
  }
  async tagImage(source: string, target: string) {
    this.calls.push(`tag ${source} ${target}`);
    this.images.set(target, this.resolveId(source));
  }
  async removeImage(ref: string) {
    this.calls.push(`rmi ${ref}`);
    const id = this.images.get(ref);
    if (!id) throw new EngineError(`no such image: ${ref}`);
    const refsLeft = [...this.images.entries()].filter(([r, i]) => i === id && r !== ref).length;
    const inUse = [...this.containers.values()].some((c) => c.imageId === id);
    if (refsLeft === 0 && inUse) throw new EngineError(`image in use: ${ref}`);
    this.images.delete(ref);
  }
  async listImages(prefix: string): Promise<ImageEntry[]> {
    return [...this.images.entries()]
      .filter(([r]) => r.startsWith(prefix))
      .map(([ref, id]) => ({ ref, id, created: this.imageCreated.get(id) ?? 0 }));
  }

  /** Commands run with exec, and the compose environment last seen, for assertions. */
  readonly execs: string[][] = [];
  lastTarget: ComposeTarget | null = null;
  failExec: string | null = null;
  /** What exec prints. */
  execOutput = "";
  /** Named volumes by container, for volumesOf. */
  volumeMap = new Map<string, string[]>();
  imported: { volume: string; file: string }[] = [];

  async stats() {
    return [...this.containers.values()]
      .filter((c) => c.state === "running")
      .map((c, i) => ({ name: c.name, cpu: 0.4 + i * 1.3, memBytes: (60 + i * 55) * 1024 ** 2, memLimitBytes: 8 * 1024 ** 3, net: "1.2MB / 840kB", disk: "4.1MB / 12MB" }));
  }
  async exec(container: string, cmd: string[]) {
    this.execs.push([container, ...cmd]);
    if (this.failExec) throw new EngineError(this.failExec, 1);
    return this.execOutput;
  }
  async volumesOf(container: string) {
    return this.volumeMap.get(container) ?? [];
  }
  async exportVolume(volume: string, file: string) {
    this.calls.push(`volume export ${volume}`);
    await Bun.write(file, `fake tar of ${volume}\n`);
  }
  async importVolume(volume: string, file: string) {
    this.calls.push(`volume import ${volume}`);
    this.imported.push({ volume, file });
  }
  async copyFrom(_container: string, _source: string, dest: string) {
    await Bun.write(dest, "fake dump\n");
  }
  async copyTo(container: string, source: string, dest: string) {
    this.calls.push(`cp ${source} ${container}:${dest}`);
  }

  readonly compose: ComposeApi = {
    config: async (t: ComposeTarget): Promise<ComposeConfig> => {
      await this.learn(t);
      const spec = this.specs.get(t.projectName);
      if (!spec) throw new EngineError(`unknown project ${t.projectName}`);
      const services: ComposeConfig["services"] = {};
      for (const s of spec.values()) {
        services[s.name] = {
          ...(s.build ? { build: { context: "." } } : {}),
          image: this.imageRef(t.projectName, s),
          ...(s.healthcheck ? { healthcheck: { test: ["CMD", "true"] } } : {}),
          depends_on: Object.fromEntries((s.dependsOn ?? []).map((d) => [d, { condition: "service_started" }])),
        };
      }
      return { name: t.projectName, services };
    },

    configHashes: async (t: ComposeTarget) => {
      const spec = this.specs.get(t.projectName);
      return Object.fromEntries([...(spec?.keys() ?? [])].map((k) => [k, `hash-${k}`]));
    },

    build: async (t: ComposeTarget, services: string[], onLine?: (l: string) => void, o: { noCache?: boolean; signal?: AbortSignal } = {}) => {
      this.lastTarget = t;
      await this.learn(t);
      this.calls.push(`build ${services.join(",")}${o.noCache ? " no-cache" : ""}`);
      const spec = this.specs.get(t.projectName);
      for (const name of services) {
        const s = spec?.get(name);
        if (!s) throw new EngineError(`no service ${name}`);
        onLine?.(`building ${name}`);
        if (this.buildGate) {
          // Lets a test (or the demo) hold a build open so it can be cancelled.
          await Promise.race([
            this.buildGate(),
            new Promise<never>((_, no) => {
              if (o.signal?.aborted) no(new EngineError("build was cancelled"));
              o.signal?.addEventListener("abort", () => no(new EngineError("build was cancelled")), { once: true });
            }),
          ]);
        }
        if (this.failBuildFor.has(name)) throw new EngineError(`compose build failed (exit 1)`, 1);
        const id = this.newId("img");
        this.images.set(this.imageRef(t.projectName, s), id);
        this.imageCreated.set(id, this.clock++);
        this.imageHealth.set(id, this.nextBuildHealth);
      }
    },

    up: async (t: ComposeTarget, o: ComposeUpOptions = {}) => {
      this.lastTarget = t;
      this.calls.push(`up ${(o.services ?? ["*"]).join(",")}${o.noRecreate ? " no-recreate" : ""}`);
      await this.upGate?.();
      if (this.failUp) throw new EngineError("compose up failed (exit 1)", 1);
      await this.learn(t);
      const spec = this.specs.get(t.projectName);
      if (!spec) throw new EngineError(`unknown project ${t.projectName}`);
      const names = o.services?.length ? o.services : [...spec.keys()];
      for (const name of names) {
        const s = spec.get(name)!;
        const cname = `${t.projectName}-${name}`;
        const existing = this.containers.get(cname);
        const want = this.images.get(this.imageRef(t.projectName, s));
        if (existing) {
          if (existing.imageId === want && !o.noRecreate) {
            if (existing.state !== "running") existing.state = "running";
            continue;
          }
          if (o.noRecreate) {
            if (existing.state !== "running") existing.state = "running";
            continue;
          }
        }
        this.createContainer(t, s);
      }
    },
  };
}
