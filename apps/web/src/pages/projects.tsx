import { ArrowLeft, Plus } from "lucide-react";
import { useEffect, useState } from "react";
import { ago, api, useLoad, useStatusFeed, type DeploymentView, type ProjectSummary, type ProjectView, type StatusSnapshot } from "@/api";
import { Blank, Dot, Empty, Field, LogView, Mono, PageHeader, Pending, SearchInput, StatusBadge } from "@/components/common";
import { useCrumbs } from "@/components/shell";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { FilterMenu, Select } from "@/components/ui/dropdown";
import { Input } from "@/components/ui/input";
import { err, go, matches, options, passes } from "./shared";

export function Projects() {
  const { data, error } = useLoad<ProjectSummary[]>(() => api("/api/projects"));
  const [live, setLive] = useState<Record<string, StatusSnapshot>>({});
  const [q, setQ] = useState("");
  const [sort, setSort] = useState("name");
  const [status, setStatus] = useState<string[]>([]);
  useStatusFeed((list) => setLive(Object.fromEntries(list.map((p) => [p.id, p]))));
  useCrumbs([{ label: "Projects" }]);
  if (!data) return <Pending error={error} />;

  const rows = data.map((p) => ({ ...p, status: live[p.id]?.deploying ? "building" : (live[p.id]?.status ?? p.status) }));
  const shown = rows
    .filter((p) => matches(q, p.name, p.workdir) && passes(status, p.status))
    .sort((a, b) => (sort === "recent" ? (b.lastDeployment?.startedAt ?? 0) - (a.lastDeployment?.startedAt ?? 0) : a.name.localeCompare(b.name)));

  return (
    <>
      <PageHeader title="Projects" sub="Everything Reploy manages on this PC.">
        <Button asChild>
          <a href="#/adopt">
            <Plus /> Adopt project
          </a>
        </Button>
      </PageHeader>
      {data.length === 0 ? (
        <Empty title="Nothing here yet">
          <p>Reploy can take over a compose project that is already running, without restarting it.</p>
        </Empty>
      ) : (
        <div className="grid gap-4">
          <div className="flex flex-wrap gap-2">
            <SearchInput value={q} onChange={setQ} placeholder="Filter projects..." />
            <Select prefix="Sort:" value={sort} onChange={setSort} options={[{ value: "name", label: "Name" }, { value: "recent", label: "Recently deployed" }]} />
            <FilterMenu label="statuses" options={options(rows.map((p) => p.status))} selected={status} onChange={setStatus} />
          </div>
          <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
            {shown.map((p) => (
              <a key={p.id} href={`#/p/${p.id}`} className="group rounded-xl outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50">
                <Card className="h-full gap-3 transition-colors group-hover:border-foreground/30">
                  <CardHeader className="flex-row items-center justify-between gap-2">
                    <CardTitle className="truncate text-base">{p.name}</CardTitle>
                    <StatusBadge status={p.status} />
                  </CardHeader>
                  <CardContent className="grid gap-3">
                    <Mono className="truncate">{p.workdir}</Mono>
                    <div className="flex flex-wrap gap-x-3 gap-y-1 text-xs text-muted-foreground">
                      {p.services.map((s) => (
                        <span key={s.id} className="inline-flex items-center gap-1.5">
                          <Dot status={live[p.id]?.services.find((x) => x.id === s.id)?.status ?? s.status} />
                          {s.name}
                        </span>
                      ))}
                    </div>
                    <p className="text-xs text-muted-foreground">
                      {p.lastDeployment ? `Last deploy ${ago(p.lastDeployment.startedAt)}: ${p.lastDeployment.status.replace("_", " ")}` : "No deployments yet"}
                    </p>
                  </CardContent>
                </Card>
              </a>
            ))}
          </div>
          {shown.length === 0 ? <Blank>No project matches these filters.</Blank> : null}
        </div>
      )}
    </>
  );
}

interface Discovered {
  name: string;
  workdir: string;
  adopted: boolean;
  services: { name: string }[];
}

export function Adopt() {
  const { data, error } = useLoad<Discovered[]>(() => api("/api/discover"));
  const [backup, setBackup] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState<string | null>(null);

  async function adopt(name: string) {
    setBusy(name);
    try {
      go(`#/p/${(await api<{ id: string }>("/api/projects/adopt", { name, backupCmd: backup[name] ?? "" })).id}`);
    } catch (e) {
      err(e);
      setBusy(null);
    }
  }

  useCrumbs([{ label: "Projects", href: "#/" }, { label: "Adopt" }]);
  if (!data) return <Pending error={error} />;
  return (
    <>
      <PageHeader title="Adopt a running project" sub="Reploy reads the project from Podman and starts managing it. No container is stopped, rebuilt or recreated." />
      {data.length === 0 ? (
        <Empty title="No compose projects found">
          <p>Start your project with compose first (for example `podman compose up -d`), then come back.</p>
        </Empty>
      ) : (
        <div className="grid gap-4">
          {data.map((p) => (
            <Card key={p.name}>
              <CardHeader className="flex-row items-start justify-between gap-2">
                <div className="grid gap-1.5">
                  <CardTitle>{p.name}</CardTitle>
                  <Mono>{p.workdir || "folder unknown"}</Mono>
                </div>
                {p.adopted ? <StatusBadge status="running" /> : null}
              </CardHeader>
              <CardContent className="grid gap-4">
                <p className="text-sm text-muted-foreground">{p.services.map((s) => s.name).join(", ")}</p>
                {p.adopted ? (
                  <p className="text-sm text-muted-foreground">Already managed.</p>
                ) : (
                  <>
                    <Field
                      label="Command to run before each deploy (optional)"
                      id={`b-${p.name}`}
                      hint="Runs in the project folder. If it fails, the deploy stops before anything changes. Use it for your database backup."
                    >
                      <Input id={`b-${p.name}`} placeholder=".\deploy\backup-pava.ps1" value={backup[p.name] ?? ""} onChange={(e) => setBackup({ ...backup, [p.name]: e.target.value })} />
                    </Field>
                    <Button className="justify-self-start" disabled={busy === p.name} onClick={() => adopt(p.name)}>
                      {busy === p.name ? "Adopting..." : "Adopt"}
                    </Button>
                  </>
                )}
              </CardContent>
            </Card>
          ))}
        </div>
      )}
    </>
  );
}


type Line = { ts?: number; text: string };

export function Deployment({ id }: { id: string }) {
  const [lines, setLines] = useState<Line[]>([]);
  const [status, setStatus] = useState("queued");
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState(false);
  const { data } = useLoad<DeploymentView>(() => api(`/api/deployments/${id}`), [id, done]);

  useEffect(() => {
    setLines([]);
    setDone(false);
    const es = new EventSource(`/api/deployments/${id}/stream`);
    es.onmessage = (e) => {
      const m = JSON.parse(e.data);
      if (m.type === "line") return setLines((l) => [...l, { ts: m.ts, text: m.line }]);
      setStatus(m.status);
      setError(m.error ?? null);
      if (m.done) (setDone(true), es.close());
    };
    es.onerror = () => es.close();
    return () => es.close();
  }, [id]);

  const { data: project } = useLoad<ProjectView | null>(() => (data ? api(`/api/projects/${data.projectId}`) : Promise.resolve(null)), [data?.projectId]);
  useCrumbs([
    { label: "Projects", href: "#/" },
    ...(project ? [{ label: project.name, href: `#/p/${project.id}` }] : []),
    { label: `Deployment ${id.slice(-6)}` },
  ]);

  return (
    <>
      <PageHeader
        title={<>Deployment <StatusBadge status={status} /></>}
        sub={data ? `${data.kind === "rollback" ? "Rollback" : "Deploy"} of ${data.services.join(", ")}, started ${ago(data.startedAt)}` : undefined}
      >
        {data ? (
          <Button variant="outline" asChild>
            <a href={`#/p/${data.projectId}`}>
              <ArrowLeft /> Back to {project?.name ?? "project"}
            </a>
          </Button>
        ) : null}
      </PageHeader>
      {error ? <Alert className="mb-4" variant={status === "rolled_back" ? "warning" : "destructive"}>{error}</Alert> : null}
      <LogView lines={lines} />
    </>
  );
}

