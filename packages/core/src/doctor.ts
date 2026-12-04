import { readFile, statfs } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { run, which } from "./proc.ts";
import type { Platform } from "./platform.ts";
import type { Engine } from "./types.ts";

export type CheckStatus = "pass" | "warn" | "fail" | "info";

export interface Check {
  id: string;
  label: string;
  status: CheckStatus;
  detail: string;
  fix?: string;
}

/** Host health checks: the checklist from MIGRATION.md, as code. */
export async function runDoctor(engine: Engine, platform: Platform): Promise<Check[]> {
  const out: Check[] = [];
  const add = (c: Check) => out.push(c);

  // Podman present
  const podman = await which("podman");
  if (!podman) {
    add({
      id: "podman",
      label: "Podman installed",
      status: "fail",
      detail: "podman was not found on PATH",
      fix: platform.os === "windows" ? "Install Podman Desktop (it sets up WSL2 and Podman)." : "Install podman with your package manager.",
    });
    return out;
  }
  const v = await engine.version();
  add({ id: "podman", label: "Podman installed", status: "pass", detail: `client ${v.client || "?"}${v.server ? `, server ${v.server}` : ""}` });

  // Engine reachable
  const ready = await engine.ready();
  add({
    id: "engine",
    label: "Engine reachable",
    status: ready ? "pass" : "fail",
    detail: ready ? "podman info answered" : "podman info failed",
    fix: ready ? undefined : platform.os === "linux" ? "Check that podman works for your user: podman info" : "Run: podman machine start",
  });

  // Compose provider
  add({
    id: "compose",
    label: "Compose provider",
    status: v.compose ? "pass" : "fail",
    detail: v.compose ?? "podman compose version failed",
    fix: v.compose ? undefined : "Install docker-compose (Podman Desktop offers it) or podman-compose.",
  });
  if (v.compose && /podman-compose/i.test(v.compose)) {
    add({
      id: "compose-json",
      label: "Compose JSON output",
      status: "warn",
      detail: "podman-compose does not support `config --format json`; Reploy prefers the docker-compose provider",
    });
  }

  // Podman machine (VM platforms)
  if (platform.os !== "linux") {
    const m = await run("podman", ["machine", "list", "--format", "json"], { timeoutMs: 15_000 });
    try {
      const list = JSON.parse(m.stdout || "[]") as any[];
      const running = list.find((x) => x.Running);
      add({
        id: "machine",
        label: "Podman machine running",
        status: running ? "pass" : "warn",
        detail: running ? `${running.Name} (${running.Memory ?? "?"} memory, ${running.CPUs ?? "?"} CPUs)` : "no machine is running",
        fix: running ? undefined : "Reploy will start it at boot; to start it now run: podman machine start",
      });
    } catch {
      add({ id: "machine", label: "Podman machine running", status: "warn", detail: "could not read podman machine list" });
    }
  }

  add({
    id: "git",
    label: "Git installed",
    status: (await which("git")) ? "pass" : "warn",
    detail: (await which("git")) ? "found" : "git not found; needed to deploy from repositories",
    fix: (await which("git")) ? undefined : "Install Git for Windows.",
  });
  add({
    id: "rclone",
    label: "rclone (offsite backups)",
    status: (await which("rclone")) ? "pass" : "info",
    detail: (await which("rclone")) ? "found" : "not installed; only needed for offsite backups",
  });

  if (platform.os === "windows") {
    const al = await platform.autologon();
    add({
      id: "autologon",
      label: "Windows signs in automatically",
      status: al === "yes" ? "pass" : al === "no" ? "warn" : "info",
      detail:
        al === "yes"
          ? "AutoAdminLogon is on, so the stack returns after a restart or power cut"
          : al === "no"
            ? "AutoAdminLogon is off: after a restart the PC waits at the login screen and your apps stay down"
            : "could not read the setting",
      fix: al === "no" ? "Use Sysinternals Autologon, or netplwiz." : undefined,
    });

    // WSL memory limits
    try {
      const cfg = await readFile(join(process.env.USERPROFILE ?? homedir(), ".wslconfig"), "utf8");
      const mem = /^\s*memory\s*=\s*(\S+)/im.exec(cfg)?.[1];
      add({ id: "wslconfig", label: "WSL memory limit", status: mem ? "pass" : "warn", detail: mem ? `memory=${mem}` : ".wslconfig has no memory= line" });
    } catch {
      add({
        id: "wslconfig",
        label: "WSL memory limit",
        status: "warn",
        detail: "no .wslconfig: WSL may take up to half of the PC's RAM",
        fix: "Create %UserProfile%\\.wslconfig with [wsl2] memory=4GB, then run: wsl --shutdown",
      });
    }
  }

  // Disk
  try {
    const p = platform.os === "windows" ? (process.env.SystemDrive ?? "C:") + "\\" : "/";
    const s = await statfs(p);
    const freeGb = (Number(s.bavail) * Number(s.bsize)) / 1024 ** 3;
    add({
      id: "disk",
      label: "Free disk space",
      status: freeGb < 5 ? "fail" : freeGb < 15 ? "warn" : "pass",
      detail: `${freeGb.toFixed(1)} GB free on ${p}`,
      fix: freeGb < 15 ? "Prune old images, or move the Podman machine to a bigger drive." : undefined,
    });
  } catch {
    add({ id: "disk", label: "Free disk space", status: "info", detail: "could not read disk space" });
  }

  return out;
}
