import * as Popover from "@radix-ui/react-popover";
import { AppWindow, Check, Cloud, Copy, Database, Globe, Monitor, Moon, Search, Shield, Sun } from "lucide-react";
import { forwardRef, useEffect, useRef, useState, type ComponentPropsWithoutRef, type ReactNode } from "react";
import { toast } from "sonner";
import type { DbEngine, ServiceKind } from "@/api";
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
/** The Spark mark: a C holding a four-point spark. Same geometry as brand/circe-icon-small.svg, drawn heavy for small sizes. */
export const LogoMark = ({ className }: { className?: string }) => (
  <svg viewBox="0 0 512 512" aria-hidden className={cn("size-7 shrink-0", className)}>
    <rect width="512" height="512" rx="104" className="fill-brand" />
    <g transform="translate(256 256) scale(1.1) translate(-248 -256)" fill="#fff">
      <path d="M356 150a150 150 0 1 0 0 212" fill="none" stroke="#fff" strokeWidth="56" strokeLinecap="round" />
      <path d="M336 160Q353.28 238.72 432 256Q353.28 273.28 336 352Q318.72 273.28 240 256Q318.72 238.72 336 160Z" />
    </g>
  </svg>
);

export const Logo = ({ className, iconOnly }: { className?: string; iconOnly?: boolean }) => (
  <span className={cn("flex items-center gap-2.5 text-lg font-semibold tracking-tight", className)}>
    <LogoMark />
    <span className={cn(iconOnly && "sr-only")}>Circe</span>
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
    dispatchEvent(new Event("circe:theme"));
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

/* ---- confirmation: no dialog. Next to a button it is a small card anchored to it; otherwise a bar in the page ---- */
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
  const [own, setOwn] = useState(false);
  const isOpen = open ?? own;
  const setOpen = (o: boolean) => (onOpenChange ? onOpenChange(o) : setOwn(o));
  const body = (
    <>
      <p className="font-semibold">{title}</p>
      <p className="whitespace-pre-line text-sm text-muted-foreground">{description}</p>
      <div className="flex justify-end gap-2">
        <Button size="sm" variant="outline" onClick={() => setOpen(false)}>
          Cancel
        </Button>
        <Button
          size="sm"
          variant={destructive ? "destructive" : "default"}
          onClick={() => {
            setOpen(false);
            onConfirm();
          }}
        >
          {action}
        </Button>
      </div>
    </>
  );
  if (children)
    return (
      <Popover.Root open={isOpen} onOpenChange={setOpen}>
        <Popover.Trigger asChild>{children}</Popover.Trigger>
        <Popover.Portal>
          <Popover.Content align="end" sideOffset={6} collisionPadding={12} className="z-50 grid w-80 max-w-[calc(100vw-1.5rem)] gap-3 rounded-xl border bg-card p-4 shadow-lg outline-none">
            {body}
          </Popover.Content>
        </Popover.Portal>
      </Popover.Root>
    );
  return isOpen ? (
    <div role="alert" className="grid gap-3 rounded-xl border border-warning/40 bg-warning/10 p-4">
      {body}
    </div>
  ) : null;
}

/** Asks for the account password in the page, where the button that needed it was. */
export function PasswordPrompt({ title, description, submit = "Show", busy, onSubmit, onCancel }: { title: string; description: string; submit?: string; busy?: boolean; onSubmit: (password: string) => void; onCancel: () => void }) {
  const [password, setPassword] = useState("");
  return (
    <form
      data-dirty-ignore
      className="grid gap-3 rounded-xl border bg-muted/40 p-4"
      onSubmit={(e) => {
        e.preventDefault();
        if (password && !busy) onSubmit(password);
      }}
    >
      <div>
        <p className="font-semibold">{title}</p>
        <p className="text-sm text-muted-foreground">{description}</p>
      </div>
      <Input type="password" aria-label="Password" autoFocus autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} />
      <div className="flex justify-end gap-2">
        <Button type="button" variant="outline" onClick={onCancel} disabled={busy}>
          Cancel
        </Button>
        <Button type="submit" disabled={!password || busy}>
          {busy ? "Working..." : submit}
        </Button>
      </div>
    </form>
  );
}

export type LogLevel = "info" | "debug" | "warning" | "error" | "success";
export const LOG_LEVELS: LogLevel[] = ["info", "debug", "warning", "error", "success"];

/** Logs carry no level of their own, so guess it from the words in the line. */
export function levelOf(text: string): LogLevel {
  if (/\b(error|fatal|panic|exception|failed|traceback)\b/i.test(text)) return "error";
  if (/\b(warn|warning|deprecated)\b/i.test(text)) return "warning";
  if (/\bdebug\b|\bnetwork\s+http|\blocal\s+http/i.test(text)) return "debug";
  if (/\b(success|successfully|completed|ready in|listening on|started|done)\b/i.test(text)) return "success";
  return "info";
}

const LEVEL_STYLE: Record<LogLevel, { pill: string; row: string; bar: string }> = {
  info: { pill: "bg-blue-500/15 text-blue-400", row: "", bar: "bg-blue-500/70" },
  debug: { pill: "bg-amber-500/15 text-amber-400", row: "bg-amber-500/10", bar: "bg-amber-500/80" },
  warning: { pill: "bg-amber-500/15 text-amber-400", row: "bg-amber-500/10", bar: "bg-amber-500/80" },
  error: { pill: "bg-red-500/15 text-red-400", row: "bg-red-500/10", bar: "bg-red-500/80" },
  success: { pill: "bg-emerald-500/15 text-emerald-400", row: "", bar: "bg-emerald-500/80" },
};

/** Auto-scrolling log box that follows new lines unless the user scrolls up. Each line gets a level tag. */
export function LogView({ lines, className }: { lines: { ts?: number; text: string }[]; className?: string }) {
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
      className={cn("h-[min(62vh,560px)] overflow-auto rounded-xl border bg-zinc-950 p-2 font-mono text-[12.5px] leading-relaxed text-zinc-200", className)}
      onScroll={(e) => {
        const el = e.currentTarget;
        stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 40;
      }}
    >
      {lines.length === 0 ? <span className="p-2 text-zinc-500">Waiting for output...</span> : null}
      {lines.map((l, i) => {
        const level = levelOf(l.text);
        const st = LEVEL_STYLE[level];
        return (
          <div key={i} className={cn("flex items-start gap-2 whitespace-pre-wrap break-words px-1 py-px", st.row)}>
            <span aria-hidden className={cn("mt-0.5 w-1 shrink-0 self-stretch rounded-sm", st.bar)} />
            <span className={cn("mt-px w-16 shrink-0 select-none rounded-full px-1.5 text-center text-[10px] leading-4", st.pill)}>{level}</span>
            {l.ts ? <span className="select-none text-zinc-500">{new Date(l.ts).toLocaleTimeString([], { hour12: false })}</span> : null}
            <span className="min-w-0 flex-1">{l.text}</span>
          </div>
        );
      })}
    </div>
  );
}

/** Icon button that copies `value` to the clipboard. */
export function CopyButton({ value, label = "Copy", children }: { value: string; label?: string; children?: ReactNode }) {
  const [done, setDone] = useState(false);
  return (
    <Button
      type="button"
      variant="outline"
      size={children ? "default" : "icon"}
      aria-label={label}
      title={label}
      onClick={async () => {
        try {
          await navigator.clipboard.writeText(value);
          setDone(true);
          setTimeout(() => setDone(false), 1500);
        } catch {
          toast.error("Could not copy. Select the text and copy it by hand.");
        }
      }}
    >
      {done ? <Check /> : <Copy />}
      {children}
    </Button>
  );
}

/* ---- service icons: one glyph per kind of service, tinted per database ---- */
const ENGINE_TINT: Record<DbEngine, string> = { postgres: "text-sky-500", mysql: "text-orange-400", mariadb: "text-amber-600", mongo: "text-green-500", redis: "text-red-500" };
export function ServiceIcon({ kind, engine, className }: { kind: ServiceKind; engine?: DbEngine | null; className?: string }) {
  const cls = cn("size-5 shrink-0", engine ? ENGINE_TINT[engine] : "text-muted-foreground", className);
  if (kind === "database") return <Database aria-label={engine ?? "database"} className={cls} />;
  if (kind === "proxy") return <Shield aria-label="proxy" className={cls} />;
  if (kind === "tunnel") return <Cloud aria-label="tunnel" className={cls} />;
  return kind === "app" ? <Globe aria-label="app" className={cls} /> : <AppWindow className={cls} />;
}

/* ---- charts: small, dependency-free SVG ---- */
const compact = (n: number) => (n >= 100 ? n.toFixed(0) : n >= 10 ? n.toFixed(1) : n.toFixed(2)).replace(/\.0+$/, "");

/** Filled line chart. `max` fixes the top of the scale; otherwise it follows the data. */
export function AreaChart({ values, color, max, format = compact, height = 110, empty = "Collecting data..." }: { values: number[]; color: string; max?: number; format?: (n: number) => string; height?: number; empty?: string }) {
  const id = useRef(`g${Math.random().toString(36).slice(2, 8)}`).current;
  if (values.length < 2) return <div style={{ height }} className="grid place-items-center text-xs text-muted-foreground">{empty}</div>;
  const top = max ?? Math.max(1e-9, ...values) * 1.1;
  const W = 600;
  const pad = { l: 52, r: 6, t: 6, b: 6 };
  const iw = W - pad.l - pad.r;
  const ih = height - pad.t - pad.b;
  const x = (i: number) => pad.l + (i / (values.length - 1)) * iw;
  const y = (v: number) => pad.t + ih - Math.min(1, Math.max(0, v / top)) * ih;
  const line = values.map((v, i) => `${i ? "L" : "M"}${x(i).toFixed(1)},${y(v).toFixed(1)}`).join(" ");
  const ticks = [0, 0.25, 0.5, 0.75, 1];
  return (
    <svg viewBox={`0 0 ${W} ${height}`} width="100%" height={height} role="img" className="overflow-visible">
      <defs>
        <linearGradient id={id} x1="0" x2="0" y1="0" y2="1">
          <stop offset="0%" stopColor={color} stopOpacity="0.45" />
          <stop offset="100%" stopColor={color} stopOpacity="0" />
        </linearGradient>
      </defs>
      {ticks.map((t) => (
        <g key={t}>
          <line x1={pad.l} x2={W - pad.r} y1={y(top * t)} y2={y(top * t)} className="stroke-border" strokeDasharray="2 4" />
          <text x={pad.l - 6} y={y(top * t) + 3} textAnchor="end" className="fill-muted-foreground text-[10px]">
            {format(top * t)}
          </text>
        </g>
      ))}
      <path d={`${line} L${x(values.length - 1)},${y(0)} L${x(0)},${y(0)} Z`} fill={`url(#${id})`} />
      <path d={line} fill="none" stroke={color} strokeWidth="1.5" strokeLinejoin="round" />
    </svg>
  );
}

/** Ring split into labelled slices, with a total in the middle. */
export function Donut({ slices, centre, caption }: { slices: { label: string; value: number; color: string }[]; centre: string; caption: string }) {
  const total = slices.reduce((n, s) => n + s.value, 0);
  const R = 62;
  const C = 2 * Math.PI * R;
  let offset = 0;
  return (
    <div className="grid justify-items-center gap-4">
      <svg viewBox="0 0 160 160" width="170" height="170" role="img" aria-label={`${caption}: ${centre}`}>
        <circle cx="80" cy="80" r={R} fill="none" strokeWidth="16" className="stroke-muted" />
        {total > 0
          ? slices.map((s) => {
              const len = (s.value / total) * C;
              const el = <circle key={s.label} cx="80" cy="80" r={R} fill="none" stroke={s.color} strokeWidth="16" strokeDasharray={`${len} ${C - len}`} strokeDashoffset={-offset} transform="rotate(-90 80 80)" />;
              offset += len;
              return el;
            })
          : null}
        <text x="80" y="82" textAnchor="middle" className="fill-foreground text-[19px] font-bold">{centre}</text>
        <text x="80" y="98" textAnchor="middle" className="fill-muted-foreground text-[9px]">{caption}</text>
      </svg>
      <ul className="flex flex-wrap justify-center gap-x-4 gap-y-1 text-xs">
        {slices.map((s) => (
          <li key={s.label} className="flex items-center gap-1.5">
            <span className="size-2 rounded-[2px]" style={{ background: s.color }} />
            {s.label}
          </li>
        ))}
      </ul>
    </div>
  );
}

/** Thin used-of-total bar. */
export const Meter = ({ value }: { value: number }) => (
  <div className="h-2.5 w-full overflow-hidden rounded-full bg-muted" role="presentation">
    <div className="h-full rounded-full bg-foreground/80 transition-[width]" style={{ width: `${Math.min(100, Math.max(0, value))}%` }} />
  </div>
);

export const SearchInput = ({ value, onChange, placeholder }: { value: string; onChange: (v: string) => void; placeholder: string }) => (
  <div data-dirty-ignore className="relative min-w-48 flex-1">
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
