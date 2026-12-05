import { Database } from "bun:sqlite";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";

/** Append-only. Never edit an old entry: add a new one, so existing installs upgrade cleanly. */
const MIGRATIONS: string[] = [
  `
  CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);

  CREATE TABLE users (
    id INTEGER PRIMARY KEY,
    username TEXT NOT NULL UNIQUE,
    pass_hash TEXT NOT NULL,
    failed INTEGER NOT NULL DEFAULT 0,
    locked_until INTEGER NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL
  );

  CREATE TABLE sessions (
    token_hash TEXT PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    created_at INTEGER NOT NULL,
    expires_at INTEGER NOT NULL
  );

  CREATE TABLE projects (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL UNIQUE,
    workdir TEXT NOT NULL,
    config_files TEXT NOT NULL DEFAULT '[]',
    env_file TEXT,
    desired TEXT NOT NULL DEFAULT 'running',
    adopted INTEGER NOT NULL DEFAULT 0,
    git_pull INTEGER NOT NULL DEFAULT 1,
    backup_cmd TEXT,
    created_at INTEGER NOT NULL
  );

  CREATE TABLE services (
    id TEXT PRIMARY KEY,
    project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    desired TEXT NOT NULL DEFAULT 'running',
    deployable INTEGER NOT NULL DEFAULT 0,
    depends_on TEXT NOT NULL DEFAULT '[]',
    UNIQUE (project_id, name)
  );

  CREATE TABLE deployments (
    id TEXT PRIMARY KEY,
    project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    kind TEXT NOT NULL,
    status TEXT NOT NULL,
    services TEXT NOT NULL,
    commit_before TEXT,
    commit_after TEXT,
    error TEXT,
    rollback_of TEXT,
    started_at INTEGER NOT NULL,
    finished_at INTEGER
  );

  CREATE TABLE deployment_logs (
    deployment_id TEXT NOT NULL REFERENCES deployments(id) ON DELETE CASCADE,
    seq INTEGER NOT NULL,
    ts INTEGER NOT NULL,
    line TEXT NOT NULL,
    PRIMARY KEY (deployment_id, seq)
  );

  CREATE TABLE audit (
    id INTEGER PRIMARY KEY,
    ts INTEGER NOT NULL,
    username TEXT,
    action TEXT NOT NULL,
    target TEXT,
    detail TEXT
  );
  `,
  `
  ALTER TABLE services ADD COLUMN env_dirty INTEGER NOT NULL DEFAULT 0;

  CREATE TABLE env_vars (
    service_id TEXT NOT NULL REFERENCES services(id) ON DELETE CASCADE,
    key TEXT NOT NULL,
    value TEXT NOT NULL,
    scope TEXT NOT NULL DEFAULT 'runtime',
    updated_at INTEGER NOT NULL,
    PRIMARY KEY (service_id, key, scope)
  );

  CREATE TABLE domains (
    id TEXT PRIMARY KEY,
    service_id TEXT NOT NULL REFERENCES services(id) ON DELETE CASCADE,
    host TEXT NOT NULL,
    path TEXT NOT NULL DEFAULT '/',
    port INTEGER NOT NULL,
    target TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'pending',
    error TEXT,
    dns_record_id TEXT,
    zone_id TEXT,
    created_at INTEGER NOT NULL,
    UNIQUE (host, path)
  );

  CREATE TABLE backup_jobs (
    id TEXT PRIMARY KEY,
    service_id TEXT NOT NULL REFERENCES services(id) ON DELETE CASCADE,
    database TEXT NOT NULL,
    schedule TEXT NOT NULL,
    hour INTEGER NOT NULL DEFAULT 0,
    weekday INTEGER NOT NULL DEFAULT 0,
    keep INTEGER NOT NULL DEFAULT 7,
    remote TEXT,
    enabled INTEGER NOT NULL DEFAULT 1,
    next_run INTEGER
  );

  CREATE TABLE backup_runs (
    id TEXT PRIMARY KEY,
    job_id TEXT REFERENCES backup_jobs(id) ON DELETE SET NULL,
    service_id TEXT NOT NULL REFERENCES services(id) ON DELETE CASCADE,
    database TEXT NOT NULL,
    status TEXT NOT NULL,
    file TEXT,
    size INTEGER,
    offsite TEXT,
    error TEXT,
    started_at INTEGER NOT NULL,
    finished_at INTEGER
  );
  `,
  `ALTER TABLE projects ADD COLUMN description TEXT;`,
  `
  CREATE TABLE environments (
    id TEXT PRIMARY KEY,
    project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    UNIQUE (project_id, name)
  );
  INSERT INTO environments(id, project_id, name, created_at) SELECT 'e_' || id, id, 'production', created_at FROM projects;

  ALTER TABLE services ADD COLUMN environment_id TEXT;
  UPDATE services SET environment_id = 'e_' || project_id;
  ALTER TABLE services ADD COLUMN spec TEXT;
  ALTER TABLE services ADD COLUMN created_at INTEGER NOT NULL DEFAULT 0;
  UPDATE services SET created_at = (SELECT created_at FROM projects WHERE projects.id = services.project_id);
  ALTER TABLE services ADD COLUMN autodeploy INTEGER NOT NULL DEFAULT 0;
  ALTER TABLE services ADD COLUMN clean_cache INTEGER NOT NULL DEFAULT 0;
  ALTER TABLE services ADD COLUMN webhook_token TEXT;

  ALTER TABLE projects ADD COLUMN tags TEXT NOT NULL DEFAULT '[]';
  ALTER TABLE projects ADD COLUMN retention INTEGER NOT NULL DEFAULT 3;
  ALTER TABLE deployments ADD COLUMN title TEXT;

  CREATE TABLE shared_vars (
    environment_id TEXT NOT NULL REFERENCES environments(id) ON DELETE CASCADE,
    key TEXT NOT NULL,
    value TEXT NOT NULL,
    updated_at INTEGER NOT NULL,
    PRIMARY KEY (environment_id, key)
  );

  CREATE TABLE ssh_keys (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL UNIQUE,
    public_key TEXT NOT NULL,
    private_key TEXT NOT NULL,
    created_at INTEGER NOT NULL
  );
  `,
  `
  CREATE TABLE schedules (
    id TEXT PRIMARY KEY,
    service_id TEXT NOT NULL REFERENCES services(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    cron TEXT NOT NULL,
    command TEXT NOT NULL,
    enabled INTEGER NOT NULL DEFAULT 1,
    next_run INTEGER,
    created_at INTEGER NOT NULL
  );
  CREATE TABLE schedule_runs (
    id TEXT PRIMARY KEY,
    schedule_id TEXT NOT NULL REFERENCES schedules(id) ON DELETE CASCADE,
    status TEXT NOT NULL,
    output TEXT,
    started_at INTEGER NOT NULL,
    finished_at INTEGER
  );
  CREATE TABLE volume_backups (
    id TEXT PRIMARY KEY,
    service_id TEXT NOT NULL REFERENCES services(id) ON DELETE CASCADE,
    volume TEXT NOT NULL,
    schedule TEXT NOT NULL,
    hour INTEGER NOT NULL DEFAULT 0,
    weekday INTEGER NOT NULL DEFAULT 0,
    keep INTEGER NOT NULL DEFAULT 7,
    remote TEXT,
    enabled INTEGER NOT NULL DEFAULT 1,
    next_run INTEGER
  );
  CREATE TABLE volume_backup_runs (
    id TEXT PRIMARY KEY,
    job_id TEXT REFERENCES volume_backups(id) ON DELETE SET NULL,
    service_id TEXT NOT NULL REFERENCES services(id) ON DELETE CASCADE,
    volume TEXT NOT NULL,
    status TEXT NOT NULL,
    file TEXT,
    size INTEGER,
    offsite TEXT,
    error TEXT,
    started_at INTEGER NOT NULL,
    finished_at INTEGER
  );
  CREATE TABLE patches (
    id TEXT PRIMARY KEY,
    service_id TEXT NOT NULL REFERENCES services(id) ON DELETE CASCADE,
    path TEXT NOT NULL,
    kind TEXT NOT NULL,
    content TEXT NOT NULL DEFAULT '',
    enabled INTEGER NOT NULL DEFAULT 1,
    created_at INTEGER NOT NULL,
    UNIQUE (service_id, path)
  );
  `,
];

export function openDb(path: string): Database {
  if (path !== ":memory:") mkdirSync(dirname(path), { recursive: true });
  const db = new Database(path, { create: true });
  db.exec("PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;");
  const current = (db.query("PRAGMA user_version").get() as { user_version: number }).user_version;
  for (let v = current; v < MIGRATIONS.length; v++) {
    db.transaction(() => {
      db.exec(MIGRATIONS[v]!);
      db.exec(`PRAGMA user_version = ${v + 1}`);
    })();
  }
  return db;
}
