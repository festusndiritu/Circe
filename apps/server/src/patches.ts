import { mkdir, rm, writeFile } from "node:fs/promises";
import { dirname, join, normalize, resolve, sep } from "node:path";
import { newId } from "@circe/core";
import type { Store } from "./store.ts";

export interface PatchRow {
  id: string;
  serviceId: string;
  path: string;
  kind: "replace" | "delete";
  content: string;
  enabled: boolean;
}

/** A path inside the repository: relative, no `..`, never inside .git. */
export function cleanPatchPath(p: string): string {
  const v = normalize(p.trim().replace(/\\/g, "/")).replace(/^\.\//, "");
  if (!v || v === "." || v.startsWith("/") || /^[A-Za-z]:/.test(v) || v.split("/").includes("..") || v.split("/")[0]!.toLowerCase() === ".git") throw new Error("use a path inside the repository, like Dockerfile or config/app.conf");
  if (v.length > 300) throw new Error("that path is too long");
  return v;
}

/**
 * Files changed in the checkout just before the build, without touching the repository: a different Dockerfile, a
 * production config, a file left out. The clone is reset on every deploy, so a patch always applies to fresh code.
 */
export class Patches {
  constructor(private readonly store: Store) {}

  list(serviceId: string): PatchRow[] {
    return (this.store.db.query("SELECT * FROM patches WHERE service_id=? ORDER BY path").all(serviceId) as any[]).map((r) => ({ id: r.id, serviceId: r.service_id, path: r.path, kind: r.kind, content: r.content, enabled: !!r.enabled }));
  }

  save(o: { id?: string; serviceId: string; path: string; kind: "replace" | "delete"; content: string; enabled: boolean }): PatchRow {
    const path = cleanPatchPath(o.path);
    if (o.kind !== "replace" && o.kind !== "delete") throw new Error("a patch either replaces a file or deletes it");
    if (o.content.length > 512 * 1024) throw new Error("the file is larger than 512 KB");
    const clash = this.list(o.serviceId).find((p) => p.path === path && p.id !== o.id);
    if (clash) throw new Error("this service already patches that file. Edit the existing patch.");
    const id = o.id ?? newId("h");
    if (o.id) {
      const r = this.store.db.query("UPDATE patches SET path=?, kind=?, content=?, enabled=? WHERE id=? AND service_id=?").run(path, o.kind, o.kind === "delete" ? "" : o.content, o.enabled ? 1 : 0, id, o.serviceId);
      if (!r.changes) throw new Error("no such patch");
    } else {
      this.store.db.query("INSERT INTO patches(id,service_id,path,kind,content,enabled,created_at) VALUES(?,?,?,?,?,?,?)").run(id, o.serviceId, path, o.kind, o.kind === "delete" ? "" : o.content, o.enabled ? 1 : 0, Date.now());
    }
    return this.list(o.serviceId).find((p) => p.id === id)!;
  }

  remove(id: string) {
    this.store.db.query("DELETE FROM patches WHERE id=?").run(id);
  }

  /** Apply the enabled patches of a service to its checkout at `dir`. Returns what was done, one line each. */
  async apply(serviceId: string, dir: string): Promise<string[]> {
    const done: string[] = [];
    const root = resolve(dir);
    for (const p of this.list(serviceId).filter((x) => x.enabled)) {
      const target = resolve(join(root, p.path));
      if (!target.startsWith(root + sep)) throw new Error(`patch ${p.path} points outside the repository`);
      if (p.kind === "delete") {
        await rm(target, { force: true, recursive: true });
        done.push(`patch: deleted ${p.path}`);
      } else {
        await mkdir(dirname(target), { recursive: true });
        await writeFile(target, p.content);
        done.push(`patch: replaced ${p.path} (${p.content.length} bytes)`);
      }
    }
    return done;
  }
}
