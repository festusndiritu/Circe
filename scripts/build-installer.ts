/**
 * Build Circe-Setup-<version>.exe with NSIS (makensis runs on Linux too).
 *   bun run build:installer           builds the Windows exes first, then the installer
 *   bun run build:installer --reuse   use the exes already in dist/
 */
import { existsSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";

const root = join(import.meta.dir, "..");
const { version } = JSON.parse(readFileSync(join(root, "package.json"), "utf8")) as { version: string };
const run = (cmd: string[], cwd = root) => {
  const r = Bun.spawnSync(cmd, { cwd, stdout: "inherit", stderr: "inherit" });
  if (r.exitCode !== 0) process.exit(r.exitCode ?? 1);
};

if (!process.argv.includes("--reuse")) run(["bun", "run", "scripts/build.ts", "--target=bun-windows-x64"]);
for (const f of ["circe.exe", "circe-cli.exe"]) if (!existsSync(join(root, "dist", f))) throw new Error(`dist/${f} is missing. Run bun run build:win first.`);
if (!Bun.which("makensis")) throw new Error("makensis not found. Install NSIS (Fedora: sudo dnf install mingw32-nsis; Debian: sudo apt install nsis).");

run(["makensis", "-V2", `-DVERSION=${version}`, "-DDIST=../dist", "installer/circe.nsi"]);
const out = join(root, "dist", `Circe-Setup-${version}.exe`);
console.log(`\nDone: dist/Circe-Setup-${version}.exe (${(statSync(out).size / 1024 / 1024).toFixed(0)} MB)`);
