import { AppWindow, ChevronDown, Cloud, Database, Play, RotateCw, Rocket, Shield, Square } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { ago, api, useLoad, useStatusFeed, type ProjectSummary, type ProjectView, type ServiceKind, type ServiceView } from "@/api";
import { Blank, Confirm, Dot, Field, Mono, PageHeader, Pending, SearchInput, Section, StatusBadge } from "@/components/common";
import { DeploymentTable } from "@/components/deployments";
import { useCrumbs } from "@/components/shell";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import { DropdownContent, DropdownItem, DropdownMenu, DropdownSeparator, DropdownTrigger, FilterMenu, Select } from "@/components/ui/dropdown";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { err, go, matches, options, passes } from "./shared";

export const KIND_ICON: Record<ServiceKind, typeof AppWindow> = { app: AppWindow, database: Database, proxy: Shield, tunnel: Cloud };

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
  const projectCrumb = { label: p?.name ?? "...", href: `#/p/${id}`, menu: all.data?.map((x) => ({ label: x.name, href: `#/p/${x.id}` })) };
  return { p, error, reload, busy, act, deploy, projectCrumb };
}

const TABS = ["services", "deployments", "settings"];

export function Project({ id, tab }: { id: string; tab: string }) {
  const { p, error, reload, busy, act, deploy, projectCrumb } = useProject(id);
  const [confirmStop, setConfirmStop] = useState(false);
  const current = TABS.includes(tab) ? tab : "services";
  useCrumbs([{ label: "Projects", href: "#/" }, projectCrumb]);
  if (!p) return <Pending error={error} />;
  const off = busy || p.deploying;
  const all = (verb: string, done: string) => act(() => api(`/api/projects/${id}/${verb}`, {}), done);

  return (
    <>
      <PageHeader
        title={
          <>
            {p.name} <StatusBadge status={p.deploying ? "building" : p.status} />
          </>
        }
        sub={<Mono>{p.workdir}</Mono>}
      >
        <DropdownMenu>
          <DropdownTrigger asChild>
            <Button variant="outline" disabled={busy}>
              Project actions <ChevronDown />
            </Button>
          </DropdownTrigger>
          <DropdownContent align="end">
            <DropdownItem onSelect={() => all("start", "Started")} disabled={p.status === "running"}>
              <Play /> Start all
            </DropdownItem>
            <DropdownItem onSelect={() => all("restart", "Restarted")}>
              <RotateCw /> Restart all
            </DropdownItem>
            <DropdownSeparator />
            <DropdownItem destructive onSelect={() => setConfirmStop(true)} disabled={p.status === "stopped"}>
              <Square /> Stop all
            </DropdownItem>
          </DropdownContent>
        </DropdownMenu>
        <Button disabled={off} onClick={() => deploy("deploy", {})}>
          <Rocket /> {p.deploying ? "Deploying..." : "Deploy"}
        </Button>
      </PageHeader>
      <Confirm open={confirmStop} onOpenChange={setConfirmStop} title={`Stop ${p.name}?`} description="Every service in this project will be stopped." action="Stop all" destructive onConfirm={() => all("stop", "Stopped")} />

      <Tabs value={current} onValueChange={(t) => go(`#/p/${id}/${t}`)}>
        <TabsList>
          <TabsTrigger value="services">Services</TabsTrigger>
          <TabsTrigger value="deployments">Deployments</TabsTrigger>
          <TabsTrigger value="settings">Settings</TabsTrigger>
        </TabsList>
        <TabsContent value="services">
          <Services p={p} busy={off} act={act} deploy={(services) => deploy("deploy", { services })} />
        </TabsContent>
        <TabsContent value="deployments">
          <Section title="Deployments" sub="History of deploys and rollbacks for this project.">
            <DeploymentTable rows={p.deployments} disabled={off} onRollback={(targetDeployId) => deploy("rollback", { targetDeployId })} />
          </Section>
        </TabsContent>
        <TabsContent value="settings">
          <ProjectSettings p={p} onSaved={reload} />
        </TabsContent>
      </Tabs>
    </>
  );
}

type Act = ReturnType<typeof useProject>["act"];

function Services({ p, busy, act, deploy }: { p: ProjectView; busy: boolean; act: Act; deploy: (services: string[]) => void }) {
  const [q, setQ] = useState("");
  const [sort, setSort] = useState("name");
  const [kinds, setKinds] = useState<string[]>([]);
  const [statuses, setStatuses] = useState<string[]>([]);
  const [picked, setPicked] = useState<string[]>([]);
  const [confirmStop, setConfirmStop] = useState(false);
  const started = (s: ServiceView) => s.containers[0]?.startedAt ?? 0;
  const shown = p.services
    .filter((s) => matches(q, s.name, s.containers[0]?.image ?? "") && passes(kinds, s.kind) && passes(statuses, s.status))
    .sort((a, b) => (sort === "recent" ? started(b) - started(a) : sort === "status" ? a.status.localeCompare(b.status) : a.name.localeCompare(b.name)));
  const selected = p.services.filter((s) => picked.includes(s.id));
  const allShown = shown.length > 0 && shown.every((s) => picked.includes(s.id));
  const each = (fn: (s: ServiceView) => Promise<unknown>, done: string) =>
    act(async () => {
      for (const s of selected) await fn(s);
      setPicked([]);
    }, done);
  const verb = (v: string, done: string) => each((s) => api(`/api/services/${s.id}/${v}`, {}), done);
  const include = (deployable: boolean) => each((s) => api(`/api/services/${s.id}`, { deployable }, "PATCH"), "Updated");

  return (
    <div className="grid gap-4">
      <div className="flex flex-wrap items-center gap-2">
        <Label className="mr-1 font-normal">
          <Checkbox checked={allShown ? true : picked.length ? "indeterminate" : false} onCheckedChange={() => setPicked(allShown ? [] : shown.map((s) => s.id))} />
          {picked.length ? `${picked.length} selected` : "Select all"}
        </Label>
        <DropdownMenu>
          <DropdownTrigger asChild>
            <Button variant="outline" disabled={busy || selected.length === 0}>
              Bulk actions <ChevronDown />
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
            <DropdownSeparator />
            <DropdownItem onSelect={() => include(true)}>Rebuild on deploy</DropdownItem>
            <DropdownItem onSelect={() => include(false)}>Leave alone on deploy</DropdownItem>
          </DropdownContent>
        </DropdownMenu>
        <Confirm open={confirmStop} onOpenChange={setConfirmStop} title={`Stop ${selected.length} service(s)?`} description={selected.map((s) => s.name).join(", ")} action="Stop" destructive onConfirm={() => verb("stop", "Stopped")} />
        <SearchInput value={q} onChange={setQ} placeholder="Filter services..." />
        <Select prefix="Sort:" value={sort} onChange={setSort} options={[{ value: "name", label: "Name" }, { value: "recent", label: "Recently started" }, { value: "status", label: "Status" }]} />
        <FilterMenu label="types" options={options(p.services.map((s) => s.kind))} selected={kinds} onChange={setKinds} />
        <FilterMenu label="statuses" options={options(p.services.map((s) => s.status))} selected={statuses} onChange={setStatuses} />
      </div>
      {shown.length === 0 ? <Blank>No service matches these filters.</Blank> : null}
      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
        {shown.map((s) => {
          const Icon = KIND_ICON[s.kind];
          const on = picked.includes(s.id);
          return (
            <Card key={s.id} className={`relative gap-6 p-4 transition-colors hover:border-foreground/30 ${on ? "border-foreground/50" : ""}`}>
              <span className="absolute -right-1 -top-1 flex rounded-full bg-background p-1" title={s.status}>
                <span className="flex scale-150">
                  <Dot status={s.status} />
                </span>
              </span>
              <div className="flex items-start gap-3">
                <Checkbox className="relative z-10 mt-0.5" aria-label={`Select ${s.name}`} checked={on} onCheckedChange={(v) => setPicked(v === true ? [...picked, s.id] : picked.filter((x) => x !== s.id))} />
                <div className="min-w-0 flex-1">
                  <a href={`#/s/${p.id}/${s.id}`} className="font-semibold outline-none after:absolute after:inset-0 after:rounded-xl focus-visible:after:ring-[3px] focus-visible:after:ring-ring/50">
                    {s.name}
                  </a>
                  <Mono className="block truncate">{s.containers[0]?.image.replace(/^docker\.io\/(library\/)?/, "") ?? "No container"}</Mono>
                </div>
                <Icon aria-label={s.kind} className="size-5 shrink-0 text-muted-foreground" />
              </div>
              <div className="flex justify-between gap-2 text-xs text-muted-foreground">
                <span className="capitalize">{s.status === "running" && started(s) > 1e9 ? `Started ${ago(started(s) * 1000)}` : s.status}</span>
                <span>{s.deployable ? "Rebuilds on deploy" : ""}</span>
              </div>
            </Card>
          );
        })}
      </div>
    </div>
  );
}

function ProjectSettings({ p, onSaved }: { p: ProjectView; onSaved: () => void }) {
  const [backup, setBackup] = useState(p.backupCmd ?? "");
  const [gitPull, setGitPull] = useState(p.gitPull);
  const dirty = backup !== (p.backupCmd ?? "") || gitPull !== p.gitPull;
  const call = (fn: () => Promise<unknown>, done: () => void) => fn().then(done, err);

  return (
    <div className="grid gap-4">
      <Section title="Deploy settings" sub="What happens before services are rebuilt.">
        <Label className="justify-between gap-4 rounded-lg border p-3 font-normal">
          <span>
            Run <code className="font-mono text-xs">git pull</code> in the project folder before building
          </span>
          <Switch checked={gitPull} onCheckedChange={setGitPull} />
        </Label>
        <Field label="Run before each deploy" id="backup" hint="If this fails, the deploy stops and nothing is changed.">
          <Input id="backup" value={backup} placeholder="Nothing" onChange={(e) => setBackup(e.target.value)} />
        </Field>
        <Button className="justify-self-start self-start" disabled={!dirty} onClick={() => call(() => api(`/api/projects/${p.id}`, { backupCmd: backup, gitPull }, "PATCH"), () => (toast.success("Saved"), onSaved()))}>
          Save changes
        </Button>
      </Section>
      <Section
        title="Stop managing"
        sub={`Reploy forgets ${p.name}, including its variables, domains and backup schedules. Containers keep running and dump files stay on disk.`}
        actions={
          <Confirm title="Stop managing this project?" description={`${p.name}'s containers keep running. Published Cloudflare routes are not removed.`} action="Stop managing" destructive onConfirm={() => call(() => api(`/api/projects/${p.id}`, undefined, "DELETE"), () => go("#/"))}>
            <Button variant="outline" className="text-destructive">
              Stop managing
            </Button>
          </Confirm>
        }
      />
    </div>
  );
}
