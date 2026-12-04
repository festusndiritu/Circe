import { useEffect, useRef, useState, type ReactNode } from "react";

const TONE: Record<string, "ok" | "warn" | "bad" | ""> = {
  running: "ok",
  live: "ok",
  healthy: "ok",
  pass: "ok",
  starting: "warn",
  building: "warn",
  fetching: "warn",
  health_check: "warn",
  queued: "warn",
  degraded: "warn",
  rolled_back: "warn",
  warn: "warn",
  unhealthy: "bad",
  restarting: "bad",
  failed: "bad",
  fail: "bad",
  missing: "bad",
  stopped: "",
  empty: "",
  info: "",
};

const PULSING = new Set(["starting", "building", "fetching", "health_check", "queued", "restarting"]);

const LABEL: Record<string, string> = {
  health_check: "checking health",
  rolled_back: "rolled back",
};

export function Chip({ status }: { status: string }) {
  const tone = TONE[status] ?? "";
  return <span className={`chip ${tone} ${PULSING.has(status) ? "pulse" : ""}`}>{LABEL[status] ?? status}</span>;
}

export function Dot({ status }: { status: string }) {
  const tone = TONE[status] ?? "";
  return <span className={`dot ${tone}`} aria-hidden />;
}

export function Banner({ tone = "", children }: { tone?: "bad" | "warn" | ""; children: ReactNode }) {
  return (
    <div className={`banner ${tone}`} role={tone === "bad" ? "alert" : undefined}>
      {children}
    </div>
  );
}

/** Tiny toast. `show(msg)` from anywhere in the tree that has the hook. */
export function useToast() {
  const [msg, setMsg] = useState<string | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout>>();
  useEffect(() => () => clearTimeout(timer.current), []);
  return {
    show: (m: string) => {
      setMsg(m);
      clearTimeout(timer.current);
      timer.current = setTimeout(() => setMsg(null), 4000);
    },
    node: msg ? (
      <div className="toast" role="status">
        {msg}
      </div>
    ) : null,
  };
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
      className="log"
      role="log"
      aria-live="off"
      onScroll={(e) => {
        const el = e.currentTarget;
        stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 40;
      }}
    >
      {lines.length === 0 ? <span className="muted">Waiting for output...</span> : null}
      {lines.map((l, i) => (
        <div key={i}>
          {l.ts ? <span className="ts">{new Date(l.ts).toLocaleTimeString([], { hour12: false })} </span> : null}
          {l.text}
        </div>
      ))}
    </div>
  );
}
