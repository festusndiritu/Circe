import type { Database } from "bun:sqlite";
import { newId } from "@circe/core";

/** How a service created in Circe runs. Adopted services have none: their compose file is the truth. */
export interface ServiceSpec {
  kind: "app" | "database";
  source: "git" | "docker";
  image?: string;
  repo?: string;
  branch?: string;
  /** Folder inside the repository that holds the Dockerfile. */
  buildPath?: string;
  sshKeyId?: string | null;
  /** The repository comes from the connected GitHub account: clone and check with its token. */
  github?: boolean;
  watchPaths?: string[];
  /** Pull requests of this repository get their own temporary copy of the service. GitHub services only. */
  preview?: { enabled: boolean; domain: string; limit: number };
  /** Set on a temporary copy made for a pull request. */
  previewOf?: { serviceId: string; pr: number; title: string; sha: string };
  submodules?: boolean;
  /** Port the app listens on. Used as the default when adding a domain. */
  port?: number;
  engine?: "postgres" | "mysql" | "mariadb" | "mongo" | "redis";
  dbUser?: string;
  dbName?: string;
  /** Sealed with the secrets box. */
  dbPassword?: string;
  externalPort?: number | null;
}

export interface EnvironmentRow {
  id: string;
  projectId: string;
  name: string;
  createdAt: number;
}

export interface ProjectRow {
  id: string;
  name: string;
  workdir: string;
  configFiles: string[];
  envFile: string | null;
  desired: "running" | "stopped";
  adopted: boolean;
  gitPull: boolean;
  backupCmd: string | null;
  description: string | null;
  tags: string[];
  /** How many old images to keep for rollbacks. */
  retention: number;
  createdAt: number;
}

export interface ServiceRow {
  id: string;
  projectId: string;
  environmentId: string;
  name: string;
  desired: "running" | "stopped";
  deployable: boolean;
  dependsOn: string[];
  envDirty: boolean;
  spec: ServiceSpec | null;
  autodeploy: boolean;
  cleanCache: boolean;
  webhookToken: string | null;
  createdAt: number;
}

export interface DeploymentRow {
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

const toProject = (r: any): ProjectRow => ({
  id: r.id,
  name: r.name,
  workdir: r.workdir,
  configFiles: JSON.parse(r.config_files),
  envFile: r.env_file,
  desired: r.desired,
  adopted: !!r.adopted,
  gitPull: !!r.git_pull,
  backupCmd: r.backup_cmd,
  description: r.description,
  tags: JSON.parse(r.tags ?? "[]"),
  retention: r.retention ?? 3,
  createdAt: r.created_at,
});

const toService = (r: any): ServiceRow => ({
  id: r.id,
  projectId: r.project_id,
  environmentId: r.environment_id,
  name: r.name,
  desired: r.desired,
  deployable: !!r.deployable,
  dependsOn: JSON.parse(r.depends_on),
  envDirty: !!r.env_dirty,
  spec: r.spec ? JSON.parse(r.spec) : null,
  autodeploy: !!r.autodeploy,
  cleanCache: !!r.clean_cache,
  webhookToken: r.webhook_token,
  createdAt: r.created_at,
});

const toDeployment = (r: any): DeploymentRow => ({
  id: r.id,
  projectId: r.project_id,
  kind: r.kind,
  status: r.status,
  services: JSON.parse(r.services),
  commitBefore: r.commit_before,
  commitAfter: r.commit_after,
  title: r.title,
  error: r.error,
  rollbackOf: r.rollback_of,
  startedAt: r.started_at,
  finishedAt: r.finished_at,
});

export class Store {
  constructor(
    readonly db: Database,
    private readonly now: () => number = () => Date.now(),
  ) {}

  // settings
  getSetting(key: string): string | null {
    return (this.db.query("SELECT value FROM settings WHERE key = ?").get(key) as { value: string } | null)?.value ?? null;
  }
  setSetting(key: string, value: string) {
    this.db.query("INSERT INTO settings(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value").run(key, value);
  }

  // projects
  listProjects(): ProjectRow[] {
    return this.db.query("SELECT * FROM projects ORDER BY name").all().map(toProject);
  }
  getProject(id: string): ProjectRow | null {
    const r = this.db.query("SELECT * FROM projects WHERE id = ?").get(id);
    return r ? toProject(r) : null;
  }
  getProjectByName(name: string): ProjectRow | null {
    const r = this.db.query("SELECT * FROM projects WHERE name = ?").get(name);
    return r ? toProject(r) : null;
  }
  createProject(p: {
    name: string;
    workdir: string;
    configFiles: string[];
    envFile?: string;
    adopted: boolean;
    backupCmd?: string;
    description?: string;
    services: { name: string; dependsOn: string[]; deployable: boolean }[];
  }): ProjectRow {
    const id = newId("p");
    const at = this.now();
    this.db.transaction(() => {
      this.db
        .query("INSERT INTO projects(id,name,workdir,config_files,env_file,adopted,backup_cmd,description,created_at) VALUES(?,?,?,?,?,?,?,?,?)")
        .run(id, p.name, p.workdir, JSON.stringify(p.configFiles), p.envFile ?? null, p.adopted ? 1 : 0, p.backupCmd ?? null, p.description?.trim().slice(0, 200) || null, at);
      this.db.query("INSERT INTO environments(id,project_id,name,created_at) VALUES(?,?,?,?)").run(`e_${id}`, id, "production", at);
      for (const s of p.services) {
        this.db
          .query("INSERT INTO services(id,project_id,environment_id,name,deployable,depends_on,created_at) VALUES(?,?,?,?,?,?,?)")
          .run(newId("s"), id, `e_${id}`, s.name, s.deployable ? 1 : 0, JSON.stringify(s.dependsOn), at);
      }
    })();
    return this.getProject(id)!;
  }
  updateProject(id: string, patch: Partial<Pick<ProjectRow, "desired" | "gitPull" | "backupCmd" | "description" | "tags" | "retention">>) {
    if (patch.desired !== undefined) this.db.query("UPDATE projects SET desired=? WHERE id=?").run(patch.desired, id);
    if (patch.gitPull !== undefined) this.db.query("UPDATE projects SET git_pull=? WHERE id=?").run(patch.gitPull ? 1 : 0, id);
    if (patch.backupCmd !== undefined) this.db.query("UPDATE projects SET backup_cmd=? WHERE id=?").run(patch.backupCmd || null, id);
    if (patch.description !== undefined) this.db.query("UPDATE projects SET description=? WHERE id=?").run((patch.description ?? "").trim().slice(0, 200) || null, id);
    if (patch.tags !== undefined) this.db.query("UPDATE projects SET tags=? WHERE id=?").run(JSON.stringify([...new Set(patch.tags.map((t) => t.trim()).filter(Boolean))].slice(0, 12)), id);
    if (patch.retention !== undefined) this.db.query("UPDATE projects SET retention=? WHERE id=?").run(Math.min(Math.max(Math.round(patch.retention), 1), 20), id);
  }
  deleteProject(id: string) {
    this.db.query("DELETE FROM projects WHERE id = ?").run(id);
  }

  // services
  listServices(projectId: string): ServiceRow[] {
    return this.db.query("SELECT * FROM services WHERE project_id = ? ORDER BY name").all(projectId).map(toService);
  }
  getService(id: string): ServiceRow | null {
    const r = this.db.query("SELECT * FROM services WHERE id = ?").get(id);
    return r ? toService(r) : null;
  }
  /** Adds a service created in the UI. Its definition lives in `spec`; Circe renders it into compose. */
  createService(s: { projectId: string; environmentId: string; name: string; spec: ServiceSpec; deployable: boolean }): ServiceRow {
    const id = newId("s");
    this.db
      .query("INSERT INTO services(id,project_id,environment_id,name,deployable,spec,created_at,webhook_token) VALUES(?,?,?,?,?,?,?,?)")
      .run(id, s.projectId, s.environmentId, s.name, s.deployable ? 1 : 0, JSON.stringify(s.spec), this.now(), newId("w") + newId("w"));
    return this.getService(id)!;
  }
  deleteService(id: string) {
    this.db.query("DELETE FROM services WHERE id = ?").run(id);
  }
  getServiceByToken(token: string): ServiceRow | null {
    const r = this.db.query("SELECT * FROM services WHERE webhook_token = ?").get(token);
    return r ? toService(r) : null;
  }
  /** A service's webhook token, created on first use (adopted services have none yet). */
  webhookToken(id: string, rotate = false): string {
    const cur = this.getService(id)?.webhookToken;
    if (cur && !rotate) return cur;
    const token = newId("w") + newId("w");
    this.db.query("UPDATE services SET webhook_token=? WHERE id=?").run(token, id);
    return token;
  }

  // environments
  listEnvironments(projectId: string): EnvironmentRow[] {
    return this.db.query("SELECT id, project_id AS projectId, name, created_at AS createdAt FROM environments WHERE project_id=? ORDER BY created_at, name").all(projectId) as EnvironmentRow[];
  }
  getEnvironment(id: string): EnvironmentRow | null {
    return (this.db.query("SELECT id, project_id AS projectId, name, created_at AS createdAt FROM environments WHERE id=?").get(id) as EnvironmentRow | null) ?? null;
  }
  createEnvironment(projectId: string, name: string): EnvironmentRow {
    const id = newId("e");
    this.db.query("INSERT INTO environments(id,project_id,name,created_at) VALUES(?,?,?,?)").run(id, projectId, name, this.now());
    return this.getEnvironment(id)!;
  }
  renameEnvironment(id: string, name: string) {
    this.db.query("UPDATE environments SET name=? WHERE id=?").run(name, id);
  }
  deleteEnvironment(id: string) {
    this.db.query("DELETE FROM environments WHERE id=?").run(id);
  }

  updateService(id: string, patch: Partial<Pick<ServiceRow, "desired" | "deployable" | "envDirty" | "autodeploy" | "cleanCache" | "spec">>) {
    if (patch.autodeploy !== undefined) this.db.query("UPDATE services SET autodeploy=? WHERE id=?").run(patch.autodeploy ? 1 : 0, id);
    if (patch.cleanCache !== undefined) this.db.query("UPDATE services SET clean_cache=? WHERE id=?").run(patch.cleanCache ? 1 : 0, id);
    if (patch.spec !== undefined) this.db.query("UPDATE services SET spec=? WHERE id=?").run(JSON.stringify(patch.spec), id);
    if (patch.envDirty !== undefined) this.db.query("UPDATE services SET env_dirty=? WHERE id=?").run(patch.envDirty ? 1 : 0, id);
    if (patch.desired !== undefined) this.db.query("UPDATE services SET desired=? WHERE id=?").run(patch.desired, id);
    if (patch.deployable !== undefined) this.db.query("UPDATE services SET deployable=? WHERE id=?").run(patch.deployable ? 1 : 0, id);
  }

  // deployments
  createDeployment(d: { projectId: string; kind: "deploy" | "rollback"; services: string[]; rollbackOf?: string }): DeploymentRow {
    const id = newId("d");
    this.db
      .query("INSERT INTO deployments(id,project_id,kind,status,services,rollback_of,started_at) VALUES(?,?,?,?,?,?,?)")
      .run(id, d.projectId, d.kind, "queued", JSON.stringify(d.services), d.rollbackOf ?? null, this.now());
    return this.getDeployment(id)!;
  }
  getDeployment(id: string): DeploymentRow | null {
    const r = this.db.query("SELECT * FROM deployments WHERE id = ?").get(id);
    return r ? toDeployment(r) : null;
  }
  listDeployments(projectId: string, limit = 30): DeploymentRow[] {
    return this.db.query("SELECT * FROM deployments WHERE project_id = ? ORDER BY started_at DESC, rowid DESC LIMIT ?").all(projectId, limit).map(toDeployment);
  }
  deleteDeployment(id: string) {
    this.db.query("DELETE FROM deployments WHERE id = ?").run(id);
  }
  /** Removes finished deployments of a project (all, or only those that included `service`). Returns how many. */
  clearDeployments(projectId: string, service?: string): number {
    const rows = this.db.query("SELECT id, services FROM deployments WHERE project_id=? AND finished_at IS NOT NULL").all(projectId) as { id: string; services: string }[];
    const drop = rows.filter((r) => !service || (JSON.parse(r.services) as string[]).includes(service));
    for (const r of drop) this.deleteDeployment(r.id);
    return drop.length;
  }
  updateDeployment(id: string, patch: { status?: string; commitBefore?: string; commitAfter?: string; title?: string; error?: string | null; finished?: boolean }) {
    const sets: string[] = [];
    const vals: (string | number | null)[] = [];
    if (patch.status !== undefined) (sets.push("status=?"), vals.push(patch.status));
    if (patch.commitBefore !== undefined) (sets.push("commit_before=?"), vals.push(patch.commitBefore));
    if (patch.commitAfter !== undefined) (sets.push("commit_after=?"), vals.push(patch.commitAfter));
    if (patch.title !== undefined) (sets.push("title=?"), vals.push(patch.title));
    if (patch.error !== undefined) (sets.push("error=?"), vals.push(patch.error));
    if (patch.finished) (sets.push("finished_at=?"), vals.push(this.now()));
    if (!sets.length) return;
    this.db.query(`UPDATE deployments SET ${sets.join(",")} WHERE id=?`).run(...vals, id);
  }
  listAllDeployments(limit = 100): (DeploymentRow & { projectName: string })[] {
    return this.db
      .query("SELECT d.*, p.name AS project_name FROM deployments d JOIN projects p ON p.id = d.project_id ORDER BY d.started_at DESC, d.rowid DESC LIMIT ?")
      .all(limit)
      .map((r: any) => ({ ...toDeployment(r), projectName: r.project_name }));
  }
  /** Deployments left unfinished by a crash or restart can never complete. */
  failStaleDeployments() {
    this.db
      .query("UPDATE deployments SET status='failed', error='Circe stopped while this was running', finished_at=? WHERE finished_at IS NULL")
      .run(this.now());
  }
  appendLog(deploymentId: string, line: string): number {
    const row = this.db.query("SELECT COALESCE(MAX(seq),0)+1 AS n FROM deployment_logs WHERE deployment_id=?").get(deploymentId) as { n: number };
    this.db.query("INSERT INTO deployment_logs(deployment_id,seq,ts,line) VALUES(?,?,?,?)").run(deploymentId, row.n, this.now(), line);
    return row.n;
  }
  getLog(deploymentId: string): { seq: number; ts: number; line: string }[] {
    return this.db.query("SELECT seq,ts,line FROM deployment_logs WHERE deployment_id=? ORDER BY seq").all(deploymentId) as any[];
  }

  // audit
  audit(username: string | null, action: string, target?: string, detail?: string) {
    this.db.query("INSERT INTO audit(ts,username,action,target,detail) VALUES(?,?,?,?,?)").run(this.now(), username, action, target ?? null, detail ?? null);
  }
  listAudit(limit = 100) {
    return this.db.query("SELECT * FROM audit ORDER BY id DESC LIMIT ?").all(limit) as any[];
  }
}
