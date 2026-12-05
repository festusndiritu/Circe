import { ChevronDown, Eye, EyeOff, Layers, Play, Plus, RotateCw, Rocket, Settings as Cog, Square, Trash2 } from "lucide-react";
import { useEffect, useState } from "react";
import { toast } from "sonner";
import { ago, api, useLoad, useStatusFeed, type DbEngine, type Environment, type ProjectSummary, type ProjectView, type ServiceView } from "@/api";
import { Alert } from "@/components/ui/alert";
import { Blank, Confirm, Field, IconButton, PasswordPrompt, Pending, SearchInput, ServiceIcon, Dot } from "@/components/common";
import { useCrumbs } from "@/components/shell";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import { FormPanel } from "@/components/ui/panel";
import { DropdownContent, DropdownItem, DropdownMenu, DropdownSeparator, DropdownTrigger, FilterMenu, Select } from "@/components/ui/dropdown";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { useDirtyFlag } from "@/lib/dirty";
import { err, go, matches, options, passes } from "./shared";

/** Load a project and keep it fresh from the live status feed. Also runs actions against it. */
export function useProject(id: string) {
  const { data: p, error, reload } = useLoad<ProjectView>(() => api(`/api/projects/${id}`), [id]);
  const all = useLoad<ProjectSummary[]>(() => api("/api/projects"));
  const [busy, setBusy] = useState(false);
  useStatusFeed((list) => {
    const mine = list.find((x) => x.id === id);
    if (!mine || !p) return;
    const sig = (x: { status: string; deploying: boolean; services: { status: string }[] }) => x.status + x.deploying + x.services.map((s) => s.status).sort().join(",");
    if (sig(mine) !== sig(p)) reload();
  });
  async function act<T = unknown>(fn: () => Promise<T>, done?: string): Promise<T | undefined> {
    setBusy(true);
    try {
      const r = await fn();
      if (done) toast.success(done);
      return r;
    } catch (e) {
      err(e);
    } finally {
      setBusy(false);
      reload();
    }
  }
  const deploy = async (path: "deploy" | "rollback", body: unknown) => {
    const r = await act(() => api<{ id: string }>(`/api/projects/${id}/${path}`, body));
    if (r) go(`#/d/${r.id}`);
  };
  const projectCrumb = { label: p?.name ?? "...", href: `#/p/${id}`, find: "project", menu: all.data?.map((x) => ({ label: x.name, href: `#/p/${x.id}`, current: x.id === id })) };
  return { p, error, reload, busy, act, deploy, projectCrumb };
}

/** The environment shown for a project: the one named in the address, else the first. */
export const envOf = (p: ProjectView, name: string): Environment => p.environments.find((e) => e.name === name) ?? p.environments[0]!;

export function Project({ id, env }: { id: string; env: string }) {
  const { p, error, reload, busy, act, deploy, projectCrumb } = useProject(id);
  const [confirmStop, setConfirmStop] = useState(false);
  const [dialog, setDialog] = useState<"settings" | "create" | "vars" | "delete" | null>(null);
  const current = p ? envOf(p, env) : null;
  useCrumbs([
    { label: "Projects", href: "#/projects" },
    projectCrumb,
    { label: current?.name ?? "...", find: "environment", menu: p?.environments.map((e) => ({ label: e.name, href: `#/p/${id}/${e.name}`, current: e.id === current?.id })) },
  ]);
  if (!p || !current) return <Pending error={error} />;
  const off = busy || p.deploying;
  const all = (verb: string, done: string) => act(() => api(`/api/projects/${id}/${verb}`, {}), done);

  return (
    <>
      <div className="mb-6 flex flex-wrap items-start justify-between gap-4">
        <div className="min-w-0">
          <h1 className="flex flex-wrap items-center gap-2 text-2xl font-semibold tracking-tight">
            <Layers aria-hidden className="size-6 text-muted-foreground" />
            <span>{p.name}</span>
            <span className="text-muted-foreground">/</span>
            <Select
              className="h-8 rounded-md px-2 text-sm font-medium"
              value={current.id}
              onChange={(v) => go(`#/p/${id}/${p.environments.find((e) => e.id === v)?.name}`)}
              options={p.environments.map((e) => ({ value: e.id, label: e.name }))}
            />
            <DropdownMenu>
              <DropdownTrigger asChild>
                <IconButton label="Project actions" disabled={busy}>
                  <Cog />
                </IconButton>
              </DropdownTrigger>
              <DropdownContent align="start">
                <DropdownItem onSelect={() => deploy("deploy", {})} disabled={off}>
                  <Rocket /> Deploy all
                </DropdownItem>
                <DropdownItem onSelect={() => all("start", "Started")} disabled={p.status === "running"}>
                  <Play /> Start all
                </DropdownItem>
                <DropdownItem onSelect={() => all("restart", "Restarted")}>
                  <RotateCw /> Restart all
                </DropdownItem>
                <DropdownItem destructive onSelect={() => setConfirmStop(true)} disabled={p.status === "stopped"}>
                  <Square /> Stop all
                </DropdownItem>
                <DropdownSeparator />
                <DropdownItem onSelect={() => setDialog("settings")}>
                  <Cog /> Project settings
                </DropdownItem>
                <DropdownItem destructive onSelect={() => setDialog("delete")}>
                  <Trash2 /> {p.adopted ? "Stop managing" : "Delete project"}
                </DropdownItem>
              </DropdownContent>
            </DropdownMenu>
          </h1>
          <p className="mt-1 text-sm text-muted-foreground">{p.description ?? `${current.name[0]!.toUpperCase()}${current.name.slice(1)} environment`}</p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Button variant="outline" onClick={() => setDialog("vars")}>
            Project Environment
          </Button>
          <Button onClick={() => setDialog("create")}>
            <Plus /> Create Service
          </Button>
        </div>
      </div>
      <Confirm open={confirmStop} onOpenChange={setConfirmStop} title={`Stop ${p.name}?`} description="Every service in this project will be stopped." action="Stop all" destructive onConfirm={() => all("stop", "Stopped")} />
      <Services p={p} env={current} busy={off} act={act} deploy={(services) => deploy("deploy", { services })} onCreate={() => setDialog("create")} />
      {dialog === "settings" ? <ProjectDialog project={p} onClose={() => setDialog(null)} onSaved={reload} /> : null}
      {dialog === "create" ? <CreateService p={p} env={current} onClose={() => setDialog(null)} /> : null}
      {dialog === "vars" ? <VariablesDialog env={current} onClose={() => setDialog(null)} onSaved={reload} /> : null}
      <DeleteProject project={dialog === "delete" ? p : null} onClose={() => setDialog(null)} onDone={() => go("#/projects")} />
    </>
  );
}

type Act = ReturnType<typeof useProject>["act"];

function Services({ p, env, busy, act, deploy, onCreate }: { p: ProjectView; env: Environment; busy: boolean; act: Act; deploy: (services: string[]) => void; onCreate: () => void }) {
  const [q, setQ] = useState("");
  const [sort, setSort] = useState("deployed");
  const [kinds, setKinds] = useState<string[]>([]);
  const [picked, setPicked] = useState<string[]>([]);
  const [confirmStop, setConfirmStop] = useState(false);
  const mine = p.services.filter((s) => s.environmentId === env.id);
  const lastDeploy = (s: ServiceView) => p.deployments.find((d) => d.services.includes(s.name))?.startedAt ?? 0;
  const kindLabel = (s: ServiceView) => s.engine ?? s.kind;
  const shown = mine
    .filter((s) => matches(q, s.name, s.containers[0]?.image ?? s.spec?.image ?? "") && passes(kinds, kindLabel(s)))
    .sort((a, b) => (sort === "deployed" ? lastDeploy(b) - lastDeploy(a) || a.name.localeCompare(b.name) : sort === "newest" ? b.createdAt - a.createdAt : sort === "status" ? a.status.localeCompare(b.status) : a.name.localeCompare(b.name)));
  const selected = mine.filter((s) => picked.includes(s.id));
  const allShown = shown.length > 0 && shown.every((s) => picked.includes(s.id));
  const each = (fn: (s: ServiceView) => Promise<unknown>, done: string) =>
    act(async () => {
      for (const s of selected) await fn(s);
      setPicked([]);
    }, done);
  const verb = (v: string, done: string) => each((s) => api(`/api/services/${s.id}/${v}`, {}), done);

  return (
    <div className="grid gap-4">
      <div className="flex flex-wrap items-center gap-2">
        <Label className="mr-1 font-normal">
          <Checkbox checked={allShown ? true : picked.length ? "indeterminate" : false} onCheckedChange={() => setPicked(allShown ? [] : shown.map((s) => s.id))} />
          {picked.length ? `${picked.length} selected` : "Select All"}
        </Label>
        <DropdownMenu>
          <DropdownTrigger asChild>
            <Button variant="outline" disabled={busy || selected.length === 0}>
              Bulk Actions <ChevronDown />
            </Button>
          </DropdownTrigger>
          <DropdownContent align="start">
            <DropdownItem onSelect={() => deploy(selected.map((s) => s.name))}>
              <Rocket /> Deploy selected
            </DropdownItem>
            <DropdownItem onSelect={() => verb("start", "Started")}>
              <Play /> Start
            </DropdownItem>
            <DropdownItem onSelect={() => verb("restart", "Restarted")}>
              <RotateCw /> Restart
            </DropdownItem>
            <DropdownItem destructive onSelect={() => setConfirmStop(true)}>
              <Square /> Stop
            </DropdownItem>
          </DropdownContent>
        </DropdownMenu>
        <Confirm open={confirmStop} onOpenChange={setConfirmStop} title={`Stop ${selected.length} service(s)?`} description={selected.map((s) => s.name).join(", ")} action="Stop" destructive onConfirm={() => verb("stop", "Stopped")} />
        <SearchInput value={q} onChange={setQ} placeholder="Filter services..." />
        <Select value={sort} onChange={setSort} options={[{ value: "deployed", label: "Recently deployed" }, { value: "newest", label: "Newest first" }, { value: "name", label: "Name (A-Z)" }, { value: "status", label: "Status" }]} />
        <FilterMenu label="types" options={options(mine.map(kindLabel))} selected={kinds} onChange={setKinds} />
      </div>
      {mine.length === 0 ? (
        <Card className="items-center gap-3 px-6 py-12 text-center">
          <h2 className="font-semibold">No services in {env.name} yet</h2>
          <p className="max-w-md text-sm text-muted-foreground">Add an application from a Git repository or a Docker image, or a database.</p>
          <Button onClick={onCreate}>
            <Plus /> Create Service
          </Button>
        </Card>
      ) : shown.length === 0 ? (
        <Blank>No service matches these filters.</Blank>
      ) : null}
      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
        {shown.map((s) => {
          const on = picked.includes(s.id);
          return (
            <Card key={s.id} className={`group relative gap-3 p-4 transition-colors hover:border-foreground/30 ${on ? "border-foreground/50" : ""}`}>
              <span className="absolute -right-1 -top-1 flex rounded-full bg-background p-1" title={s.status}>
                <span className="flex scale-150">
                  <Dot status={s.status} />
                </span>
              </span>
              <div className="flex items-start gap-3">
                <Checkbox
                  className={`relative z-10 mt-0.5 transition-opacity ${on || picked.length ? "" : "opacity-0 group-focus-within:opacity-100 group-hover:opacity-100"}`}
                  aria-label={`Select ${s.name}`}
                  checked={on}
                  onCheckedChange={(v) => setPicked(v === true ? [...picked, s.id] : picked.filter((x) => x !== s.id))}
                />
                <a href={`#/s/${p.id}/${s.id}`} className="min-w-0 flex-1 truncate font-semibold outline-none after:absolute after:inset-0 after:rounded-xl focus-visible:after:ring-[3px] focus-visible:after:ring-ring/50">
                  {s.name}
                </a>
                <ServiceIcon kind={s.kind} engine={s.engine} />
              </div>
              <p className="text-sm text-muted-foreground">Created {ago(s.createdAt)}</p>
            </Card>
          );
        })}
      </div>
    </div>
  );
}

/* ---- create and edit projects ------------------------------------------------ */

export function ProjectDialog({ project, onClose, onSaved }: { project: ProjectSummary | ProjectView | null; onClose: () => void; onSaved: () => void }) {
  const [f, setF] = useState({
    name: "",
    description: project?.description ?? "",
    tags: project?.tags.join(", ") ?? "",
    retention: String(project?.retention ?? 3),
    gitPull: project?.gitPull ?? false,
    backupCmd: project?.backupCmd ?? "",
  });
  const [busy, setBusy] = useState(false);
  const set = (patch: Partial<typeof f>) => setF({ ...f, ...patch });
  const tags = f.tags.split(",").map((t) => t.trim()).filter(Boolean);
  async function save() {
    setBusy(true);
    try {
      if (!project) {
        const r = await api<{ id: string }>("/api/projects", { name: f.name, description: f.description, tags });
        toast.success("Project created");
        go(`#/p/${r.id}`);
      } else {
        await api(`/api/projects/${project.id}`, { description: f.description, tags, retention: Number(f.retention) || 3, ...(project.adopted ? { gitPull: f.gitPull, backupCmd: f.backupCmd } : {}) }, "PATCH");
        toast.success("Saved");
      }
      onSaved();
      onClose();
    } catch (e) {
      err(e);
      setBusy(false);
    }
  }
  return (
    <FormPanel
      open
      onClose={onClose}
      title={project ? `Settings for ${project.name}` : "Create Project"}
      description={project ? undefined : "A project groups the services that belong together, like a shop's website, API and database."}
      submit={project ? "Save changes" : "Create"}
      busy={busy}
      disabled={!project && !f.name.trim()}
      onSubmit={save}
    >
      {project ? null : (
        <Field label="Name" id="pj-name" hint="Lowercase letters, digits, - and _.">
          <Input id="pj-name" autoFocus autoComplete="off" value={f.name} onChange={(e) => set({ name: e.target.value })} placeholder="e-commerce" />
        </Field>
      )}
      <Field label="Description" id="pj-desc">
        <Input id="pj-desc" value={f.description} maxLength={200} placeholder="What is this project for?" onChange={(e) => set({ description: e.target.value })} />
      </Field>
      <Field label="Tags" id="pj-tags" hint="Separate with commas. Used to filter the project list.">
        <Input id="pj-tags" value={f.tags} placeholder="web, production" onChange={(e) => set({ tags: e.target.value })} />
      </Field>
      {project ? (
        <>
          <Field label="Versions kept for rollback" id="pj-keep" hint="Older images are removed after a successful deploy.">
            <Input id="pj-keep" inputMode="numeric" value={f.retention} onChange={(e) => set({ retention: e.target.value })} />
          </Field>
          {project.adopted ? (
            <>
              <Label className="justify-between gap-4 rounded-lg border p-3 font-normal">
                <span>
                  Run <code className="font-mono text-xs">git pull</code> in the project folder before building
                </span>
                <Switch checked={f.gitPull} onCheckedChange={(gitPull) => set({ gitPull })} />
              </Label>
              <Field label="Run before each deploy" id="pj-backup" hint="If this fails, the deploy stops and nothing is changed.">
                <Input id="pj-backup" value={f.backupCmd} placeholder="Nothing" onChange={(e) => set({ backupCmd: e.target.value })} />
              </Field>
            </>
          ) : null}
        </>
      ) : null}
    </FormPanel>
  );
}

export function DeleteProject({ project, onClose, onDone }: { project: { id: string; name: string; adopted: boolean } | null; onClose: () => void; onDone: () => void }) {
  if (!project) return null;
  return (
    <Confirm
      open
      onOpenChange={(o) => !o && onClose()}
      title={project.adopted ? `Stop managing ${project.name}?` : `Delete ${project.name}?`}
      description={
        project.adopted
          ? "Circe forgets this project, including its stored variables, domains and backup schedules. Containers keep running and dump files stay on disk."
          : "Every container of this project is stopped and removed, and Circe forgets its services, variables, domains and backup schedules. Volumes and dump files stay on disk."
      }
      action={project.adopted ? "Stop managing" : "Delete project"}
      destructive
      onConfirm={() => api(`/api/projects/${project.id}`, undefined, "DELETE").then(() => (toast.success(project.adopted ? "Project forgotten" : "Project deleted"), onDone()), err)}
    />
  );
}

/* ---- create a service ----------------------------------------------------- */

const ENGINES: { value: DbEngine; label: string; version: string }[] = [
  { value: "postgres", label: "PostgreSQL", version: "17" },
  { value: "mysql", label: "MySQL", version: "8.4" },
  { value: "mariadb", label: "MariaDB", version: "11" },
  { value: "mongo", label: "MongoDB", version: "8" },
  { value: "redis", label: "Redis", version: "7" },
];

function CreateService({ p, env, onClose }: { p: ProjectView; env: Environment; onClose: () => void }) {
  const keys = useLoad<{ id: string; name: string }[]>(() => api("/api/ssh-keys"));
  const [type, setType] = useState<"app" | "database">("app");
  const [source, setSource] = useState<"github" | "git" | "docker">("github");
  const [f, setF] = useState({ name: "", repo: "", branch: "main", buildPath: ".", sshKeyId: "", port: "", image: "", engine: "postgres" as DbEngine, version: "", dbName: "", dbUser: "" });
  const gh = useLoad<{ connected: boolean; login: string }>(() => api("/api/github"));
  const repos = useLoad<{ fullName: string; private: boolean; defaultBranch: string }[]>(() => (gh.data?.connected ? api("/api/github/repos") : Promise.resolve([])), [gh.data?.connected]);
  const branches = useLoad<string[]>(() => (source === "github" && f.repo ? api(`/api/github/branches?repo=${encodeURIComponent(f.repo)}`) : Promise.resolve([])), [source, f.repo]);
  const [environmentId, setEnvironmentId] = useState(env.id);
  const [busy, setBusy] = useState(false);
  const set = (patch: Partial<typeof f>) => setF({ ...f, ...patch });
  const input = (k: keyof typeof f, extra: object = {}) => ({ id: `cs-${k}`, value: f[k], onChange: (e: { target: { value: string } }) => set({ [k]: e.target.value } as Partial<typeof f>), ...extra });
  const ready = f.name.trim() && (type === "database" || (source === "docker" ? f.image.trim() : f.repo.trim()));

  async function create() {
    setBusy(true);
    try {
      const body = { type, name: f.name, environmentId, ...(type === "database" ? { engine: f.engine, version: f.version, dbName: f.dbName, dbUser: f.dbUser } : source !== "docker" ? { source, repo: f.repo, branch: f.branch, buildPath: f.buildPath, sshKeyId: f.sshKeyId || undefined, port: Number(f.port) || undefined } : { source, image: f.image, port: Number(f.port) || undefined }) };
      const r = await api<{ id: string }>(`/api/projects/${p.id}/services`, body);
      toast.success("Service created. Deploy it to start it.");
      go(`#/s/${p.id}/${r.id}`);
    } catch (e) {
      err(e);
      setBusy(false);
    }
  }

  return (
    <FormPanel open onClose={onClose} title="Create Service" description={`Added to ${p.name} / ${env.name}.`} submit="Create" busy={busy} disabled={!ready} onSubmit={create}>
      <Tabs value={type} onValueChange={(v) => setType(v as typeof type)}>
        <TabsList className="w-full">
          <TabsTrigger className="flex-1" value="app">
            Application
          </TabsTrigger>
          <TabsTrigger className="flex-1" value="database">
            Database
          </TabsTrigger>
        </TabsList>
      </Tabs>
      <Field label="Name" id="cs-name" hint="Lowercase letters, digits, - and _. Other services reach this one by this name.">
        <Input {...input("name")} autoFocus autoComplete="off" placeholder={type === "app" ? "web" : "db"} />
      </Field>
      {p.environments.length > 1 ? (
        <Field label="Environment" id="cs-env">
          <Select id="cs-env" value={environmentId} onChange={setEnvironmentId} options={p.environments.map((e) => ({ value: e.id, label: e.name }))} />
        </Field>
      ) : null}
      {type === "app" ? (
        <>
          <Tabs value={source} onValueChange={(v) => setSource(v as typeof source)}>
            <TabsList>
              <TabsTrigger value="github">GitHub</TabsTrigger>
              <TabsTrigger value="git">Git URL</TabsTrigger>
              <TabsTrigger value="docker">Docker image</TabsTrigger>
            </TabsList>
          </Tabs>
          {source === "github" ? (
            gh.data && !gh.data.connected ? (
              <p className="rounded-lg border bg-muted/40 p-4 text-sm">
                GitHub is not connected yet. <a className="font-medium underline" href="#/github">Connect it under Git Providers</a>, or use the Git URL tab for a public repository.
              </p>
            ) : (
              <>
                <Field label="Repository" id="cs-repo" hint={gh.data ? `Signed in as ${gh.data.login}.` : undefined}>
                  <Select id="cs-repo" value={f.repo} onChange={(v) => set({ repo: v, branch: repos.data?.find((r) => r.fullName === v)?.defaultBranch ?? "main" })} placeholder={repos.data ? "Choose a repository" : "Loading..."} options={(repos.data ?? []).map((r) => ({ value: r.fullName, label: r.private ? `${r.fullName} (private)` : r.fullName }))} />
                </Field>
                <div className="grid grid-cols-2 gap-3">
                  <Field label="Branch" id="cs-branch">
                    <Select id="cs-branch" value={f.branch} onChange={(v) => set({ branch: v })} placeholder="main" options={(branches.data?.length ? branches.data : [f.branch]).map((b) => ({ value: b, label: b }))} />
                  </Field>
                  <Field label="Build path" id="cs-path" hint="Folder with the Dockerfile.">
                    <Input {...input("buildPath")} />
                  </Field>
                </div>
              </>
            )
          ) : source === "git" ? (
            <>
              <Field label="Repository URL" id="cs-repo">
                <Input {...input("repo")} autoComplete="off" placeholder="https://github.com/you/shop.git" />
              </Field>
              <div className="grid grid-cols-2 gap-3">
                <Field label="Branch" id="cs-branch">
                  <Input {...input("branch")} />
                </Field>
                <Field label="Build path" id="cs-path" hint="Folder with the Dockerfile.">
                  <Input {...input("buildPath")} />
                </Field>
              </div>
              <Field label="SSH key" id="cs-key" hint="Only for private repositories. Add keys under Settings, SSH Keys.">
                <Select id="cs-key" value={f.sshKeyId} onChange={(v) => set({ sshKeyId: v })} placeholder="None" options={[{ value: "", label: "None" }, ...(keys.data ?? []).map((k) => ({ value: k.id, label: k.name }))]} />
              </Field>
            </>
          ) : (
            <Field label="Image" id="cs-image">
              <Input {...input("image")} autoComplete="off" placeholder="nginx:1.27" />
            </Field>
          )}
          <Field label="Port (optional)" id="cs-port" hint="The port the app listens on. Used as the default when you add a domain.">
            <Input {...input("port")} inputMode="numeric" placeholder="3000" />
          </Field>
        </>
      ) : (
        <>
          <div className="grid grid-cols-2 gap-3">
            <Field label="Database" id="cs-engine">
              <Select id="cs-engine" value={f.engine} onChange={(v) => set({ engine: v as DbEngine })} options={ENGINES.map((e) => ({ value: e.value, label: e.label }))} />
            </Field>
            <Field label="Version" id="cs-version">
              <Input {...input("version")} placeholder={ENGINES.find((e) => e.value === f.engine)!.version} />
            </Field>
          </div>
          {f.engine !== "redis" ? (
            <div className="grid grid-cols-2 gap-3">
              <Field label="Database name" id="cs-dbname">
                <Input {...input("dbName")} autoComplete="off" placeholder={f.name || "app"} />
              </Field>
              <Field label="User" id="cs-dbuser">
                <Input {...input("dbUser")} autoComplete="off" placeholder="app" />
              </Field>
            </div>
          ) : null}
          <p className="text-xs text-muted-foreground">A strong password is generated. You can see it, behind your password, on the service's General tab.</p>
        </>
      )}
    </FormPanel>
  );
}

/* ---- variables ---------------------------------------------------------------- */

type EnvOwner = { service: string } | { environment: string };

/**
 * One editor for a whole set of variables, like a .env file. Values stay hidden until the account password is
 * entered; Circe never sends them to the browser before that.
 */
export function EnvEditor({ owner, scope, onSaved, hint }: { owner: EnvOwner; scope?: "runtime" | "build"; onSaved?: () => void; hint?: string }) {
  const base = "service" in owner ? `/api/services/${owner.service}/env` : `/api/environments/${owner.environment}/vars`;
  const q = "service" in owner ? `?scope=${scope ?? "runtime"}` : "";
  const keys = useLoad<string[]>(async () => {
    const r = await api<any>(`${base}${q}`);
    return (Array.isArray(r) ? r : r.vars.filter((v: { scope: string }) => v.scope === (scope ?? "runtime"))).map((v: { key: string }) => v.key);
  }, [base, q]);
  const [text, setText] = useState<string | null>(null);
  const [saved, setSaved] = useState("");
  const [asking, setAsking] = useState(false);
  const [busy, setBusy] = useState(false);
  useEffect(() => setText(null), [base, q]);
  const dirty = text !== null && text.trim() !== saved.trim();
  useDirtyFlag(dirty);

  async function reveal(password: string) {
    setBusy(true);
    try {
      const r = await api<{ text: string }>(`${base}/text${q}`, { password });
      setText(r.text);
      setSaved(r.text);
      setAsking(false);
    } catch (e) {
      err(e);
    }
    setBusy(false);
  }
  async function save() {
    setBusy(true);
    try {
      await api(`${base}${q}`, { text }, "PUT");
      setSaved(text!);
      toast.success("Saved");
      keys.reload();
      onSaved?.();
    } catch (e) {
      err(e);
    }
    setBusy(false);
  }
  const masked = (keys.data ?? []).map((k) => `${k}=••••••••••••`).join("\n");

  return (
    <div className="grid gap-3">
      <div className="relative">
        <textarea
          aria-label="Variables"
          rows={12}
          spellCheck={false}
          readOnly={text === null}
          value={text ?? masked}
          onChange={(e) => setText(e.target.value)}
          placeholder={text === null ? "No variables yet. Show the editor to add some." : "KEY=value\nANOTHER_KEY=\"value with spaces\""}
          className="w-full resize-y rounded-lg border bg-muted/40 p-3 pr-12 font-mono text-xs leading-relaxed outline-none read-only:text-muted-foreground focus-visible:ring-[3px] focus-visible:ring-ring/50"
        />
        <IconButton label={text === null ? "Show values" : "Hide values"} className="absolute right-2 top-2" onClick={() => (text === null ? setAsking(true) : setText(null))}>
          {text === null ? <EyeOff /> : <Eye />}
        </IconButton>
      </div>
      {hint ? <p className="text-xs text-muted-foreground">{hint}</p> : null}
      <Button className="justify-self-end" disabled={!dirty || busy} onClick={save}>
        Save
      </Button>
      {asking ? <PasswordPrompt title="Show variables" description="Enter your password to show and edit these values." busy={busy} onSubmit={reveal} onCancel={() => setAsking(false)} /> : null}
    </div>
  );
}

function VariablesDialog({ env, onClose, onSaved }: { env: Environment; onClose: () => void; onSaved: () => void }) {
  return (
    <FormPanel open onClose={onClose} title={`Project Environment: ${env.name}`} description="Variables every service in this environment receives. A service's own variable with the same name wins." submit="Done" onSubmit={onClose}>
      <Alert>Services pick up changes when their container is recreated: use Recreate container on the service's Environment tab, or deploy it.</Alert>
      <EnvEditor owner={{ environment: env.id }} onSaved={onSaved} />
    </FormPanel>
  );
}
