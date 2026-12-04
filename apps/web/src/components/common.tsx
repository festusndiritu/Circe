import * as AlertDialog from "@radix-ui/react-alert-dialog";
import { Moon, Sun } from "lucide-react";
import { useEffect, useRef, type ReactNode } from "react";
import { Alert } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Label } from "@/components/ui/label";
import { cn } from "@/lib/utils";

/* ---- status: one table drives the badge colour, the dot and the pulse ---- */
type Tone = "success" | "warning" | "destructive" | "secondary";
const TONE: Record<string, Tone> = {
  ...Object.fromEntries(["running", "live", "healthy", "pass"].map((s) => [s, "success"])),
  ...Object.fromEntries(["starting", "building", "fetching", "health_check", "queued", "degraded", "rolled_back", "warn"].map((s) => [s, "warning"])),
  ...Object.fromEntries(["unhealthy", "restarting", "failed", "fail", "missing"].map((s) => [s, "destructive"])),
};
const DOT: Record<Tone, string> = { success: "bg-success", warning: "bg-warning", destructive: "bg-destructive", secondary: "bg-muted-foreground/50" };
const PULSING = new Set(["starting", "building", "fetching", "health_check", "queued", "restarting"]);

export const Dot = ({ status }: { status: string }) => (
  <span aria-hidden className={cn("size-1.5 shrink-0 rounded-full", DOT[TONE[status] ?? "secondary"], PULSING.has(status) && "animate-pulse")} />
);

export const StatusBadge = ({ status }: { status: string }) => (
  <Badge variant={TONE[status] ?? "secondary"}>
    <Dot status={status} />
    {status.replace(/_/g, " ")}
  </Badge>
);

/* ---- branding and theme ---- */
export const Logo = ({ className }: { className?: string }) => (
  <span className={cn("flex items-center gap-2.5 text-lg font-semibold tracking-tight", className)}>
    <span className="grid size-7 place-items-center rounded-lg bg-brand text-sm font-extrabold text-white">R</span>
    Reploy
  </span>
);

export function ThemeToggle() {
  const toggle = () => {
    const dark = document.documentElement.classList.toggle("dark");
    localStorage.theme = dark ? "dark" : "light";
  };
  return (
    <Button variant="ghost" size="icon" onClick={toggle} aria-label="Toggle theme">
      <Sun className="dark:hidden" />
      <Moon className="hidden dark:block" />
    </Button>
  );
}

/* ---- page building blocks ---- */
export const PageHeader = ({ title, sub, children }: { title: ReactNode; sub?: ReactNode; children?: ReactNode }) => (
  <div className="mb-6 flex flex-wrap items-start justify-between gap-4">
    <div className="min-w-0">
      <h1 className="flex items-center gap-3 text-2xl font-semibold tracking-tight">{title}</h1>
      {sub ? <p className="mt-1 text-sm text-muted-foreground">{sub}</p> : null}
    </div>
    <div className="flex flex-wrap items-center gap-2">{children}</div>
  </div>
);

export const Empty = ({ title, children }: { title: string; children: ReactNode }) => (
  <Card className="items-center px-6 py-12 text-center">
    <h2 className="font-semibold">{title}</h2>
    <div className="max-w-md space-y-4 text-sm text-muted-foreground">{children}</div>
  </Card>
);

/** Shown while a `useLoad` has no data yet: the error if there is one, otherwise a loading hint. */
export const Pending = ({ error }: { error: string | null }) =>
  error ? <Alert variant="destructive">{error}</Alert> : <p className="text-sm text-muted-foreground">Loading...</p>;

export const Field = ({ label, id, hint, children }: { label: ReactNode; id?: string; hint?: ReactNode; children: ReactNode }) => (
  <div className="grid gap-2">
    <Label htmlFor={id}>{label}</Label>
    {children}
    {hint ? <p className="text-xs text-muted-foreground">{hint}</p> : null}
  </div>
);

export const Mono = ({ className, ...p }: React.ComponentProps<"span">) => <span className={cn("font-mono text-xs text-muted-foreground", className)} {...p} />;

/* ---- confirmation dialog around any trigger button ---- */
export function Confirm({
  title,
  description,
  action = "Confirm",
  destructive,
  onConfirm,
  children,
}: {
  title: string;
  description: string;
  action?: string;
  destructive?: boolean;
  onConfirm: () => void;
  children: ReactNode;
}) {
  return (
    <AlertDialog.Root>
      <AlertDialog.Trigger asChild>{children}</AlertDialog.Trigger>
      <AlertDialog.Portal>
        <AlertDialog.Overlay className="fixed inset-0 z-50 bg-black/50" />
        <AlertDialog.Content className="fixed left-1/2 top-1/2 z-50 grid w-[calc(100%-2rem)] max-w-md -translate-x-1/2 -translate-y-1/2 gap-4 rounded-xl border bg-card p-6 shadow-lg">
          <AlertDialog.Title className="font-semibold">{title}</AlertDialog.Title>
          <AlertDialog.Description className="whitespace-pre-line text-sm text-muted-foreground">{description}</AlertDialog.Description>
          <div className="flex justify-end gap-2">
            <AlertDialog.Cancel asChild>
              <Button variant="outline">Cancel</Button>
            </AlertDialog.Cancel>
            <AlertDialog.Action asChild>
              <Button variant={destructive ? "destructive" : "default"} onClick={onConfirm}>
                {action}
              </Button>
            </AlertDialog.Action>
          </div>
        </AlertDialog.Content>
      </AlertDialog.Portal>
    </AlertDialog.Root>
  );
}

/** Auto-scrolling log box that follows new lines unless the user scrolls up. */
export function LogView({ lines }: { lines: { ts?: number; text: string }[] }) {
  const ref = useRef<HTMLDivElement>(null);
  const stick = useRef(true);
  useEffect(() => {
    const el = ref.current;
    if (el && stick.current) el.scrollTop = el.scrollHeight;
  }, [lines]);
  return (
    <div
      ref={ref}
      role="log"
      aria-live="off"
      className="h-[min(62vh,560px)] overflow-auto whitespace-pre-wrap break-words rounded-xl border bg-zinc-950 p-4 font-mono text-[12.5px] leading-relaxed text-zinc-200"
      onScroll={(e) => {
        const el = e.currentTarget;
        stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 40;
      }}
    >
      {lines.length === 0 ? <span className="text-zinc-500">Waiting for output...</span> : null}
      {lines.map((l, i) => (
        <div key={i}>
          {l.ts ? <span className="select-none text-zinc-500">{new Date(l.ts).toLocaleTimeString([], { hour12: false })} </span> : null}
          {l.text}
        </div>
      ))}
    </div>
  );
}
