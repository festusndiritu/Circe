import type { ContainerInfo } from "@reploy/core";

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
