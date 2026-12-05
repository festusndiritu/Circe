export type ContainerState =
  | "running"
  | "exited"
  | "created"
  | "paused"
  | "restarting"
  | "dead"
  | "unknown";

export type Health = "healthy" | "unhealthy" | "starting" | "none";

export interface PortMapping {
  hostIp: string;
  hostPort: number;
  containerPort: number;
  protocol: string;
}

export interface ContainerInfo {
  id: string;
  name: string;
  /** Image reference as the engine reports it, e.g. docker.io/library/pava-api:latest */
  image: string;
  imageId: string;
  state: ContainerState;
  health: Health;
  /** Epoch seconds the container last started (0 if unknown). */
  startedAt: number;
  labels: Record<string, string>;
  ports: PortMapping[];
}

/** Where a compose project lives and how to address it. */
export interface ComposeTarget {
  projectName: string;
  workdir: string;
  /** Compose files, absolute or relative to workdir. Empty = compose default lookup. */
  files?: string[];
  envFile?: string;
  /** Extra variables for the compose process, used for `${VAR}` interpolation. Never written to disk. */
  env?: Record<string, string>;
}

export interface ContainerStats {
  name: string;
  cpu: number;
  memBytes: number;
  memLimitBytes: number;
  net: string;
  disk: string;
}

export interface ComposeServiceSpec {
  build?: unknown;
  image?: string;
  container_name?: string;
  depends_on?: Record<string, { condition?: string }> | string[];
  healthcheck?: unknown;
  restart?: string;
  [k: string]: unknown;
}

export interface ComposeConfig {
  name?: string;
  services: Record<string, ComposeServiceSpec>;
}

export interface ImageEntry {
  ref: string;
  id: string;
  /** Epoch seconds. */
  created: number;
}

export interface DiskUsage {
  buildCache: number;
  containers: number;
  images: number;
  volumes: number;
}

export interface EngineEvent {
  type: string;
  action: string;
  name: string;
  time: number;
  attributes: Record<string, string>;
}

export interface EngineVersion {
  client: string;
  server?: string;
  compose?: string;
}

export interface Engine {
  readonly kind: string;
  /** True when `podman info` (or equivalent) answers. */
  ready(): Promise<boolean>;
  version(): Promise<EngineVersion>;
  listContainers(): Promise<ContainerInfo[]>;
  startContainers(names: string[]): Promise<void>;
  stopContainers(names: string[]): Promise<void>;
  restartContainers(names: string[]): Promise<void>;
  /** Follow or read logs. Stops when `signal` aborts. */
  logs(name: string, opts?: { follow?: boolean; tail?: number; sinceSec?: number; signal?: AbortSignal }): AsyncIterable<string>;
  /** Stop and delete containers. Volumes are left alone. */
  removeContainers(names: string[]): Promise<void>;
  /** Space used by build cache, containers, images and volumes, in bytes. */
  diskUsage(): Promise<DiskUsage>;
  events(signal?: AbortSignal): AsyncIterable<EngineEvent>;
  tagImage(source: string, target: string): Promise<void>;
  removeImage(ref: string): Promise<void>;
  listImages(refPrefix: string): Promise<ImageEntry[]>;
  /** One-shot resource usage of running containers. */
  stats(): Promise<ContainerStats[]>;
  /** Run a command inside a running container. Throws on a non-zero exit. */
  exec(container: string, cmd: string[]): Promise<string>;
  copyFrom(container: string, source: string, dest: string): Promise<void>;
  copyTo(container: string, source: string, dest: string): Promise<void>;
  /** Names of the named volumes mounted in a container (bind mounts are not volumes). */
  volumesOf(container: string): Promise<string[]>;
  /** Write a volume's contents to a tar file. */
  exportVolume(volume: string, file: string): Promise<void>;
  /** Extract a tar file into an existing volume. Files in the tar replace files of the same name. */
  importVolume(volume: string, file: string): Promise<void>;
  compose: ComposeApi;
}

export interface ComposeUpOptions {
  services?: string[];
  noBuild?: boolean;
  noRecreate?: boolean;
  noDeps?: boolean;
  onLine?: (line: string) => void;
  signal?: AbortSignal;
}

export interface ComposeApi {
  config(t: ComposeTarget): Promise<ComposeConfig>;
  /** Map of service -> config hash, to tell whether `up` would recreate a container. */
  configHashes(t: ComposeTarget): Promise<Record<string, string>>;
  /** Aborting `signal` kills the build; the running containers are not touched. */
  build(t: ComposeTarget, services: string[], onLine?: (line: string) => void, o?: { noCache?: boolean; signal?: AbortSignal }): Promise<void>;
  up(t: ComposeTarget, o?: ComposeUpOptions): Promise<void>;
}

export class EngineError extends Error {
  constructor(
    message: string,
    public readonly code?: number,
    public readonly stderr?: string,
  ) {
    super(message);
    this.name = "EngineError";
  }
}

export const LABEL = {
  project: "com.docker.compose.project",
  service: "com.docker.compose.service",
  workdir: "com.docker.compose.project.working_dir",
  configFiles: "com.docker.compose.project.config_files",
  envFile: "com.docker.compose.project.environment_file",
  dependsOn: "com.docker.compose.depends_on",
  configHash: "com.docker.compose.config-hash",
  oneoff: "com.docker.compose.oneoff",
} as const;
