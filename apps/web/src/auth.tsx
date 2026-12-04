import { Eye, EyeOff, LoaderCircle } from "lucide-react";
import { useState, type ComponentProps, type FormEvent } from "react";
import { api } from "@/api";
import { Field, Logo, ThemeSwitch } from "@/components/common";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";

/* Circuit-style traces run into a hub. Faint until hovered, when they flow; small dots travel along them on their own. */
const TRACES = [
  [[-20, 90], [120, 90], [120, 230], [286, 230], [286, 372]],
  [[620, 150], [480, 150], [480, 290], [314, 290], [314, 372]],
  [[-20, 330], [90, 330], [90, 386], [272, 386]],
  [[-20, 470], [160, 470], [160, 414], [272, 414]],
  [[620, 360], [460, 360], [460, 386], [328, 386]],
  [[620, 520], [500, 520], [500, 414], [328, 414]],
  [[-20, 720], [130, 720], [130, 600], [286, 600], [286, 428]],
  [[620, 690], [440, 690], [440, 560], [314, 560], [314, 428]],
  [[430, -20], [430, 70], [560, 70], [560, 230], [620, 230]],
  [[170, 820], [170, 760], [40, 760], [40, 620], [-20, 620]],
] as const satisfies readonly (readonly Pt[])[];

type Pt = readonly [number, number];
/** Point `d` units from `a` towards `b`. */
const toward = ([ax, ay]: Pt, [bx, by]: Pt, d: number) => {
  const k = Math.min(d, Math.hypot(bx - ax, by - ay) / 2) / Math.hypot(bx - ax, by - ay);
  return `${ax + (bx - ax) * k} ${ay + (by - ay) * k}`;
};
/** Polyline with rounded corners. */
const round = (pts: readonly Pt[], r = 14) =>
  pts.map((p, i) => (i === 0 ? `M${p.join(" ")}` : i === pts.length - 1 ? `L${p.join(" ")}` : `L${toward(p, pts[i - 1]!, r)} Q${p.join(" ")} ${toward(p, pts[i + 1]!, r)}`)).join(" ");

const PATHS = TRACES.map((t) => round(t));

function AuthArt() {
  return (
    <>
      <div className="absolute inset-0 bg-[radial-gradient(var(--border)_1px,transparent_1px)] [background-size:24px_24px] [mask-image:radial-gradient(ellipse_at_center,black,transparent_70%)]" />
      <svg
        viewBox="0 0 600 800"
        preserveAspectRatio="xMidYMid slice"
        className="absolute inset-0 size-full [mask-image:radial-gradient(ellipse_at_center,black_30%,transparent_80%)]"
        fill="none"
        aria-hidden
      >
        {[44, 80, 124].map((r, i) => (
          <circle key={r} cx="300" cy="400" r={r} className="animate-pulse stroke-foreground/[0.06] motion-reduce:animate-none" style={{ animationDelay: `${i}s`, animationDuration: "6s" }} />
        ))}
        {PATHS.map((d) => (
          <g key={d} className="group">
            <path d={d} strokeWidth="16" stroke="transparent" pointerEvents="stroke" />
            <path
              d={d}
              strokeWidth="1"
              className="stroke-foreground/[0.12] transition-[stroke] duration-700 group-hover:animate-flow group-hover:stroke-brand/50 group-hover:[stroke-dasharray:3_10] motion-reduce:group-hover:animate-none"
            />
          </g>
        ))}
        {TRACES.map((t) => (
          <circle key={t.join()} cx={t[2]![0]} cy={t[2]![1]} r="3" className="fill-background stroke-foreground/25" />
        ))}
        <rect x="272" y="372" width="56" height="56" rx="12" className="fill-background stroke-foreground/20" />
        <circle cx="300" cy="400" r="3" className="fill-brand/80" />
        <g className="motion-reduce:hidden">
          {PATHS.map((d, i) => (
            <g key={d} className={i % 3 ? "fill-foreground/60" : "fill-brand drop-shadow-[0_0_4px_var(--color-brand)]"}>
              {[0, 1, 2].map((k) => (
                <circle key={k} r={1.8 - k * 0.5} opacity={1 - k * 0.35}>
                  <animateMotion path={d} dur={`${8 + i * 0.9}s`} begin={`${-i * 2.1 + k * 0.18}s`} repeatCount="indefinite" calcMode="linear" keyTimes="0;1" keyPoints={i % 2 ? "1;0" : "0;1"} />
                </circle>
              ))}
            </g>
          ))}
        </g>
      </svg>
    </>
  );
}

function PasswordInput(props: ComponentProps<"input">) {
  const [show, setShow] = useState(false);
  return (
    <div className="relative">
      <Input type={show ? "text" : "password"} className="pr-10" {...props} />
      <Button type="button" variant="ghost" size="icon" className="absolute inset-y-0 right-0 text-muted-foreground" aria-label={show ? "Hide password" : "Show password"} onClick={() => setShow(!show)}>
        {show ? <EyeOff /> : <Eye />}
      </Button>
    </div>
  );
}

export function AuthPage({ setup, onDone }: { setup: boolean; onDone: () => void }) {
  const [username, setUsername] = useState(setup ? "admin" : "");
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const mismatch = setup && confirm !== "" && confirm !== password;

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await api(setup ? "/api/auth/setup" : "/api/auth/login", { username, password });
      onDone();
    } catch (err) {
      setError((err as Error).message);
      setBusy(false);
    }
  }

  return (
    <div className="grid min-h-screen lg:grid-cols-2">
      <div className="relative hidden flex-col justify-between overflow-hidden border-r bg-muted/40 p-10 lg:flex">
        <AuthArt />
        <Logo className="relative" />
        <p className="relative text-lg">“Your apps, your PC. Deployed from Git in minutes.”</p>
      </div>
      <div className="relative flex items-center justify-center p-6">
        <div className="absolute right-4 top-4">
          <ThemeSwitch compact />
        </div>
        <form onSubmit={submit} className="grid w-full max-w-sm gap-5">
          <Logo className="lg:hidden" />
          <div className="grid gap-1.5">
            <h1 className="text-2xl font-semibold tracking-tight">{setup ? "Set up Reploy" : "Sign in"}</h1>
            <p className="text-sm text-muted-foreground">
              {setup ? "Create the admin account for this PC. It stays on this machine." : "Enter your username and password to sign in."}
            </p>
          </div>
          {error ? <Alert variant="destructive">{error}</Alert> : null}
          <Field label="Username" id="username">
            <Input id="username" autoComplete="username" value={username} onChange={(e) => setUsername(e.target.value)} autoFocus={!setup} />
          </Field>
          <Field label="Password" id="password" hint={setup ? "At least 10 characters. A few random words is fine." : undefined}>
            <PasswordInput id="password" autoComplete={setup ? "new-password" : "current-password"} value={password} onChange={(e) => setPassword(e.target.value)} autoFocus={setup} />
          </Field>
          {setup ? (
            <Field label="Confirm password" id="confirm" hint={mismatch ? <span className="text-destructive">Passwords don't match.</span> : undefined}>
              <PasswordInput id="confirm" autoComplete="new-password" value={confirm} onChange={(e) => setConfirm(e.target.value)} aria-invalid={mismatch} />
            </Field>
          ) : null}
          <Button type="submit" disabled={busy || !username || !password || (setup && password !== confirm)}>
            {busy ? <LoaderCircle className="animate-spin" /> : null}
            {setup ? "Create account" : "Sign in"}
          </Button>
        </form>
      </div>
    </div>
  );
}
