import { LABEL, type ContainerInfo, type PortMapping } from "./types.ts";

export interface DiscoveredService {
  name: string;
  containers: string[];
  image: string;
  /** Services this one waits for, parsed from the compose depends_on label. */
  dependsOn: string[];
  hasHealthcheck: boolean;
  ports: PortMapping[];
  configHash?: string;
}

export interface DiscoveredProject {
  name: string;
  workdir: string;
  configFiles: string[];
  envFile?: string;
  services: DiscoveredService[];
}

/** `db:service_healthy:false,web:service_started:true` -> ["db","web"] */
export function parseDependsOn(label: string | undefined): string[] {
  if (!label) return [];
  return label
    .split(",")
    .map((s) => s.split(":")[0]!.trim())
    .filter(Boolean);
}

/**
 * Group running or stopped containers into the compose projects that created them.
 * Pure function of what the engine reports, so adopting a project never touches a container.
 */
export function discoverComposeProjects(containers: ContainerInfo[]): DiscoveredProject[] {
  const projects = new Map<string, DiscoveredProject>();
  for (const c of containers) {
    const pname = c.labels[LABEL.project];
    const sname = c.labels[LABEL.service];
    if (!pname || !sname) continue;
    if (c.labels[LABEL.oneoff] === "True") continue;

    let p = projects.get(pname);
    if (!p) {
      p = {
        name: pname,
        workdir: c.labels[LABEL.workdir] ?? "",
        configFiles: (c.labels[LABEL.configFiles] ?? "").split(",").filter(Boolean),
        envFile: c.labels[LABEL.envFile] || undefined,
        services: [],
      };
      projects.set(pname, p);
    }
    let s = p.services.find((x) => x.name === sname);
    if (!s) {
      s = {
        name: sname,
        containers: [],
        image: c.image,
        dependsOn: parseDependsOn(c.labels[LABEL.dependsOn]),
        hasHealthcheck: c.health !== "none",
        ports: c.ports,
        configHash: c.labels[LABEL.configHash],
      };
      p.services.push(s);
    }
    s.containers.push(c.name);
  }
  for (const p of projects.values()) p.services = orderByDependencies(p.services);
  return [...projects.values()].sort((a, b) => a.name.localeCompare(b.name));
}

/** Dependencies first, ties broken by name. Cycles fall back to input order. */
export function orderByDependencies<T extends { name: string; dependsOn: string[] }>(items: T[]): T[] {
  const byName = new Map(items.map((i) => [i.name, i]));
  const out: T[] = [];
  const state = new Map<string, 1 | 2>();
  const visit = (i: T) => {
    const st = state.get(i.name);
    if (st === 2 || st === 1) return;
    state.set(i.name, 1);
    for (const d of [...i.dependsOn].sort()) {
      const dep = byName.get(d);
      if (dep) visit(dep);
    }
    state.set(i.name, 2);
    out.push(i);
  };
  for (const i of [...items].sort((a, b) => a.name.localeCompare(b.name))) visit(i);
  return out;
}

export function findServiceContainers(all: ContainerInfo[], project: string, service: string): ContainerInfo[] {
  return all.filter((c) => c.labels[LABEL.project] === project && c.labels[LABEL.service] === service);
}
