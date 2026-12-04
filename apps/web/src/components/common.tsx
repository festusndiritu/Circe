import * as AlertDialog from "@radix-ui/react-alert-dialog";
import { Monitor, Moon, Search, Sun } from "lucide-react";
import { forwardRef, useEffect, useRef, useState, type ComponentPropsWithoutRef, type ReactNode } from "react";
import { Alert } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { cn } from "@/lib/utils";

/* ---- status: one table drives the badge colour, the dot and the pulse ---- */
type Tone = "success" | "warning" | "destructive" | "secondary";
const TONE: Record<string, Tone> = {
  ...Object.fromEntries(["running", "live", "healthy", "pass", "active", "ok", "synced"].map((s) => [s, "success"])),
  ...Object.fromEntries(["starting", "building", "fetching", "health_check", "queued", "degraded", "rolled_back", "warn", "pending"].map((s) => [s, "warning"])),
  ...Object.fromEntries(["unhealthy", "restarting", "failed", "fail", "missing", "error"].map((s) => [s, "destructive"])),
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

type Theme = "system" | "dark" | "light";
const THEMES: { value: Theme; label: string; icon: typeof Sun }[] = [
  { value: "system", label: "System", icon: Monitor },
  { value: "dark", label: "Dark", icon: Moon },
  { value: "light", label: "Light", icon: Sun },
];
const readTheme = (): Theme => {
  try {
    return (localStorage.theme as Theme) ?? "system";
  } catch {
    return "system";
  }
};

/** Segmented System / Dark / Light control. */
export function ThemeSwitch({ compact }: { compact?: boolean }) {
  const [theme, setTheme] = useState<Theme>(readTheme);
  const pick = (t: Theme) => {
    try {
      if (t === "system") localStorage.removeItem("theme");
      else localStorage.theme = t;
    } catch {}
    setTheme(t);
    dispatchEvent(new Event("reploy:theme"));
  };
  return (
    <div role="radiogroup" aria-label="Theme" className="grid grid-cols-3 gap-1 rounded-lg bg-muted p-1">
      {THEMES.map(({ value, label, icon: Icon }) => (
        <button
          key={value}
          type="button"
          role="radio"
          aria-checked={theme === value}
          aria-label={label}
          title={label}
          onClick={() => pick(value)}
          className="flex h-8 items-center justify-center gap-1.5 rounded-md px-2 text-xs font-medium text-muted-foreground outline-none transition-colors hover:text-foreground focus-visible:ring-[3px] focus-visible:ring-ring/50 aria-checked:bg-background aria-checked:text-foreground aria-checked:shadow-sm"
        >
          <Icon className="size-3.5" />
          {compact ? null : label}
        </button>
      ))}
    </div>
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
  open,
  onOpenChange,
}: {
  title: string;
  description: string;
  action?: string;
  destructive?: boolean;
  onConfirm: () => void;
  children?: ReactNode;
  open?: boolean;
  onOpenChange?: (o: boolean) => void;
}) {
  return (
    <AlertDialog.Root open={open} onOpenChange={onOpenChange}>
      {children ? <AlertDialog.Trigger asChild>{children}</AlertDialog.Trigger> : null}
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

export const SearchInput = ({ value, onChange, placeholder }: { value: string; onChange: (v: string) => void; placeholder: string }) => (
  <div className="relative min-w-48 flex-1">
    <Input className="pr-9" type="search" aria-label={placeholder} placeholder={placeholder} value={value} onChange={(e) => onChange(e.target.value)} />
    <Search aria-hidden className="pointer-events-none absolute right-3 top-2.5 size-4 text-muted-foreground" />
  </div>
);

export const Section = ({ title, sub, actions, children }: { title: ReactNode; sub?: ReactNode; actions?: ReactNode; children?: ReactNode }) => (
  <Card className="gap-4 p-5">
    <div className="flex flex-wrap items-start justify-between gap-3">
      <div className="min-w-0">
        <h2 className="text-lg font-semibold tracking-tight">{title}</h2>
        {sub ? <p className="mt-0.5 text-sm text-muted-foreground">{sub}</p> : null}
      </div>
      {actions ? <div className="flex flex-wrap gap-2">{actions}</div> : null}
    </div>
    {children}
  </Card>
);

export const Blank = ({ children }: { children: ReactNode }) => <p className="rounded-lg border border-dashed px-4 py-10 text-center text-sm text-muted-foreground">{children}</p>;

export const IconButton = forwardRef<HTMLButtonElement, ComponentPropsWithoutRef<typeof Button> & { label: string }>(({ label, ...p }, ref) => (
  <Button ref={ref} variant="ghost" size="icon" aria-label={label} title={label} {...p} />
));
IconButton.displayName = "IconButton";
