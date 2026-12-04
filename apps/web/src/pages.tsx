import { useEffect, useState } from "react";
import {
  ago,
  api,
  useLoad,
  useStatusFeed,
  type DeploymentView,
  type ProjectSummary,
  type ProjectView,
  type ServiceView,
  type StatusSnapshot,
} from "./api";
import { Banner, Chip, Dot, LogView, useToast } from "./ui";

export const go = (hash: string) => (location.hash = hash);

/* ------------------------------------------------------------------ Dashboard */

export function Dashboard() {
  const { data, error, reload } = useLoad<ProjectSummary[]>(() => api("/api/projects"));
  const [live, setLive] = useState<Record<string, StatusSnapshot>>({});
  useStatusFeed((list) => setLive(Object.fromEntries(list.map((p) => [p.id, p]))));

  if (error) return <Banner tone="bad">{error}</Banner>;
  if (!data) return <p className="muted">Loading...</p>;

  return (
    <>
      <div className="page-head">
        <div>
          <h1>Projects</h1>
          <p className="muted sub">Everything Reploy manages on this PC.</p>
        </div>
        <div className="actions">
          <a className="btn" href="#/adopt">
            Adopt a running project
          </a>
        </div>
      </div>

      {data.length === 0 ? (
        <div className="card empty">
          <h2>Nothing here yet</h2>
          <p className="muted">
            Reploy can take over a compose project that is already running, without restarting it. Your apps keep running the whole time.
          </p>
          <p>
            <a className="btn primary" href="#/adopt">
              Find running projects
            </a>
          </p>
        </div>
      ) : (
        <div className="grid">
          {data.map((p) => {
            const l = live[p.id];
            const status = l?.deploying ? "building" : (l?.status ?? p.status);
            return (
              <a key={p.id} className="card project-card" href={`#/p/${p.id}`}>
                <h3>
                  {p.name} <Chip status={status} />
                </h3>
                <div className="muted small mono">{p.workdir}</div>
                <div className="dots">
                  {p.services.map((s) => (
                    <span key={s.id} className="dot-label">
                      <Dot status={l?.services.find((x) => x.id === s.id)?.status ?? s.status} />
                      {s.name}
                    </span>
                  ))}
                </div>
                <div className="muted small" style={{ marginTop: 12 }}>
                  {p.lastDeployment ? (
                    <>
                      Last deploy {ago(p.lastDeployment.startedAt)}: {p.lastDeployment.status.replace("_", " ")}
                    </>
                  ) : (
                    "No deployments yet"
                  )}
                </div>
              </a>
            );
          })}
        </div>
      )}
      <button className="link small" style={{ marginTop: 16 }} onClick={reload}>
        Refresh
      </button>
    </>
  );
}

/* ---------------------------------------------------------------------- Adopt */

interface Discovered {
  name: string;
  workdir: string;
  adopted: boolean;
  services: { name: string; dependsOn: string[]; image: string }[];
}

export function Adopt() {
  const { data, error } = useLoad<Discovered[]>(() => api("/api/discover"));
  const [backup, setBackup] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);

  async function adopt(name: string) {
    setBusy(name);
    setErr(null);
    try {
      const r = await api<{ id: string }>("/api/projects/adopt", { name, backupCmd: backup[name] ?? "" });
      go(`#/p/${r.id}`);
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy(null);
    }
  }

  return (
    <>
      <div className="page-head">
        <div>
          <h1>Adopt a running project</h1>
          <p className="muted sub">Reploy reads the project from Podman and starts managing it. No container is stopped, rebuilt or recreated.</p>
        </div>
      </div>
      {error ? <Banner tone="bad">{error}</Banner> : null}
      {err ? <Banner tone="bad">{err}</Banner> : null}
      {data && data.length === 0 ? (
        <div className="card empty">
          <h2>No compose projects found</h2>
          <p className="muted">Start your project with compose first (for example `podman compose up -d`), then come back.</p>
        </div>
      ) : null}
      {data?.map((p) => (
        <div className="card" key={p.name} style={{ marginBottom: 14 }}>
          <div className="page-head" style={{ marginBottom: 8 }}>
            <div>
              <h2 style={{ marginBottom: 2 }}>{p.name}</h2>
              <div className="muted small mono">{p.workdir || "folder unknown"}</div>
            </div>
            {p.adopted ? <Chip status="running" /> : null}
          </div>
          <p className="small muted">{p.services.map((s) => s.name).join(", ")}</p>
          {p.adopted ? (
            <p className="small muted">Already managed.</p>
          ) : (
            <>
              <div className="field">
                <label htmlFor={`b-${p.name}`}>Command to run before each deploy (optional)</label>
                <input
                  id={`b-${p.name}`}
                  type="text"
                  placeholder=".\deploy\backup-pava.ps1"
                  value={backup[p.name] ?? ""}
                  onChange={(e) => setBackup({ ...backup, [p.name]: e.target.value })}
                />
                <div className="hint">Runs in the project folder. If it fails, the deploy stops before anything changes. Use it for your database backup.</div>
              </div>
              <button className="primary" disabled={busy === p.name} onClick={() => adopt(p.name)}>
                {busy === p.name ? "Adopting..." : "Adopt"}
              </button>
            </>
          )}
        </div>
      ))}
    </>
  );
}

/* -------------------------------------------------------------------- Project */

export function Project({ id }: { id: string }) {
  const { data, error, reload } = useLoad<ProjectView>(() => api(`/api/projects/${id}`), [id]);
  const toast = useToast();
  const [busy, setBusy] = useState<string | null>(null);

  // Refresh when the live feed says something changed for this project.
  useStatusFeed((list) => {
    const mine = list.find((p) => p.id === id);
    if (!mine || !data) return;
    const sig = (x: { status: string; services: { id: string; status: string }[] }) => x.status + x.services.map((s) => s.status).join(",");
    if (sig(mine) !== sig({ status: data.status, services: data.services })) reload();
  });

  async function run(key: string, path: string, body?: unknown, method?: string) {
    setBusy(key);
    try {
      const r = await api(path, body ?? (method ? undefined : {}), method);
      reload();
      return r;
    } catch (e) {
      toast.show((e as Error).message);
    } finally {
      setBusy(null);
    }
  }

  async function deploy() {
    const r = (await run("deploy", `/api/projects/${id}/deploy`, {})) as { id: string } | undefined;
    if (r?.id) go(`#/d/${r.id}`);
  }

  async function rollback(target: DeploymentView) {
    const ok = confirm(
      `Switch back to the version from deployment ${target.id.slice(-6)}?\n\nThis does not undo database migrations that ran since then.`,
    );
    if (!ok) return;
    const r = (await run("rollback", `/api/projects/${id}/rollback`, { targetDeployId: target.id })) as { id: string } | undefined;
    if (r?.id) go(`#/d/${r.id}`);
  }

  if (error) return <Banner tone="bad">{error}</Banner>;
  if (!data) return <p className="muted">Loading...</p>;
  const p = data;
  const latestLive = p.deployments.find((d) => d.status === "live");

  return (
    <>
      <div className="page-head">
        <div>
          <h1>
            {p.name} <Chip status={p.deploying ? "building" : p.status} />
          </h1>
          <div className="muted small mono sub">{p.workdir}</div>
        </div>
        <div className="actions">
          <button className="primary" disabled={!!busy || p.deploying} onClick={deploy}>
            {p.deploying ? "Deploying..." : "Deploy"}
          </button>
          <button disabled={!!busy} onClick={() => run("restart", `/api/projects/${id}/restart`)}>
            Restart all
          </button>
          {p.status === "stopped" ? (
            <button disabled={!!busy} onClick={() => run("start", `/api/projects/${id}/start`)}>
              Start all
            </button>
          ) : (
            <button
              className="danger"
              disabled={!!busy}
              onClick={() => confirm(`Stop every service in ${p.name}?`) && run("stop", `/api/projects/${id}/stop`)}
            >
              Stop all
            </button>
          )}
        </div>
      </div>

      <div className="card">
        <h2>Services</h2>
        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                <th>Service</th>
                <th>Status</th>
                <th>Image</th>
                <th>Deploys</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {p.services.map((s) => (
                <ServiceRow key={s.id} s={s} busy={busy} run={run} />
              ))}
            </tbody>
          </table>
        </div>
        <p className="hint">&ldquo;Deploys&rdquo; services are rebuilt from source on each deploy. Everything else is left alone.</p>
      </div>

      <div className="card">
        <h2>Deployments</h2>
        {p.deployments.length === 0 ? (
          <p className="muted">No deployments yet. Press Deploy to pull, build and replace the ticked services.</p>
        ) : (
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>When</th>
                  <th>Result</th>
                  <th>What</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {p.deployments.map((d) => (
                  <tr key={d.id}>
                    <td>
                      <a href={`#/d/${d.id}`}>{ago(d.startedAt)}</a>
                    </td>
                    <td>
                      <Chip status={d.status} />
                    </td>
                    <td className="small">
                      {d.kind === "rollback" ? "Rollback" : "Deploy"} {d.services.join(", ")}
                      {d.commitAfter ? <span className="muted mono"> {d.commitAfter.slice(0, 8)}</span> : null}
                      {d.error ? <div className="muted">{d.error}</div> : null}
                    </td>
                    <td className="row-actions">
                      {d.kind === "deploy" && d.status === "live" && d.id !== latestLive?.id ? (
                        <button className="small" disabled={!!busy || p.deploying} onClick={() => rollback(d)}>
                          Roll back to this
                        </button>
                      ) : null}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      <ProjectSettings p={p} onSaved={reload} toast={toast.show} />
      {toast.node}
    </>
  );
}

function ServiceRow({
  s,
  busy,
  run,
}: {
  s: ServiceView;
  busy: string | null;
  run: (key: string, path: string, body?: unknown, method?: string) => Promise<unknown>;
}) {
  const image = s.containers[0]?.image.replace(/^docker\.io\/(library\/)?/, "") ?? "";
  const ports = s.containers[0]?.ports.filter((p) => p.hostPort).map((p) => `${p.hostPort}`) ?? [];
  const stopped = s.status === "stopped" || s.status === "missing";
  return (
    <tr>
      <td>
        <strong>{s.name}</strong>
        {ports.length ? <div className="muted small mono">:{ports.join(", :")}</div> : null}
      </td>
      <td>
        <Chip status={s.status} />
      </td>
      <td className="small mono">{image}</td>
      <td>
        <label style={{ display: "inline-flex", gap: 6, alignItems: "center", fontWeight: 400, marginBottom: 0 }}>
          <input
            type="checkbox"
            checked={s.deployable}
            onChange={(e) => run(`dep-${s.id}`, `/api/services/${s.id}`, { deployable: e.target.checked }, "PATCH")}
            aria-label={`Rebuild ${s.name} on deploy`}
          />
        </label>
      </td>
      <td className="row-actions">
        <a className="btn small" href={`#/l/${s.id}`}>
          Logs
        </a>
        {stopped ? (
          <button className="small" disabled={!!busy} onClick={() => run(`s-${s.id}`, `/api/services/${s.id}/start`)}>
            Start
          </button>
        ) : (
          <>
            <button className="small" disabled={!!busy} onClick={() => run(`r-${s.id}`, `/api/services/${s.id}/restart`)}>
              Restart
            </button>
            <button className="small danger" disabled={!!busy} onClick={() => run(`x-${s.id}`, `/api/services/${s.id}/stop`)}>
              Stop
            </button>
          </>
        )}
      </td>
    </tr>
  );
}

function ProjectSettings({ p, onSaved, toast }: { p: ProjectView; onSaved: () => void; toast: (m: string) => void }) {
  const [backup, setBackup] = useState(p.backupCmd ?? "");
  const [gitPull, setGitPull] = useState(p.gitPull);
  const dirty = backup !== (p.backupCmd ?? "") || gitPull !== p.gitPull;

  async function save() {
    try {
      await api(`/api/projects/${p.id}`, { backupCmd: backup, gitPull }, "PATCH");
      toast("Saved");
      onSaved();
    } catch (e) {
      toast((e as Error).message);
    }
  }
  async function forget() {
    if (!confirm(`Stop managing ${p.name}? Its containers keep running.`)) return;
    await api(`/api/projects/${p.id}`, undefined, "DELETE");
    go("#/");
  }

  return (
    <div className="card">
      <h2>Deploy settings</h2>
      <div className="field">
        <label style={{ display: "flex", gap: 8, alignItems: "center", fontWeight: 500 }}>
          <input type="checkbox" checked={gitPull} onChange={(e) => setGitPull(e.target.checked)} />
          Run <code>git pull</code> in the project folder before building
        </label>
      </div>
      <div className="field">
        <label htmlFor="backup">Run before each deploy</label>
        <input id="backup" type="text" value={backup} placeholder="Nothing" onChange={(e) => setBackup(e.target.value)} />
        <div className="hint">If this fails, the deploy stops and nothing is changed.</div>
      </div>
      <div className="actions">
        <button className="primary" disabled={!dirty} onClick={save}>
          Save
        </button>
        <button className="link" onClick={forget}>
          Stop managing this project
        </button>
      </div>
    </div>
  );
}

/* ----------------------------------------------------------------- Deployment */

export function Deployment({ id }: { id: string }) {
  const [lines, setLines] = useState<{ ts?: number; text: string }[]>([]);
  const [status, setStatus] = useState("queued");
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState(false);
  const { data } = useLoad<DeploymentView>(() => api(`/api/deployments/${id}`), [id, done]);

  useEffect(() => {
    setLines([]);
    setDone(false);
    const es = new EventSource(`/api/deployments/${id}/stream`);
    es.onmessage = (e) => {
      const m = JSON.parse(e.data);
      if (m.type === "line") setLines((l) => [...l, { ts: m.ts, text: m.line }]);
      else {
        setStatus(m.status);
        setError(m.error ?? null);
        if (m.done) {
          setDone(true);
          es.close();
        }
      }
    };
    es.onerror = () => es.close();
    return () => es.close();
  }, [id]);

  const projectId = data?.projectId;
  return (
    <>
      <div className="page-head">
        <div>
          <h1>
            Deployment <Chip status={status} />
          </h1>
          <div className="muted small sub">{data ? `${data.kind === "rollback" ? "Rollback" : "Deploy"} of ${data.services.join(", ")}, started ${ago(data.startedAt)}` : ""}</div>
        </div>
        <div className="actions">
          {projectId ? (
            <a className="btn" href={`#/p/${projectId}`}>
              Back to project
            </a>
          ) : null}
        </div>
      </div>
      {error ? <Banner tone={status === "rolled_back" ? "warn" : "bad"}>{error}</Banner> : null}
      <LogView lines={lines} />
    </>
  );
}

/* ------------------------------------------------------------------- Logs */

export function Logs({ id }: { id: string }) {
  const [lines, setLines] = useState<{ text: string }[]>([]);
  const [follow, setFollow] = useState(true);
  const [note, setNote] = useState<string | null>(null);

  useEffect(() => {
    setLines([]);
    setNote(null);
    const es = new EventSource(`/api/services/${id}/logs?follow=${follow ? 1 : 0}&tail=300`);
    let buf: { text: string }[] = [];
    const flush = setInterval(() => {
      if (buf.length) {
        const add = buf;
        buf = [];
        setLines((l) => [...l, ...add].slice(-3000));
      }
    }, 250);
    es.onmessage = (e) => buf.push({ text: e.data });
    es.addEventListener("end", (e) => {
      const msg = (e as MessageEvent).data;
      if (msg) setNote(msg);
      es.close();
    });
    es.addEventListener("error", (e) => {
      const d = (e as MessageEvent).data;
      if (d) setNote(d);
    });
    return () => {
      clearInterval(flush);
      es.close();
    };
  }, [id, follow]);

  return (
    <>
      <div className="page-head">
        <div>
          <h1>Logs</h1>
          <div className="muted small sub">Last 300 lines, then live.</div>
        </div>
        <div className="actions">
          <label style={{ display: "inline-flex", gap: 6, alignItems: "center", fontWeight: 500, marginBottom: 0 }}>
            <input type="checkbox" checked={follow} onChange={(e) => setFollow(e.target.checked)} /> Follow
          </label>
          <button onClick={() => history.back()}>Back</button>
        </div>
      </div>
      {note ? <Banner>{note}</Banner> : null}
      <LogView lines={lines} />
    </>
  );
}

/* ------------------------------------------------------------------- Host */

interface HostInfo {
  os: string;
  engine: string;
  version: { client: string; server?: string; compose?: string } | null;
  checks: { id: string; label: string; status: string; detail: string; fix?: string }[];
}

export function Host() {
  const { data, error, reload } = useLoad<HostInfo>(() => api("/api/host?refresh=1"));
  return (
    <>
      <div className="page-head">
        <div>
          <h1>This PC</h1>
          <p className="muted sub">Is this machine ready to be a server?</p>
        </div>
        <div className="actions">
          <button onClick={reload}>Check again</button>
        </div>
      </div>
      {error ? <Banner tone="bad">{error}</Banner> : null}
      {!data && !error ? <p className="muted">Checking...</p> : null}
      {data ? (
        <div className="card">
          {data.checks.map((c) => (
            <div className="check" key={c.id}>
              <div>
                <Chip status={c.status === "pass" ? "running" : c.status === "fail" ? "failed" : c.status === "warn" ? "warn" : "stopped"} />
              </div>
              <div>
                <strong>{c.label}</strong>
                <div className="muted small">{c.detail}</div>
                {c.fix && c.status !== "pass" ? <div className="small">{c.fix}</div> : null}
              </div>
            </div>
          ))}
        </div>
      ) : null}
    </>
  );
}
