import { ArrowLeft, ArrowRight, Ellipsis, FolderInput, Pencil, Plus, Trash2 } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { ago, api, useLoad, useStatusFeed, type DeploymentView, type ProjectSummary, type ProjectView, type StatusSnapshot } from "@/api";
import { Blank, Dot, Empty, Field, IconButton, LogView, Mono, PageHeader, Pending, SearchInput, StatusBadge } from "@/components/common";
import { useCrumbs } from "@/components/shell";
import { Alert } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { useDeploymentLog } from "@/components/deployments";
import { Stat } from "./service";
import { DeleteProject, ProjectDialog } from "./project";
import { DropdownContent, DropdownItem, DropdownMenu, DropdownSeparator, DropdownTrigger, FilterMenu, Select } from "@/components/ui/dropdown";
import { Input } from "@/components/ui/input";
import { err, go, matches, options, passes } from "./shared";

const WEEK = 7 * 864e5;
const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;
const KIND_LABEL: Record<string, string> = { app: "app", database: "database", proxy: "proxy", tunnel: "tunnel" };

/** The landing page: totals, live service health and the latest deploys. */
export function Home() {
  const projects = useLoad<ProjectSummary[]>(() => api("/api/projects"));
  const deploys = useLoad<(DeploymentView & { projectName: string })[]>(() => api("/api/deployments"));
  const [live, setLive] = useState<Record<string, StatusSnapshot>>({});
  useStatusFeed((list) => setLive(Object.fromEntries(list.map((p) => [p.id, p]))));
  useCrumbs([{ label: "Home" }]);
  if (!projects.data || !deploys.data) return <Pending error={projects.error ?? deploys.error} />;

  const services = projects.data.flatMap((p) => p.services.map((s) => ({ ...s, status: live[p.id]?.services.find((x) => x.id === s.id)?.status ?? s.status })));
  const count = (...states: string[]) => services.filter((s) => states.includes(s.status)).length;
  const kinds = Object.entries(KIND_LABEL)
    .map(([k, word]) => [services.filter((s) => s.kind === k).length, word] as const)
    .filter(([n]) => n > 0)
    .map(([n, word]) => plural(n, word))
    .join(" · ");
  const recent = deploys.data.filter((d) => d.startedAt > Date.now() - WEEK);
  const failed = recent.filter((d) => d.status === "failed").length;

  return (
    <>
      <PageHeader title="Welcome back">
        <Button asChild>
          <a href="#/projects">
            Go to projects <ArrowRight />
          </a>
        </Button>
      </PageHeader>
      <div className="grid gap-4">
        <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
          <Stat label="Projects" value={String(projects.data.length)} sub={plural(services.length, "service") + " in total"} />
          <Stat label="Services" value={String(services.length)} sub={kinds || "Nothing adopted yet"} />
          <Stat label="Deploys / 7d" value={String(recent.length)} sub={recent.length ? (failed ? `${failed} failed` : "None failed") : "No deploys this week"} />
          <Card className="gap-2 p-4">
            <p className="text-xs font-medium text-muted-foreground">Status</p>
            {[
              ["running", "running", count("running", "starting")],
              ["errored", "failed", count("unhealthy", "restarting")],
              ["idle", "stopped", count("stopped", "missing")],
            ].map(([label, tone, n]) => (
              <p key={label} className="flex items-center gap-2 text-sm">
                <Dot status={tone as string} />
                <span className="w-6 font-semibold tabular-nums">{n}</span>
                <span className="text-muted-foreground">{label}</span>
              </p>
            ))}
          </Card>
        </div>
        <Card className="gap-0 p-0">
          <div className="flex items-center justify-between border-b px-5 py-3">
            <h2 className="font-semibold">Recent deployments</h2>
            <a href="#/deployments" className="text-xs text-muted-foreground hover:text-foreground">
              view all
            </a>
          </div>
          {deploys.data.length === 0 ? (
            <p className="px-5 py-10 text-center text-sm text-muted-foreground">No deployments yet.</p>
          ) : (
            <ul className="divide-y">
              {deploys.data.slice(0, 8).map((d) => (
                <li key={d.id} className="flex items-center gap-3 px-5 py-3 text-sm">
                  <Dot status={d.status} />
                  <div className="min-w-0 flex-1">
                    <p className="truncate font-medium">{d.kind === "rollback" ? "Rollback" : d.services.join(", ") || "All services"}</p>
                    <p className="truncate text-xs text-muted-foreground">{d.projectName}</p>
                  </div>
                  <span className="hidden text-xs capitalize text-muted-foreground sm:inline">{d.status.replace(/_/g, " ")}</span>
                  <span className="whitespace-nowrap text-xs text-muted-foreground">{ago(d.startedAt)}</span>
                  <a href={`#/d/${d.id}`} className="text-xs text-muted-foreground hover:text-foreground">
                    logs
                  </a>
                </li>
              ))}
            </ul>
          )}
        </Card>
      </div>
    </>
  );
}

export function Projects() {
  const { data, error, reload } = useLoad<ProjectSummary[]>(() => api("/api/projects"));
  const [q, setQ] = useState("");
  const [sort, setSort] = useState("newest");
  const [tags, setTags] = useState<string[]>([]);
  const [dialog, setDialog] = useState<ProjectSummary | "new" | null>(null);
  const [removing, setRemoving] = useState<ProjectSummary | null>(null);
  useCrumbs([{ label: "Projects" }]);
  if (!data) return <Pending error={error} />;

  const SORTS: Record<string, (a: ProjectSummary, b: ProjectSummary) => number> = {
    newest: (a, b) => b.createdAt - a.createdAt,
    oldest: (a, b) => a.createdAt - b.createdAt,
    name: (a, b) => a.name.localeCompare(b.name),
    deployed: (a, b) => (b.lastDeployment?.startedAt ?? 0) - (a.lastDeployment?.startedAt ?? 0),
  };
  const shown = data.filter((p) => matches(q, p.name, p.description ?? "", p.tags.join(" ")) && (tags.length === 0 || p.tags.some((t) => tags.includes(t)))).sort(SORTS[sort]);

  return (
    <>
      <PageHeader title={<><FolderInput className="size-6" /> Projects</>} sub="Create and manage your projects">
        <Button variant="outline" asChild>
          <a href="#/adopt">Adopt project</a>
        </Button>
        <Button onClick={() => setDialog("new")}>
          <Plus /> Create Project
        </Button>
      </PageHeader>
      {data.length === 0 ? (
        <Empty title="No projects yet">
          <p>Create a project and add services to it, or adopt a compose project that is already running. Adopting does not restart anything.</p>
          <Button onClick={() => setDialog("new")}>
            <Plus /> Create Project
          </Button>
        </Empty>
      ) : (
        <div className="grid gap-4">
          <div className="flex flex-wrap gap-2">
            <SearchInput value={q} onChange={setQ} placeholder="Filter projects..." />
            <FilterMenu label="tags" options={options(data.flatMap((p) => p.tags))} selected={tags} onChange={setTags} />
            <Select value={sort} onChange={setSort} options={[{ value: "newest", label: "Newest first" }, { value: "oldest", label: "Oldest first" }, { value: "name", label: "Name (A-Z)" }, { value: "deployed", label: "Recently deployed" }]} />
          </div>
          <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
            {shown.map((p) => (
              <Card key={p.id} className="relative justify-between gap-6 p-5 transition-colors hover:border-foreground/30">
                <div className="min-w-0 pr-8">
                  <a href={`#/p/${p.id}`} className="flex items-center gap-2 font-semibold outline-none after:absolute after:inset-0 after:rounded-xl focus-visible:after:ring-[3px] focus-visible:after:ring-ring/50">
                    <FolderInput aria-hidden className="size-4 shrink-0 text-muted-foreground" />
                    <span className="truncate">{p.name}</span>
                  </a>
                  <p className="mt-1 line-clamp-2 text-sm text-muted-foreground">{p.description ?? <Mono className="break-all">{p.workdir}</Mono>}</p>
                  {p.tags.length ? (
                    <div className="mt-2 flex flex-wrap gap-1">
                      {p.tags.map((t) => (
                        <Badge key={t}>{t}</Badge>
                      ))}
                    </div>
                  ) : null}
                </div>
                <div className="flex justify-between gap-2 text-xs text-muted-foreground">
                  <span>Created {ago(p.createdAt)}</span>
                  <span className="font-medium text-foreground">{plural(p.services.length, "service")}</span>
                </div>
                <DropdownMenu>
                  <DropdownTrigger asChild>
                    <IconButton label={`Actions for ${p.name}`} className="absolute right-3 top-3 z-10 size-8">
                      <Ellipsis />
                    </IconButton>
                  </DropdownTrigger>
                  <DropdownContent align="end">
                    <DropdownItem onSelect={() => setDialog(p)}>
                      <Pencil /> Edit
                    </DropdownItem>
                    <DropdownSeparator />
                    <DropdownItem destructive onSelect={() => setRemoving(p)}>
                      <Trash2 /> {p.adopted ? "Stop managing" : "Delete"}
                    </DropdownItem>
                  </DropdownContent>
                </DropdownMenu>
              </Card>
            ))}
          </div>
          {shown.length === 0 ? <Blank>No project matches these filters.</Blank> : null}
        </div>
      )}
      {dialog ? <ProjectDialog project={dialog === "new" ? null : dialog} onClose={() => setDialog(null)} onSaved={reload} /> : null}
      <DeleteProject project={removing} onClose={() => setRemoving(null)} onDone={reload} />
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

  useCrumbs([{ label: "Projects", href: "#/projects" }, { label: "Adopt" }]);
  if (!data) return <Pending error={error} />;
  return (
    <>
      <PageHeader title="Adopt a running project" sub="Circe reads the project from Podman and starts managing it. No container is stopped, rebuilt or recreated." />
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



export function Deployment({ id }: { id: string }) {
  const { lines, status, error, done } = useDeploymentLog(id);
  const { data } = useLoad<DeploymentView>(() => api(`/api/deployments/${id}`), [id, done]);

  const { data: project } = useLoad<ProjectView | null>(() => (data ? api(`/api/projects/${data.projectId}`) : Promise.resolve(null)), [data?.projectId]);
  useCrumbs([
    { label: "Projects", href: "#/projects" },
    ...(project ? [{ label: project.name, href: `#/p/${project.id}` }] : []),
    { label: `Deployment ${id.slice(-6)}` },
  ]);

  return (
    <>
      <PageHeader
        title={<>Deployment <StatusBadge status={status} /></>}
        sub={data ? `${data.kind === "rollback" ? "Rollback" : "Deploy"} of ${data.services.join(", ")}, started ${ago(data.startedAt)}` : undefined}
      >
        {data && !done && data.kind === "deploy" ? (
          <Button variant="outline" onClick={() => api(`/api/deployments/${id}/cancel`, {}).then(() => toast.success("Stopped"), err)}>
            {status === "queued" ? "Cancel" : "Kill build"}
          </Button>
        ) : null}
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

