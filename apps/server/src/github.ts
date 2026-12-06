import type { SecretBox } from "@circe/core";
import type { Fetch } from "./cloudflare.ts";
import type { Store } from "./store.ts";

export interface GhRepo {
  fullName: string;
  private: boolean;
  defaultBranch: string;
  cloneUrl: string;
  pushedAt: string | null;
  description: string | null;
}

export type DevicePoll = { status: "pending" | "slow" } | { status: "ok"; login: string } | { status: "denied" | "expired" };

const API = "https://api.github.com";
const WEB = "https://github.com";
/** `repo` reads private repositories; nothing here writes to a repository. */
const SCOPE = "repo";
/** owner/name. "." and ".." are refused as either part so a name can never walk out of the URL. */
export const REPO_NAME = /^(?!\.{1,2}\/)[A-Za-z0-9_.-]{1,100}\/(?!\.{1,2}$)[A-Za-z0-9_.-]{1,100}$/;

/** GitHub sign-in (device flow, or a pasted token) and repository lookups. The token is sealed in the settings table. */
export class GitHub {
  private device: { code: string; expiresAt: number; interval: number; lastPoll: number } | null = null;
  private states = new Map<string, number>();
  private repoCache: { at: number; value: GhRepo[] } | null = null;

  constructor(
    private readonly store: Store,
    private readonly box: SecretBox,
    private readonly fetcher: Fetch = (u, i) => fetch(u, i),
    private readonly now: () => number = () => Date.now(),
  ) {}

  settings() {
    return {
      clientId: this.store.getSetting("gh.clientId") ?? "",
      connected: !!this.store.getSetting("gh.token"),
      login: this.store.getSetting("gh.login") ?? "",
      hasSecret: !!this.store.getSetting("gh.clientSecret"),
    };
  }

  setClientId(id: string) {
    const v = id.trim();
    if (v && !/^[A-Za-z0-9._-]{10,40}$/.test(v)) throw new Error("that does not look like a GitHub OAuth client ID (it is about 20 characters, like Ov23li...)");
    this.store.setSetting("gh.clientId", v);
  }

  async setClientSecret(secret: string) {
    const v = secret.trim();
    if (!v) return;
    if (!/^[A-Za-z0-9_-]{20,80}$/.test(v)) throw new Error("that does not look like a GitHub client secret (about 40 characters)");
    this.store.setSetting("gh.clientSecret", await this.box.seal(v));
  }

  /** The address GitHub sends the browser back to. It must be registered, exactly, on the OAuth App. */
  static callback(origin: string) {
    return `${origin}/api/github/callback`;
  }

  /** Where to send the browser to sign in. The state ties the way back to this request. */
  authorizeUrl(redirectUri: string): string {
    const clientId = this.store.getSetting("gh.clientId");
    if (!clientId || !this.store.getSetting("gh.clientSecret")) throw new Error("Add the client ID and client secret first");
    const now = this.now();
    for (const [k, t] of this.states) if (t < now) this.states.delete(k);
    const state = crypto.randomUUID().replace(/-/g, "");
    this.states.set(state, now + 10 * 60_000);
    return `${WEB}/login/oauth/authorize?${new URLSearchParams({ client_id: clientId, redirect_uri: redirectUri, scope: SCOPE, state, allow_signup: "false" })}`;
  }

  /** GitHub sent the browser back with a code. Trade it for a token and keep it. */
  async finishWeb(code: string, state: string, redirectUri: string): Promise<string> {
    const exp = this.states.get(state);
    this.states.delete(state);
    if (!exp || exp < this.now()) throw new Error("that sign-in link is old or was not started here. Try again.");
    const secret = this.store.getSetting("gh.clientSecret");
    if (!secret) throw new Error("the client secret is missing");
    const res = await this.fetcher(`${WEB}/login/oauth/access_token`, {
      method: "POST",
      headers: { accept: "application/json", "content-type": "application/json", "user-agent": "Circe" },
      body: JSON.stringify({ client_id: this.store.getSetting("gh.clientId"), client_secret: await this.box.open(secret), code, redirect_uri: redirectUri }),
    });
    const j = (await res.json().catch(() => ({}))) as { access_token?: string; error?: string; error_description?: string };
    if (!j.access_token) throw new Error(j.error_description ?? j.error ?? `GitHub answered ${res.status}`);
    return this.save(j.access_token);
  }

  async token(): Promise<string | null> {
    const sealed = this.store.getSetting("gh.token");
    return sealed ? this.box.open(sealed) : null;
  }

  disconnect() {
    for (const k of ["gh.token", "gh.login"]) this.store.db.query("DELETE FROM settings WHERE key=?").run(k);
    this.device = null;
    this.repoCache = null;
  }

  private async call<T>(path: string, token?: string | null): Promise<{ data: T; link: string | null }> {
    const t = token ?? (await this.token());
    if (!t) throw new Error("GitHub is not connected");
    const res = await this.fetcher(`${API}${path}`, {
      headers: { accept: "application/vnd.github+json", authorization: `Bearer ${t}`, "x-github-api-version": "2022-11-28", "user-agent": "Circe" },
    });
    if (res.status === 401) throw new Error("GitHub rejected the token. Connect again.");
    if (!res.ok) throw new Error(`GitHub answered ${res.status}: ${((await res.json().catch(() => ({}))) as { message?: string }).message ?? "no details"}`);
    return { data: (await res.json()) as T, link: res.headers.get("link") };
  }

  private async save(token: string) {
    const { data } = await this.call<{ login: string }>("/user", token);
    this.store.setSetting("gh.token", await this.box.seal(token));
    this.store.setSetting("gh.login", data.login);
    this.repoCache = null;
    return data.login;
  }

  /** The fallback: a fine-grained token with read-only Contents access, pasted by hand. */
  async connectWithToken(token: string) {
    const t = token.trim();
    if (!/^[A-Za-z0-9_]{20,255}$/.test(t)) throw new Error("that does not look like a GitHub token (it starts with github_pat_ or ghp_)");
    return this.save(t);
  }

  async startDevice() {
    const clientId = this.store.getSetting("gh.clientId");
    if (!clientId) throw new Error("Add your GitHub OAuth client ID first, or use a token instead");
    const res = await this.fetcher(`${WEB}/login/device/code`, {
      method: "POST",
      headers: { accept: "application/json", "content-type": "application/json", "user-agent": "Circe" },
      body: JSON.stringify({ client_id: clientId, scope: SCOPE }),
    });
    const j = (await res.json().catch(() => ({}))) as { device_code?: string; user_code?: string; verification_uri?: string; expires_in?: number; interval?: number; error_description?: string; error?: string };
    if (!res.ok || !j.device_code) {
      if (j.error === "device_flow_disabled") throw new Error("Device flow is off for this OAuth app. Open the app on GitHub and tick Enable Device Flow.");
      throw new Error(j.error_description ?? j.error ?? `GitHub answered ${res.status}`);
    }
    const interval = Math.max(j.interval ?? 5, 1);
    this.device = { code: j.device_code, expiresAt: this.now() + (j.expires_in ?? 900) * 1000, interval, lastPoll: 0 };
    return { userCode: j.user_code!, verificationUri: j.verification_uri ?? `${WEB}/login/device`, expiresIn: j.expires_in ?? 900, interval };
  }

  /** Ask GitHub whether the person has approved. Safe to call more often than GitHub allows: it just says pending. */
  async pollDevice(): Promise<DevicePoll> {
    const d = this.device;
    if (!d) return { status: "expired" };
    if (this.now() > d.expiresAt) return (this.device = null), { status: "expired" };
    if (this.now() - d.lastPoll < d.interval * 1000) return { status: "pending" };
    d.lastPoll = this.now();
    const res = await this.fetcher(`${WEB}/login/oauth/access_token`, {
      method: "POST",
      headers: { accept: "application/json", "content-type": "application/json", "user-agent": "Circe" },
      body: JSON.stringify({ client_id: this.store.getSetting("gh.clientId"), device_code: d.code, grant_type: "urn:ietf:params:oauth:grant-type:device_code" }),
    });
    const j = (await res.json().catch(() => ({}))) as { access_token?: string; error?: string; interval?: number };
    if (j.access_token) {
      this.device = null;
      return { status: "ok", login: await this.save(j.access_token) };
    }
    switch (j.error) {
      case "authorization_pending":
        return { status: "pending" };
      case "slow_down":
        d.interval = j.interval ?? d.interval + 5;
        return { status: "slow" };
      case "access_denied":
        this.device = null;
        return { status: "denied" };
      case "expired_token":
        this.device = null;
        return { status: "expired" };
      default:
        throw new Error(j.error ? `GitHub said: ${j.error}` : `GitHub answered ${res.status}`);
    }
  }

  async repos(q = ""): Promise<GhRepo[]> {
    if (!this.repoCache || this.now() - this.repoCache.at > 60_000) {
      const all: GhRepo[] = [];
      for (let page = 1; page <= 5; page++) {
        const { data } = await this.call<any[]>(`/user/repos?per_page=100&sort=pushed&affiliation=owner,collaborator,organization_member&page=${page}`);
        for (const r of data) all.push({ fullName: r.full_name, private: !!r.private, defaultBranch: r.default_branch ?? "main", cloneUrl: r.clone_url, pushedAt: r.pushed_at ?? null, description: r.description ?? null });
        if (data.length < 100) break;
      }
      this.repoCache = { at: this.now(), value: all };
    }
    const needle = q.trim().toLowerCase();
    return needle ? this.repoCache.value.filter((r) => r.fullName.toLowerCase().includes(needle)) : this.repoCache.value;
  }

  /** Open pull requests from branches of the same repository. Forks are left out: their code must not run with your secrets. */
  async pulls(fullName: string): Promise<{ number: number; title: string; headRef: string; sha: string }[]> {
    if (!REPO_NAME.test(fullName)) throw new Error("that is not a repository name like owner/app");
    const { data } = await this.call<any[]>(`/repos/${fullName}/pulls?state=open&sort=updated&direction=desc&per_page=50`);
    return data
      .filter((p) => p.head?.repo?.full_name?.toLowerCase() === fullName.toLowerCase())
      .map((p) => ({ number: p.number, title: String(p.title ?? ""), headRef: p.head.ref, sha: p.head.sha }));
  }

  async branches(fullName: string): Promise<string[]> {
    if (!REPO_NAME.test(fullName)) throw new Error("that is not a repository name like owner/app");
    const { data } = await this.call<{ name: string }[]>(`/repos/${fullName}/branches?per_page=100`);
    return data.map((b) => b.name);
  }
}
