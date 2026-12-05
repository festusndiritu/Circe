import * as D from "@radix-ui/react-dialog";
import { X } from "lucide-react";
import { useEffect, useState } from "react";
import { ago, type DeploymentView } from "@/api";
import { Blank, Confirm, CopyButton, LogView, Mono, SearchInput, StatusBadge } from "@/components/common";
import { Button } from "@/components/ui/button";
import { FilterMenu } from "@/components/ui/dropdown";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { matches, options, passes } from "@/pages/shared";

type Row = DeploymentView & { projectName?: string };

/** Filterable deployment history, shared by the project, service and global views. */
export function DeploymentTable({ rows, onRollback, disabled }: { rows: Row[]; onRollback?: (id: string) => void; disabled?: boolean }) {
  const [q, setQ] = useState("");
  const [result, setResult] = useState<string[]>([]);
  const [kind, setKind] = useState<string[]>([]);
  const [project, setProject] = useState<string[]>([]);
  const global = rows.some((r) => r.projectName);
  const shown = rows.filter(
    (d) => matches(q, d.projectName ?? "", d.services.join(" "), d.commitAfter ?? "", d.error ?? "") && passes(result, d.status) && passes(kind, d.kind) && passes(project, d.projectName ?? ""),
  );
  const latestLive = rows.find((d) => d.status === "live");
  if (rows.length === 0) return <Blank>No deployments yet.</Blank>;

  return (
    <div className="grid gap-3">
      <div className="flex flex-wrap gap-2">
        <SearchInput value={q} onChange={setQ} placeholder="Search service, commit or error..." />
        {global ? <FilterMenu label="projects" options={options(rows.map((r) => r.projectName!))} selected={project} onChange={setProject} /> : null}
        <FilterMenu label="results" options={options(rows.map((r) => r.status))} selected={result} onChange={setResult} />
        <FilterMenu label="types" options={options(rows.map((r) => r.kind))} selected={kind} onChange={setKind} />
      </div>
      {shown.length === 0 ? (
        <Blank>No deployment matches these filters.</Blank>
      ) : (
        <Table>
          <TableHeader>
            <TableRow>
              {["When", ...(global ? ["Project"] : []), "Result", "What"].map((h) => (
                <TableHead key={h}>{h}</TableHead>
              ))}
              <TableHead />
            </TableRow>
          </TableHeader>
          <TableBody>
            {shown.map((d) => (
              <TableRow key={d.id}>
                <TableCell className="whitespace-nowrap">
                  <a className="font-medium hover:underline" href={`#/d/${d.id}`}>
                    {ago(d.startedAt)}
                  </a>
                </TableCell>
                {global ? (
                  <TableCell>
                    <a className="hover:underline" href={`#/p/${d.projectId}`}>
                      {d.projectName}
                    </a>
                  </TableCell>
                ) : null}
                <TableCell>
                  <StatusBadge status={d.status} />
                </TableCell>
                <TableCell>
                  <span className="capitalize">{d.kind}</span> of {d.services.join(", ")}
                  {d.commitAfter ? <Mono> {d.commitAfter.slice(0, 8)}</Mono> : null}
                  {d.error ? <div className="text-xs text-muted-foreground">{d.error}</div> : null}
                </TableCell>
                <TableCell className="text-right">
                  {onRollback && d.kind === "deploy" && d.status === "live" && d.id !== latestLive?.id ? (
                    <Confirm
                      title="Roll back?"
                      description={`Switch back to the version from deployment ${d.id.slice(-6)}.\n\nThis does not undo database migrations that ran since then.`}
                      action="Roll back"
                      onConfirm={() => onRollback(d.id)}
                    >
                      <Button size="sm" variant="outline" disabled={disabled}>
                        Roll back
                      </Button>
                    </Confirm>
                  ) : null}
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      )}
    </div>
  );
}

export interface LogLine {
  ts?: number;
  text: string;
}

/** Follows a deployment's output and status until it finishes. */
export function useDeploymentLog(id: string) {
  const [lines, setLines] = useState<LogLine[]>([]);
  const [status, setStatus] = useState("queued");
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState(false);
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
  return { lines, status, error, done };
}

/** The "View" window of a deployment: every line it printed. */
export function DeploymentDialog({ id, onClose }: { id: string; onClose: () => void }) {
  const { lines, status, error } = useDeploymentLog(id);
  return (
    <D.Root open onOpenChange={(o) => !o && onClose()}>
      <D.Portal>
        <D.Overlay className="fixed inset-0 z-50 bg-black/60" />
        <D.Content aria-describedby={undefined} className="fixed left-1/2 top-1/2 z-50 flex max-h-[92dvh] w-[calc(100%-1.5rem)] max-w-5xl -translate-x-1/2 -translate-y-1/2 flex-col gap-3 rounded-xl border bg-card p-5 shadow-xl outline-none">
          <div className="flex items-start justify-between gap-4">
            <div className="grid gap-2">
              <D.Title className="flex items-center gap-3 font-semibold">
                Deployment <StatusBadge status={status} />
              </D.Title>
              <div className="flex items-center gap-2 text-sm text-muted-foreground">
                See all the details of this deployment
                <span className="rounded-full bg-muted px-2 py-0.5 text-xs font-medium text-foreground">{lines.length} lines</span>
                <CopyButton value={lines.map((l) => l.text).join("\n")} label="Copy log" />
              </div>
            </div>
            <D.Close asChild>
              <Button variant="ghost" size="icon" className="-m-2" aria-label="Close">
                <X />
              </Button>
            </D.Close>
          </div>
          {error ? <p className="rounded-md border border-destructive/40 bg-destructive/10 px-3 py-2 text-sm text-destructive">{error}</p> : null}
          <LogView lines={lines} className="h-[min(70vh,640px)]" />
        </D.Content>
      </D.Portal>
    </D.Root>
  );
}
