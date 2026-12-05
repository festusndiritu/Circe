import { CheckCircle2, Circle, Lock, RefreshCw, RotateCw, ShieldAlert } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { api, useLoad } from "@/api";
import { Field, PageHeader, Pending } from "@/components/common";
import { useCrumbs } from "@/components/shell";
import { Alert } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Select } from "@/components/ui/dropdown";
import { err } from "./shared";

interface Param { key: string; label: string; hint?: string; options: { value: string; label: string }[]; value: string }
interface Step { id: string; title: string; why: string; elevated: boolean; optional: boolean; action: string | null; manual: string | null; status: "done" | "todo" | "blocked" | "needs-reboot"; detail: string; params: Param[] }
interface Check { id?: string; label: string; status: string; detail: string; fix?: string }
interface Line { seq: number; ts: number; line: string }
interface Last { id: string; ok: boolean; error?: string; needsReboot?: boolean; message?: string }
interface Overview { supported: boolean; steps: Step[]; checks: Check[]; ready: boolean; running: string | null; last: Last | null; seq: number }

/** Get a blank Windows PC to the point where it can host apps. Every step says what it does, and shows its output. */
export function Setup() {
  useCrumbs([{ label: "Set up this PC" }]);
  const { data, error, reload } = useLoad<Overview>(() => api("/api/setup?refresh=1"), []);
  const [lines, setLines] = useState<Line[]>([]);
  const [running, setRunning] = useState<string | null>(null);
  const [last, setLast] = useState<Last | null>(null);
  const [values, setValues] = useState<Record<string, string>>({});
  const seq = useRef(0);
  const box = useRef<HTMLPreElement>(null);

  useEffect(() => {
    if (data) setRunning(data.running);
  }, [data]);

  // While a step runs, follow its output. When it stops, look at the PC again.
  useEffect(() => {
    if (!running) return;
    let live = true;
    const t = setInterval(async () => {
      try {
        const r = await api<{ lines: Line[]; seq: number; running: string | null; last: Last | null }>(`/api/setup/log?since=${seq.current}`);
        if (!live) return;
        if (r.lines.length) {
          seq.current = r.seq;
          setLines((x) => [...x, ...r.lines].slice(-1500));
        }
        if (!r.running) {
          setRunning(null);
          setLast(r.last);
          reload();
        }
      } catch {}
    }, 1000);
    return () => {
      live = false;
      clearInterval(t);
    };
  }, [running, reload]);

  useEffect(() => {
    box.current?.scrollTo({ top: box.current.scrollHeight });
  }, [lines]);

  if (!data) return <Pending error={error} />;

  const run = async (s: Step) => {
    const params = Object.fromEntries(s.params.map((p) => [p.key, values[`${s.id}.${p.key}`] ?? p.value]));
    try {
      seq.current = 0;
      setLines([]);
      setLast(null);
      await api(`/api/setup/steps/${s.id}/run`, { params });
      setRunning(s.id);
    } catch (e) {
      err(e);
    }
  };

  const next = data.steps.find((s) => s.status === "todo" || s.status === "needs-reboot");
  return (
    <div className="mx-auto grid w-full max-w-3xl gap-5">
      <PageHeader title="Set up this PC" sub="Turns a fresh Windows PC into a server for your apps. Each step says what it changes. Run them top to bottom; it is safe to run one again." />
      {!data.supported ? <Alert>This page is for Windows PCs. This computer is not one, so there is nothing to set up here.</Alert> : null}
      {data.supported && data.ready ? <Alert>This PC is ready to host. You can close this page.</Alert> : null}
      {last && !last.ok ? <Alert variant="destructive">{last.error}</Alert> : null}
      {last?.needsReboot ? (
        <Alert variant="warning">
          <RotateCw className="mr-1 inline size-4" /> Restart Windows now. Circe starts with Windows and brings you back to this page to carry on.
        </Alert>
      ) : null}

      <div className="grid gap-3">
        {data.steps.map((s, i) => (
          <Card key={s.id} className={`grid gap-3 p-4 ${s.id === next?.id ? "border-primary" : ""}`}>
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div className="flex min-w-0 gap-3">
                {s.status === "done" ? <CheckCircle2 className="mt-0.5 size-5 shrink-0 text-success" /> : s.status === "blocked" ? <Lock className="mt-0.5 size-5 shrink-0 text-muted-foreground" /> : <Circle className="mt-0.5 size-5 shrink-0 text-muted-foreground" />}
                <div className="grid min-w-0 gap-1">
                  <h2 className="flex flex-wrap items-center gap-2 font-medium">
                    {i + 1}. {s.title}
                    {s.optional ? <Badge variant="secondary">Optional</Badge> : null}
                    {s.elevated && s.status !== "done" ? (
                      <Badge variant="secondary" title="Windows will ask for permission">
                        <ShieldAlert className="mr-1 size-3" /> Asks permission
                      </Badge>
                    ) : null}
                  </h2>
                  <p className="text-sm text-muted-foreground">{s.why}</p>
                  <p className="text-sm">{s.detail}</p>
                  {s.manual ? <p className="rounded-md bg-muted px-3 py-2 text-sm">{s.manual}</p> : null}
                </div>
              </div>
              {s.action && s.status !== "done" ? (
                <Button disabled={s.status === "blocked" || !!running} onClick={() => run(s)}>
                  {running === s.id ? "Working..." : s.action}
                </Button>
              ) : null}
            </div>
            {s.params.length && s.status !== "done" ? (
              <div className="grid gap-3 sm:grid-cols-2">
                {s.params.map((p) => (
                  <Field key={p.key} label={p.label} id={`${s.id}-${p.key}`} hint={p.hint}>
                    <Select id={`${s.id}-${p.key}`} value={values[`${s.id}.${p.key}`] ?? p.value} onChange={(v) => setValues((x) => ({ ...x, [`${s.id}.${p.key}`]: v }))} options={p.options} />
                  </Field>
                ))}
              </div>
            ) : null}
          </Card>
        ))}
      </div>

      {lines.length ? (
        <pre ref={box} aria-label="Output" className="max-h-80 overflow-auto whitespace-pre-wrap rounded-lg border bg-muted p-3 font-mono text-xs">
          {lines.map((l) => l.line).join("\n")}
        </pre>
      ) : null}

      {data.checks.length ? (
        <Card className="grid gap-2 p-4">
          <div className="flex items-center justify-between">
            <h2 className="font-medium">Does it all work together?</h2>
            <Button size="sm" variant="outline" onClick={() => (reload(), toast.message("Checked again"))}>
              <RefreshCw /> Check again
            </Button>
          </div>
          {data.checks.map((c, i) => (
            <div key={i} className="text-sm">
              <span className={c.status === "fail" ? "text-destructive" : c.status === "warn" ? "text-warning" : "text-success"}>{c.status === "pass" ? "OK" : c.status === "warn" ? "Check" : c.status === "fail" ? "Fix" : "Info"}</span> {c.label}: {c.detail}
              {c.fix ? <div className="text-xs text-muted-foreground">{c.fix}</div> : null}
            </div>
          ))}
        </Card>
      ) : null}
    </div>
  );
}
