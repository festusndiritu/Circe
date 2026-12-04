import { appendFileSync, existsSync, mkdirSync, renameSync, statSync } from "node:fs";
import { join } from "node:path";

let file: string | null = null;

/** Log to the console and to <dataDir>/reploy.log (the exe runs with no console window at logon). */
export function initLogger(dataDir: string) {
  mkdirSync(dataDir, { recursive: true });
  file = join(dataDir, "reploy.log");
  try {
    if (existsSync(file) && statSync(file).size > 5 * 1024 * 1024) renameSync(file, join(dataDir, "reploy.old.log"));
  } catch {}
}

export function log(msg: string) {
  const line = `${new Date().toISOString()}  ${msg}`;
  console.log(line);
  if (file) {
    try {
      appendFileSync(file, line + "\n");
    } catch {}
  }
}
