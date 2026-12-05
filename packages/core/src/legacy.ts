import { existsSync } from "node:fs";
import { join } from "node:path";

/**
 * The app used to be called Reploy. Existing installs keep working: their data stays where it is (the database
 * holds absolute paths, so moving the folder would break them), and images tagged under the old name can still
 * be rolled back to.
 */
export const LEGACY = { slug: "reploy", name: "Reploy" } as const;

/** `base/current`, unless only `base/legacy` exists, in which case that one is kept. */
export function preferExisting(base: string, current: string, legacy: string): string {
  const now = join(base, current);
  const old = join(base, legacy);
  return !existsSync(now) && existsSync(old) ? old : now;
}
