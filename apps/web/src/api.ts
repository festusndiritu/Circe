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

export interface ServiceView {
  id: string;
  name: string;
  desired: string;
  deployable: boolean;
  dependsOn: string[];
  kind: ServiceKind;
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
  status: string;
  deploying: boolean;
  services: ServiceView[];
  deployments: DeploymentView[];
}

export interface ProjectSummary {
  id: string;
  name: string;
  workdir: string;
  status: string;
  services: { id: string; name: string; status: string; kind: ServiceKind }[];
  createdAt: number;
  lastDeployment: DeploymentView | null;
}

export function ago(ms: number | null | undefined): string {
  if (!ms) return "";
  const s = Math.max(0, Math.round((Date.now() - ms) / 1000));
  if (s < 60) return "just now";
  if (s < 3600) return `${Math.floor(s / 60)} min ago`;
  if (s < 86400) return `${Math.floor(s / 3600)} h ago`;
  return `${Math.floor(s / 86400)} d ago`;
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
