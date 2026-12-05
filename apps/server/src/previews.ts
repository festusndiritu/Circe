import { findServiceContainers, type Engine } from "@circe/core";
import type { Cloudflare } from "./cloudflare.ts";
import type { DeployService } from "./deploys.ts";
import { DOMAIN_SQL, type DomainRow } from "./features.ts";
import type { GitHub } from "./github.ts";
import type { ServiceRow, Store } from "./store.ts";
import { newId } from "@circe/core";

export interface PreviewView {
  serviceId: string;
  name: string;
  pr: number;
  title: string;
  sha: string;
  status: string;
  url: string | null;
}

const OWNER_REPO = /github\.com[/:]([A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+?)(?:\.git)?\/?$/;
export const repoOf = (url: string | undefined) => (url ? OWNER_REPO.exec(url)?.[1] ?? null : null);
/** Lowercase letters and digits only: safe in a service name and a hostname. */
const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");

/**
 * A temporary copy of a service for each open pull request, on its own address, removed when the pull request
 * closes. Copies run with the same variables as the service they come from, so only branches of the repository
 * itself are built, never forks.
 */
export class Previews {
  constructor(
    private readonly store: Store,
    private readonly engine: Engine,
    private readonly deploys: DeployService,
    private readonly github: GitHub,
    private readonly cloudflare: Cloudflare,
  ) {}

  private children(parent: ServiceRow) {
    return this.store.listServices(parent.projectId).filter((s) => s.spec?.previewOf?.serviceId === parent.id);
  }

  private domainsOf(serviceId: string) {
    return this.store.db.query(`${DOMAIN_SQL} WHERE d.service_id=?`).all(serviceId) as DomainRow[];
  }

  list(parent: ServiceRow): PreviewView[] {
    const latest = new Map<string, string>();
    return this.children(parent).map((c) => {
      const d = this.domainsOf(c.id)[0];
      return { serviceId: c.id, name: c.name, pr: c.spec!.previewOf!.pr, title: c.spec!.previewOf!.title, sha: c.spec!.previewOf!.sha, status: latest.get(c.id) ?? c.desired, url: d ? `https://${d.host}` : null };
    });
  }

  save(parent: ServiceRow, o: { enabled: boolean; domain: string; limit: number }) {
    const spec = parent.spec;
    if (!spec || spec.source !== "git" || !spec.github) throw new Error("previews need a service created from GitHub");
    const domain = o.domain.trim().toLowerCase();
    if (o.enabled && !/^(?=.{1,200}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/.test(domain)) throw new Error("enter the domain previews should live under, such as preview.example.com");
    if (!(Number.isInteger(o.limit) && o.limit >= 1 && o.limit <= 10)) throw new Error("keep between 1 and 10 previews at a time");
    this.store.updateService(parent.id, { spec: { ...spec, preview: { enabled: o.enabled, domain, limit: o.limit } } });
  }

  /** Create, update and remove preview copies of one service so they match its open pull requests. */
  async sync(parent: ServiceRow, log: (l: string) => void = () => {}) {
    const cfg = parent.spec?.preview;
    const repo = repoOf(parent.spec?.repo);
    if (!cfg?.enabled || !repo || !parent.spec?.github) return;
    const project = this.store.getProject(parent.projectId)!;
    const open = (await this.github.pulls(repo)).slice(0, cfg.limit);
    const mine = this.children(parent);

    for (const c of mine) if (!open.some((p) => p.number === c.spec!.previewOf!.pr)) await this.remove(c, project.name, log);

    for (const pr of open) {
      let child = mine.find((c) => c.spec!.previewOf!.pr === pr.number);
      const name = `${parent.name.slice(0, 24)}-pr-${pr.number}`;
      if (!child) {
        child = this.store.createService({
          projectId: parent.projectId,
          environmentId: parent.environmentId,
          name,
          deployable: true,
          spec: { ...parent.spec!, branch: pr.headRef, preview: undefined, previewOf: { serviceId: parent.id, pr: pr.number, title: pr.title.slice(0, 120), sha: "" } },
        });
        this.store.db.query("INSERT INTO env_vars(service_id,key,value,scope,updated_at) SELECT ?, key, value, scope, ? FROM env_vars WHERE service_id=?").run(child.id, Date.now(), parent.id);
        this.store.updateService(child.id, { envDirty: true });
        const host = `${slug(parent.name).slice(0, 20)}-pr-${pr.number}.${cfg.domain}`;
        const port = parent.spec!.port ?? 3000;
        const id = newId("n");
        this.store.db.query("INSERT INTO domains(id,service_id,host,path,port,target,created_at) VALUES(?,?,?,?,?,?,?)").run(id, child.id, host, "/", port, `http://${name}:${port}`, Date.now());
        if (this.cloudflare.configured) {
          const d = this.domainsOf(child.id)[0]!;
          await this.cloudflare.publish(d, false).then(
            (r) => this.store.db.query("UPDATE domains SET status='synced', zone_id=?, dns_record_id=COALESCE(?, dns_record_id) WHERE id=?").run(r.zoneId, r.createdRecordId, id),
            (e) => this.store.db.query("UPDATE domains SET status='error', error=? WHERE id=?").run((e as Error).message, id),
          );
        }
        log(`preview: created ${name} for pull request #${pr.number} (${pr.title})`);
      }
      const seen = child.spec!.previewOf!;
      if (seen.sha === pr.sha && seen.pr === pr.number) continue;
      if (this.deploys.busy(project.id, project.name)) continue; // try again next round
      const branchMoved = child.spec!.branch !== pr.headRef;
      this.store.updateService(child.id, { spec: { ...child.spec!, branch: pr.headRef, previewOf: { ...seen, sha: pr.sha, title: pr.title.slice(0, 120) } }, envDirty: branchMoved || child.envDirty });
      this.deploys.start(project, { kind: "deploy", services: [child.name] });
      log(`preview: deploying ${child.name} at ${pr.sha.slice(0, 8)}`);
    }
  }

  async syncAll(log?: (l: string) => void) {
    for (const p of this.store.listProjects())
      for (const s of this.store.listServices(p.id)) {
        if (!s.spec?.preview?.enabled) continue;
        try {
          await this.sync(s, log);
        } catch (e) {
          log?.(`preview: ${p.name}/${s.name}: ${(e as Error).message}`);
        }
      }
  }

  /** Stop and forget one preview: its containers, its address and its record. Volumes stay on disk. */
  async remove(child: ServiceRow, projectName: string, log: (l: string) => void = () => {}) {
    for (const d of this.domainsOf(child.id)) {
      if (d.zoneId) await this.cloudflare.unpublish(d, d.dnsRecordId ? { zoneId: d.zoneId, id: d.dnsRecordId } : null).catch(() => {});
    }
    const names = findServiceContainers(await this.engine.listContainers(), projectName, child.name).map((k) => k.name);
    if (names.length) await this.engine.removeContainers(names);
    this.store.deleteService(child.id);
    this.store.audit("previews", "preview.remove", `${projectName}/${child.name}`);
    log(`preview: removed ${child.name}`);
  }
}
