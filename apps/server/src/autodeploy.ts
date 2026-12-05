import { GitCli, type GitProvider } from "@circe/core";
import type { DeployService } from "./deploys.ts";
import type { Store } from "./store.ts";

/** "22-6" means no automatic deploys from 22:00 until 06:00 (server time). Empty or invalid means never quiet. */
export function inQuietHours(rule: string | null, hour: number): boolean {
  const m = /^(\d{1,2})-(\d{1,2})$/.exec(rule ?? "");
  if (!m) return false;
  const from = Number(m[1]);
  const to = Number(m[2]);
  if (from > 23 || to > 24 || from === to) return false;
  return from < to ? hour >= from && hour < to : hour >= from || hour < to;
}

export interface CheckResult {
  service: string;
  project: string;
  outcome: "deployed" | "unchanged" | "baseline" | "busy" | "quiet" | "error";
  detail?: string;
}

/**
 * Notices new commits by asking the remote where each branch points (`git ls-remote`), so it works behind a router
 * with nothing exposed to the internet. A push starts a normal deployment, which waits its turn in the build queue.
 */
export class AutoDeploy {
  constructor(
    private readonly store: Store,
    private readonly deploys: DeployService,
    private readonly o: {
      git?: GitProvider;
      githubToken: () => Promise<string | null>;
      keyFile: (id: string) => Promise<{ file: string; done: () => Promise<void> } | null>;
      now?: () => Date;
      log?: (line: string) => void;
    },
  ) {}

  quietHours() {
    return this.store.getSetting("autodeploy.quiet") ?? "";
  }
  setQuietHours(rule: string) {
    if (rule && !/^(\d{1,2})-(\d{1,2})$/.test(rule)) throw new Error("use two hours like 22-6");
    this.store.setSetting("autodeploy.quiet", rule);
  }

  /** The commit most recently deployed live for a service, if any. */
  private deployedCommit(projectId: string, service: string): string | null {
    const rows = this.store.db.query("SELECT commit_after, services FROM deployments WHERE project_id=? AND status='live' AND commit_after IS NOT NULL ORDER BY started_at DESC, rowid DESC").all(projectId) as { commit_after: string; services: string }[];
    return rows.find((r) => (JSON.parse(r.services) as string[]).includes(service))?.commit_after ?? null;
  }

  async check(): Promise<CheckResult[]> {
    const out: CheckResult[] = [];
    const git = this.o.git ?? new GitCli();
    if (!git.head) return out;
    const quiet = inQuietHours(this.quietHours(), (this.o.now?.() ?? new Date()).getHours());
    for (const p of this.store.listProjects()) {
      for (const s of this.store.listServices(p.id)) {
        const spec = s.spec;
        if (!s.autodeploy || spec?.source !== "git" || !spec.repo) continue;
        const r: CheckResult = { service: s.name, project: p.name, outcome: "unchanged" };
        out.push(r);
        const key = spec.sshKeyId ? await this.o.keyFile(spec.sshKeyId).catch(() => null) : null;
        try {
          const token = spec.github ? ((await this.o.githubToken()) ?? undefined) : undefined;
          const head = await git.head({ url: spec.repo, branch: spec.branch || "main", keyFile: key?.file, token });
          const seenKey = `autodeploy.seen.${s.id}`;
          let seen = this.store.getSetting(seenKey);
          if (!seen) {
            // First look: start from what is live (or what the branch is now when nothing was deployed yet),
            // so a first deploy is always yours, and later pushes are picked up.
            seen = this.deployedCommit(p.id, s.name) ?? head;
            this.store.setSetting(seenKey, seen);
            r.outcome = "baseline";
          }
          if (seen === head) continue;
          if (quiet) {
            r.outcome = "quiet";
            continue;
          }
          if (this.deploys.busy(p.id, p.name)) {
            r.outcome = "busy";
            continue;
          }
          const d = this.deploys.start(p, { kind: "deploy", services: [s.name] });
          // Remember the commit now, whatever the result: a broken build must not retry every two minutes.
          this.store.setSetting(seenKey, head);
          this.store.audit("autodeploy", "deploy.start", `${p.name}/${s.name}`, `${d.id} at ${head.slice(0, 8)}`);
          this.o.log?.(`autodeploy: ${p.name}/${s.name} has a new commit ${head.slice(0, 8)}, deploying`);
          r.outcome = "deployed";
          r.detail = d.id;
        } catch (e) {
          r.outcome = "error";
          r.detail = (e as Error).message;
        } finally {
          await key?.done();
        }
      }
    }
    return out;
  }
}
