import { FakeEngine } from "@reploy/core";

/** A pretend Pava stack, so the UI can be developed and demoed with no Podman installed. */
export function demoEngine(): FakeEngine {
  const e = new FakeEngine();
  e.seedProject({ projectName: "pava", workdir: "/srv/pava-hardware", files: ["/srv/pava-hardware/compose.yaml"] }, [
    { name: "db", image: "docker.io/library/postgres:18", healthcheck: true },
    { name: "api", build: true, healthcheck: true, dependsOn: ["db"] },
    { name: "web", build: true, dependsOn: ["api"] },
    { name: "tunnel", image: "docker.io/cloudflare/cloudflared:latest", dependsOn: ["web", "api"] },
    { name: "caddy", build: true, dependsOn: ["web", "api"] },
  ]);
  return e;
}
