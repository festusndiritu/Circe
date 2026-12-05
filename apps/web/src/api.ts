import { useEffect, useRef, useState } from "react";

export class ApiError extends Error {
  constructor(
    message: string,
    public status: number,
  ) {
    super(message);
  }
}

let onUnauthorized: () => void = () => {};
export const setUnauthorizedHandler = (fn: () => void) => (onUnauthorized = fn);

export async function api<T = any>(path: string, body?: unknown, method?: string): Promise<T> {
  const res = await fetch(path, {
    method: method ?? (body !== undefined ? "POST" : "GET"),
    headers: body !== undefined ? { "content-type": "application/json" } : undefined,
    body: body !== undefined ? JSON.stringify(body) : undefined,
    credentials: "same-origin",
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    if (res.status === 401 && !path.startsWith("/api/auth/")) onUnauthorized();
    throw new ApiError(data?.error ?? `Request failed (${res.status})`, res.status);
  }
  return data as T;
}

/** Load something once and again whenever `deps` change or `reload()` is called. */
export function useLoad<T>(load: () => Promise<T>, deps: unknown[] = []) {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [tick, setTick] = useState(0);
  const loadRef = useRef(load);
  loadRef.current = load;
  useEffect(() => {
    let live = true;
    loadRef
      .current()
      .then((d) => live && (setData(d), setError(null)))
      .catch((e) => live && setError(e.message));
    return () => {
      live = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [...deps, tick]);
  return { data, error, reload: () => setTick((t) => t + 1) };
}

export interface QueueEntry {
  deploymentId: string;
  projectId: string;
  projectName: string;
  services: string[];
  state: "building" | "queued";
  position: number;
}

/** What is building and what is waiting, refreshed every couple of seconds. */
export function useQueue(): QueueEntry[] {
  const [q, setQ] = useState<QueueEntry[]>([]);
  useEffect(() => {
    let live = true;
    const tick = () =>
      api<QueueEntry[]>("/api/queue")
        .then((r) => live && setQ(r))
        .catch(() => {});
    tick();
    const t = setInterval(tick, 2000);
    return () => {
      live = false;
      clearInterval(t);
    };
  }, []);
  return q;
}

/** Subscribe to the live status feed. Calls `onStatus` with the latest snapshot. */
export function useStatusFeed(onStatus: (projects: StatusSnapshot[]) => void) {
  const cb = useRef(onStatus);
  cb.current = onStatus;
  useEffect(() => {
    const es = new EventSource("/api/events");
    es.addEventListener("status", (e) => cb.current(JSON.parse((e as MessageEvent).data)));
    return () => es.close();
  }, []);
}

export interface StatusSnapshot {
  id: string;
  status: string;
  deploying: boolean;
  services: { id: string; status: string }[];
}

export interface ContainerView {
  name: string;
  state: string;
  health: string;
  image: string;
  startedAt: number;
  ports: { hostIp: string; hostPort: number; containerPort: number }[];
}

export type DbEngine = "postgres" | "mysql" | "mariadb" | "mongo" | "redis";

export interface Environment {
  id: string;
  projectId: string;
  name: string;
  createdAt: number;
}

/** What a service created in Circe is made of. Passwords never reach the browser. */
export interface ServiceSpec {
  kind: "app" | "database";
  source: "git" | "docker";
  image?: string;
  repo?: string;
  branch?: string;
  buildPath?: string;
  sshKeyId?: string | null;
  github?: boolean;
  watchPaths?: string[];
  /** Pull requests of this repository get their own temporary copy of the service. GitHub services only. */
  preview?: { enabled: boolean; domain: string; limit: number };
  /** Set on a temporary copy made for a pull request. */
  previewOf?: { serviceId: string; pr: number; title: string; sha: string };
  submodules?: boolean;
  port?: number;
  engine?: DbEngine;
  dbUser?: string;
  dbName?: string;
  externalPort?: number | null;
}

export interface ServiceView {
  id: string;
  name: string;
  environmentId: string;
  desired: string;
  deployable: boolean;
  dependsOn: string[];
  kind: ServiceKind;
  engine: DbEngine | null;
  /** True when the service was created in Circe rather than read from a compose file. */
  created: boolean;
  spec: ServiceSpec | null;
  autodeploy: boolean;
  cleanCache: boolean;
  createdAt: number;
  envDirty: boolean;
  status: string;
  containers: ContainerView[];
}

export interface DeploymentView {
  id: string;
  projectId: string;
  kind: "deploy" | "rollback";
  status: string;
  services: string[];
  commitBefore: string | null;
  commitAfter: string | null;
  title: string | null;
  error: string | null;
  rollbackOf: string | null;
  startedAt: number;
  finishedAt: number | null;
}

export interface ProjectView {
  id: string;
  name: string;
  workdir: string;
  desired: string;
  adopted: boolean;
  gitPull: boolean;
  backupCmd: string | null;
  description: string | null;
  tags: string[];
  retention: number;
  environments: Environment[];
  status: string;
  deploying: boolean;
  services: ServiceView[];
  deployments: DeploymentView[];
}

export interface ProjectSummary {
  id: string;
  name: string;
  adopted: boolean;
  gitPull: boolean;
  backupCmd: string | null;
  retention: number;
  description: string | null;
  tags: string[];
  workdir: string;
  status: string;
  environments: Environment[];
  services: { id: string; name: string; status: string; kind: ServiceKind }[];
  createdAt: number;
  lastDeployment: DeploymentView | null;
}

export function ago(ms: number | null | undefined): string {
  if (!ms) return "";
  const s = Math.max(0, Math.round((Date.now() - ms) / 1000));
  const n = (v: number, unit: string) => `${v} ${unit}${v === 1 ? "" : "s"} ago`;
  if (s < 60) return "just now";
  if (s < 3600) return n(Math.floor(s / 60), "minute");
  if (s < 86400) return n(Math.floor(s / 3600), "hour");
  return n(Math.floor(s / 86400), "day");
}

/** 198 seconds -> "3m 18s" */
export function took(from: number, to: number | null): string {
  if (!to) return "";
  const s = Math.max(0, Math.round((to - from) / 1000));
  return s >= 60 ? `${Math.floor(s / 60)}m ${s % 60}s` : `${s}s`;
}

export type ServiceKind = "database" | "proxy" | "tunnel" | "app";

export interface Domain {
  id: string;
  serviceId: string;
  serviceName: string;
  projectId: string;
  projectName: string;
  host: string;
  path: string;
  port: number;
  target: string;
  status: "pending" | "synced" | "error";
  error: string | null;
}

export interface BackupJob {
  id: string;
  serviceId: string;
  serviceName: string;
  projectId: string;
  projectName: string;
  database: string;
  schedule: "manual" | "hourly" | "daily" | "weekly";
  hour: number;
  weekday: number;
  keep: number;
  remote: string | null;
  enabled: boolean;
  nextRun: number | null;
}

export interface BackupRun {
  id: string;
  jobId: string | null;
  serviceId: string;
  serviceName: string;
  projectId: string;
  projectName: string;
  database: string;
  status: "running" | "ok" | "failed";
  file: string | null;
  size: number | null;
  offsite: string | null;
  error: string | null;
  startedAt: number;
}

export function bytes(n: number | null | undefined): string {
  if (n === null || n === undefined) return "";
  const u = ["B", "KB", "MB", "GB", "TB"];
  let i = 0;
  while (n >= 1024 && i < u.length - 1) (n /= 1024), i++;
  return `${n.toFixed(i && n < 10 ? 1 : 0)} ${u[i]}`;
}
