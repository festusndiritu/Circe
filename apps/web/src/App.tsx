import { useEffect, useState, type FormEvent } from "react";
import { api, setUnauthorizedHandler } from "./api";
import { Adopt, Dashboard, Deployment, Host, Logs, Project } from "./pages";
import { Banner } from "./ui";

interface AuthState {
  setupRequired: boolean;
  authenticated: boolean;
  username: string | null;
  version: string;
}

function useHash() {
  const [h, setH] = useState(location.hash || "#/");
  useEffect(() => {
    const f = () => setH(location.hash || "#/");
    addEventListener("hashchange", f);
    return () => removeEventListener("hashchange", f);
  }, []);
  return h;
}

function AuthForm({ setup, onDone }: { setup: boolean; onDone: () => void }) {
  const [username, setUsername] = useState(setup ? "admin" : "");
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await api(setup ? "/api/auth/setup" : "/api/auth/login", { username, password });
      onDone();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <form className="card auth" onSubmit={submit}>
      <h1>{setup ? "Welcome to Reploy" : "Sign in"}</h1>
      <p className="muted" style={{ marginTop: 0 }}>
        {setup ? "Create the admin account for this PC. It stays on this machine." : "Reploy control panel"}
      </p>
      {error ? <Banner tone="bad">{error}</Banner> : null}
      <div className="field">
        <label htmlFor="u">Username</label>
        <input id="u" type="text" autoComplete="username" value={username} onChange={(e) => setUsername(e.target.value)} autoFocus />
      </div>
      <div className="field">
        <label htmlFor="p">Password</label>
        <input id="p" type="password" autoComplete={setup ? "new-password" : "current-password"} value={password} onChange={(e) => setPassword(e.target.value)} />
        {setup ? <div className="hint">At least 10 characters. A few random words is fine.</div> : null}
      </div>
      <button className="primary" disabled={busy || !username || !password} type="submit">
        {setup ? "Create account" : "Sign in"}
      </button>
    </form>
  );
}

export default function App() {
  const [auth, setAuth] = useState<AuthState | null>(null);
  const hash = useHash();

  const refresh = () =>
    api<AuthState>("/api/auth/state")
      .then(setAuth)
      .catch(() => setAuth({ setupRequired: false, authenticated: false, username: null, version: "" }));

  useEffect(() => {
    setUnauthorizedHandler(() => setAuth((a) => (a ? { ...a, authenticated: false } : a)));
    refresh();
  }, []);

  if (!auth) return null;
  if (auth.setupRequired || !auth.authenticated) {
    return (
      <div className="shell">
        <AuthForm setup={auth.setupRequired} onDone={refresh} />
      </div>
    );
  }

  const [, route = "", arg = ""] = hash.replace(/^#/, "").split("/");
  let page;
  switch (route) {
    case "p":
      page = <Project id={arg} key={arg} />;
      break;
    case "d":
      page = <Deployment id={arg} key={arg} />;
      break;
    case "l":
      page = <Logs id={arg} key={arg} />;
      break;
    case "adopt":
      page = <Adopt />;
      break;
    case "host":
      page = <Host />;
      break;
    default:
      page = <Dashboard />;
  }
  const current = route === "host" ? "host" : route === "adopt" ? "adopt" : "projects";

  return (
    <div className="shell">
      <header className="topbar">
        <a className="brand" href="#/">
          <span className="brand-mark" aria-hidden>
            R
          </span>
          Reploy
        </a>
        <nav className="nav" aria-label="Main">
          <a href="#/" aria-current={current === "projects" ? "page" : undefined}>
            Projects
          </a>
          <a href="#/host" aria-current={current === "host" ? "page" : undefined}>
            This PC
          </a>
        </nav>
        <div className="who">
          <span>{auth.username}</span>
          <button
            className="small"
            onClick={async () => {
              await api("/api/auth/logout", {});
              refresh();
            }}
          >
            Sign out
          </button>
        </div>
      </header>
      <main>{page}</main>
    </div>
  );
}
