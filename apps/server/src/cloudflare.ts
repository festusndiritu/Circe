import type { SecretBox } from "@reploy/core";
import type { Store } from "./store.ts";

export type Fetch = (url: string, init?: RequestInit) => Promise<Response>;

export interface IngressRule {
  hostname?: string;
  path?: string;
  service: string;
  [k: string]: unknown;
}

export interface Route {
  host: string;
  path: string;
  target: string;
}

const API = "https://api.cloudflare.com/client/v4";
export const cfPath = (path: string) => (path === "/" ? undefined : `^${path.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`);
const same = (r: IngressRule, host: string, path: string) => r.hostname === host && (r.path || undefined) === cfPath(path);

/** Insert or replace one rule. Path rules go before the host's catch-all; the global catch-all stays last. */
export function withRule(ingress: IngressRule[], route: Route): IngressRule[] {
  const rules = ingress.filter((r) => r.hostname && !same(r, route.host, route.path));
  const fallback = ingress.find((r) => !r.hostname) ?? { service: "http_status:404" };
  const rule: IngressRule = { hostname: route.host, service: route.target, ...(cfPath(route.path) ? { path: cfPath(route.path) } : {}) };
  const bare = rules.findIndex((r) => r.hostname === route.host && !r.path);
  if (rule.path && bare >= 0) rules.splice(bare, 0, rule);
  else rules.push(rule);
  return [...rules, fallback];
}

export class Cloudflare {
  constructor(
    private readonly store: Store,
    private readonly box: SecretBox,
    private readonly fetcher: Fetch = (u, i) => fetch(u, i),
  ) {}

  settings() {
    return {
      accountId: this.store.getSetting("cf.account") ?? "",
      tunnelId: this.store.getSetting("cf.tunnel") ?? "",
      hasToken: !!this.store.getSetting("cf.token"),
    };
  }
  get configured() {
    const s = this.settings();
    return !!(s.accountId && s.tunnelId && s.hasToken);
  }
  async save(o: { accountId: string; tunnelId: string; token?: string }) {
    const id = /^[A-Za-z0-9-]{8,64}$/;
    if (!id.test(o.accountId) || !id.test(o.tunnelId)) throw new Error("account ID and tunnel ID should be the long IDs from the Cloudflare dashboard");
    if (o.token) this.store.setSetting("cf.token", await this.box.seal(o.token.trim()));
    this.store.setSetting("cf.account", o.accountId);
    this.store.setSetting("cf.tunnel", o.tunnelId);
  }

  private async call<T = any>(path: string, method = "GET", body?: unknown): Promise<T> {
    const sealed = this.store.getSetting("cf.token");
    if (!sealed) throw new Error("connect Cloudflare first (Domains page)");
    const res = await this.fetcher(API + path, {
      method,
      headers: { authorization: `Bearer ${await this.box.open(sealed)}`, "content-type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(20_000),
    });
    const j: any = await res.json().catch(() => null);
    if (!res.ok || !j?.success) throw new Error(`Cloudflare: ${j?.errors?.[0]?.message ?? `request failed (${res.status})`}`);
    return j.result as T;
  }

  private tunnelPath() {
    const s = this.settings();
    return `/accounts/${s.accountId}/cfd_tunnel/${s.tunnelId}/configurations`;
  }
  private async config(): Promise<{ ingress?: IngressRule[]; [k: string]: unknown }> {
    return (await this.call(this.tunnelPath()))?.config ?? {};
  }

  /** Every hostname the tunnel serves, including ones set up by hand. */
  async ingress(): Promise<IngressRule[]> {
    return ((await this.config()).ingress ?? []).filter((r) => r.hostname);
  }

  private async zoneFor(host: string): Promise<string> {
    const parts = host.split(".");
    for (let i = 0; i < parts.length - 1; i++) {
      const z = await this.call<{ id: string }[]>(`/zones?name=${encodeURIComponent(parts.slice(i).join("."))}`);
      if (z[0]) return z[0].id;
    }
    throw new Error(`Cloudflare: no zone on this account covers ${host}`);
  }

  /**
   * Point a hostname at a service. Refuses to take over a route or DNS record that points
   * somewhere else, so anything set up by hand is never overwritten.
   */
  async publish(route: Route, owned: boolean): Promise<{ zoneId: string; createdRecordId: string | null }> {
    const cfg = await this.config();
    const existing = (cfg.ingress ?? []).find((r) => same(r, route.host, route.path));
    if (existing && existing.service !== route.target && !owned) throw new Error(`${route.host} is already routed to ${existing.service} on this tunnel`);

    const zoneId = await this.zoneFor(route.host);
    const content = `${this.settings().tunnelId}.cfargotunnel.com`;
    const records = await this.call<{ id: string; type: string; content: string }[]>(`/zones/${zoneId}/dns_records?name=${encodeURIComponent(route.host)}`);
    const clash = records.find((r) => ["A", "AAAA", "CNAME"].includes(r.type) && r.content !== content);
    if (clash) throw new Error(`${route.host} already has a ${clash.type} record pointing to ${clash.content}`);

    await this.call(this.tunnelPath(), "PUT", { config: { ...cfg, ingress: withRule(cfg.ingress ?? [], route) } });
    let createdRecordId: string | null = null;
    if (!records.some((r) => r.type === "CNAME" && r.content === content)) {
      createdRecordId = (await this.call<{ id: string }>(`/zones/${zoneId}/dns_records`, "POST", { type: "CNAME", name: route.host, content, proxied: true })).id;
    }
    return { zoneId, createdRecordId };
  }

  async unpublish(route: Route, record: { zoneId: string; id: string } | null) {
    const cfg = await this.config();
    const ingress = (cfg.ingress ?? []).filter((r) => !(same(r, route.host, route.path) && r.service === route.target));
    await this.call(this.tunnelPath(), "PUT", { config: { ...cfg, ingress } });
    if (record) await this.call(`/zones/${record.zoneId}/dns_records/${record.id}`, "DELETE");
  }

  /** Does the public URL answer? Any response below 500 counts: a login page or 404 still proves the path works. */
  async check(host: string, path: string): Promise<{ ok: boolean; detail: string }> {
    try {
      const r = await this.fetcher(`https://${host}${path}`, { redirect: "manual", signal: AbortSignal.timeout(10_000) });
      return { ok: r.status < 500, detail: `HTTP ${r.status}` };
    } catch (e) {
      return { ok: false, detail: (e as Error).message };
    }
  }
}
