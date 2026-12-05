import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  PodmanEngine,
  SecretBox,
  discoverComposeProjects,
  loadOrCreateBox,
  run,
  runDoctor,
  LABEL,
  type ContainerInfo,
  type Platform,
} from "@circe/core";

/**
 * Phase 0 spikes, runnable from the real binary on the real PC:
 *   circe spike --project pava --workdir C:\pava-hardware
 * Read-only: it never starts, stops, builds or removes anything. Paste the output back.
 */
export async function runSpikes(opts: { project?: string; workdir?: string; container?: string }, platform: Platform): Promise<string> {
  const out: string[] = [];
  const say = (s = ""): void => {
    out.push(s);
  };
  const tag = (ok: boolean | "info", msg: string) => say(`  ${ok === "info" ? "[info]" : ok ? "[PASS]" : "[FAIL]"} ${msg}`);
  const section = async (title: string, fn: () => Promise<void>) => {
    say(`\n== ${title}`);
    const t0 = performance.now();
    try {
      await fn();
    } catch (e) {
      tag(false, `threw: ${(e as Error).message}`);
    }
    say(`  (${Math.round(performance.now() - t0)} ms)`);
  };

  const engine = new PodmanEngine();
  say(`Circe spike report ${new Date().toISOString()}`);
  say(`os=${process.platform} arch=${process.arch} bun=${Bun.version} exec=${process.execPath}`);

  let containers: ContainerInfo[] = [];

  await section("Engine and compose provider", async () => {
    const v = await engine.version();
    tag(!!v.client, `podman client ${v.client || "?"}, server ${v.server ?? "?"}`);
    tag(!!v.compose, `compose: ${v.compose ?? "not found"}`);
    tag(await engine.ready(), "podman info answers");
    containers = await engine.listContainers();
    tag(true, `${containers.length} container(s) visible`);
    if (platform.os !== "linux") {
      const m = await run("podman", ["machine", "list", "--format", "json"], { timeoutMs: 20_000 });
      try {
        for (const x of JSON.parse(m.stdout || "[]")) {
          say(`  machine ${x.Name}: running=${x.Running} cpus=${x.CPUs} memory=${x.Memory} disk=${x.DiskSize} rootful=${x.Rootful ?? "?"} vmtype=${x.VMType ?? "?"}`);
        }
      } catch {
        tag("info", "could not parse `podman machine list`");
      }
    }
  });

  await section("Spike 8: adopt a running compose project (read only)", async () => {
    const found = discoverComposeProjects(containers);
    tag(found.length > 0, `compose projects found: ${found.map((p) => p.name).join(", ") || "none"}`);
    const p = found.find((x) => x.name === opts.project) ?? found[0];
    if (!p) return;
    say(`  project ${p.name}`);
    say(`    working_dir : ${p.workdir || "(label missing)"}`);
    say(`    config_files: ${p.configFiles.join(", ") || "(label missing)"}`);
    say(`    env_file    : ${p.envFile ?? "(none)"}`);
    for (const s of p.services) say(`    service ${s.name}: image=${s.image} after=[${s.dependsOn.join(",")}] health=${s.hasHealthcheck} containers=${s.containers.join(",")}`);

    const workdir = opts.workdir ?? p.workdir;
    const target = { projectName: p.name, workdir, files: p.configFiles, envFile: p.envFile };

    // Would `compose up` recreate anything? Compare compose's own hash with the label on each container.
    const hashes = await engine.compose.configHashes(target);
    if (Object.keys(hashes).length === 0) {
      tag("info", "`compose config --hash` gave nothing: cannot predict recreation (not fatal)");
    } else {
      for (const s of p.services) {
        const want = hashes[s.name];
        const have = s.configHash;
        const same = !!want && want === have;
        tag(same ? true : "info", `${s.name}: config hash ${same ? "matches the running container (up would NOT recreate it)" : `differs (label ${have?.slice(0, 12)} vs now ${want?.slice(0, 12)}): up may recreate it`}`);
      }
    }
  });

  await section("Spike 2: compose JSON output", async () => {
    const p = discoverComposeProjects(containers).find((x) => x.name === opts.project) ?? discoverComposeProjects(containers)[0];
    if (!p) return tag("info", "no project to read");
    const cfg = await engine.compose.config({ projectName: p.name, workdir: opts.workdir ?? p.workdir, files: p.configFiles, envFile: p.envFile });
    const names = Object.keys(cfg.services);
    tag(names.length > 0, `parsed ${names.length} service(s): ${names.join(", ")}`);
    for (const n of names) {
      const s = cfg.services[n]!;
      say(`    ${n}: build=${s.build ? "yes" : "no"} healthcheck=${s.healthcheck ? "yes" : "no"} restart=${s.restart ?? "-"} container_name=${s.container_name ?? "-"}`);
    }
  });

  await section("Spike 3: streaming from Bun (logs, events, stats) and clean shutdown", async () => {
    const target = opts.container ?? containers.find((c) => c.state === "running")?.name;
    if (!target) return tag("info", "no running container to stream from");
    const count = async () => {
      const r =
        process.platform === "win32"
          ? await run("tasklist", ["/FI", "IMAGENAME eq podman.exe", "/NH"])
          : await run("sh", ["-c", "pgrep -c -x podman || true"]);
      return process.platform === "win32" ? r.stdout.split("\n").filter((l) => /podman\.exe/i.test(l)).length : Number(r.stdout.trim() || 0);
    };
    const before = await count();

    const ac = new AbortController();
    let lines = 0;
    const t0 = performance.now();
    let first = -1;
    const timer = setTimeout(() => ac.abort(), 4000);
    for await (const _ of engine.logs(target, { follow: true, tail: 50, signal: ac.signal })) {
      if (first < 0) first = performance.now() - t0;
      lines++;
    }
    clearTimeout(timer);
    const stopMs = Math.round(performance.now() - t0 - 4000);
    await Bun.sleep(1000);
    const after = await count();
    tag(lines > 0, `logs ${target}: ${lines} line(s), first after ${Math.round(first)} ms, loop ended ${stopMs} ms after abort`);
    tag(after <= before, `podman processes before=${before} after abort=${after} (more after = leaked child process)`);

    const ev = new AbortController();
    let evCount = 0;
    const evTimer = setTimeout(() => ev.abort(), 3000);
    try {
      for await (const _ of engine.events(ev.signal)) evCount++;
      tag("info", `events stream ran 3 s, ${evCount} event(s), ended cleanly`);
    } catch (e) {
      tag(false, `events: ${(e as Error).message}`);
    }
    clearTimeout(evTimer);

    const t1 = performance.now();
    const st = await run("podman", ["stats", "--no-stream", "--format", "json"], { timeoutMs: 30_000 });
    try {
      const j = JSON.parse(st.stdout);
      tag(Array.isArray(j), `stats --no-stream returned ${Array.isArray(j) ? j.length : 0} row(s) in ${Math.round(performance.now() - t1)} ms`);
    } catch {
      tag(false, `stats JSON not parseable: ${st.stderr.trim().slice(0, 120)}`);
    }
  });

  await section("Spike 4: Podman API socket from Bun", async () => {
    const candidates =
      process.platform === "win32"
        ? ["\\\\.\\pipe\\docker_engine", "\\\\.\\pipe\\podman-machine-default"]
        : [`${process.env.XDG_RUNTIME_DIR ?? "/run/user/1000"}/podman/podman.sock`];
    for (const unix of candidates) {
      try {
        const r = await fetch("http://d/_ping", { unix, signal: AbortSignal.timeout(4000) } as RequestInit);
        tag(r.ok, `${unix} -> HTTP ${r.status} ${(await r.text()).slice(0, 20)}`);
      } catch (e) {
        tag("info", `${unix} -> ${(e as Error).message.slice(0, 100)} (CLI stays the default; not fatal)`);
      }
    }
  });

  await section("Spike 5: secret key protection", async () => {
    const dir = await mkdtemp(join(tmpdir(), "circe-spike-"));
    try {
      const store = platform.keyStore(dir);
      const key = SecretBox.newKey();
      const t0 = performance.now();
      await store.save(key);
      const back = await store.load();
      const same = !!back && Buffer.from(back).equals(Buffer.from(key));
      tag(same, `${store.describe}: save and load round trip ${Math.round(performance.now() - t0)} ms`);
      const raw = await Bun.file(join(dir, platform.os === "windows" ? "master.key.dpapi" : "master.key")).text();
      const plain = raw.trim() === Buffer.from(key).toString("base64");
      tag(platform.os === "windows" ? !plain : "info", plain ? "key file holds the raw key (expected on Linux, wrong on Windows)" : "key file is not the raw key (protected)");
      const box = await loadOrCreateBox(store);
      tag((await box.open(await box.seal("ok"))) === "ok", "seal and open with the stored key");
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  await section("Spike 1: starting without anyone at the keyboard", async () => {
    const al = await platform.autologon();
    tag(al === "yes" ? true : "info", `Windows auto sign-in: ${al}`);
    if (platform.os === "windows") {
      const q = await run("schtasks", ["/Query", "/FO", "LIST"], { timeoutMs: 30_000 });
      const names = [...q.stdout.matchAll(/TaskName:\s+\\?(.+)/g)].map((m) => m[1]!.trim()).filter((n) => /pava|circe|reploy/i.test(n));
      tag("info", `related scheduled tasks: ${names.join(", ") || "none"}`);
    }
  });

  await section("Host checks (same as the This PC page)", async () => {
    for (const c of await runDoctor(engine, platform)) tag(c.status === "pass" ? true : c.status === "fail" ? false : "info", `${c.label}: ${c.detail}`);
  });

  say("\nNothing was started, stopped, built or removed.");
  return out.join("\n");
}

export { LABEL };
