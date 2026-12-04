import { Eye, EyeOff, LoaderCircle } from "lucide-react";
import { useState, type ComponentProps, type FormEvent } from "react";
import { api } from "@/api";
import { Field, Logo, ThemeToggle } from "@/components/common";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";

/* Lines converge on a hub. Dim until hovered, when they start to flow; dots travel along them on their own. */
const LINES = [
  "M-20 140 C 180 140 200 400 300 400",
  "M620 100 C 440 150 420 400 300 400",
  "M-20 700 C 150 650 210 400 300 400",
  "M620 740 C 450 680 390 400 300 400",
  "M300 -20 C 300 160 300 260 300 400",
  "M300 820 C 300 640 300 540 300 400",
  "M-20 300 C 150 340 450 260 620 330",
  "M-20 520 C 150 470 450 570 620 480",
];

function AuthArt() {
  return (
    <>
      <div className="absolute inset-0 bg-[radial-gradient(var(--border)_1px,transparent_1px)] [background-size:24px_24px] [mask-image:radial-gradient(ellipse_at_center,black,transparent_75%)]" />
      <svg viewBox="0 0 600 800" preserveAspectRatio="xMidYMid slice" className="absolute inset-0 size-full" fill="none" aria-hidden>
        {LINES.map((d) => (
          <g key={d} className="group">
            <path d={d} strokeWidth="18" stroke="transparent" pointerEvents="stroke" />
            <path
              d={d}
              strokeWidth="1.25"
              className="stroke-foreground/15 transition-[stroke] duration-500 group-hover:animate-flow group-hover:stroke-brand/70 group-hover:[stroke-dasharray:4_12] motion-reduce:group-hover:animate-none"
            />
          </g>
        ))}
        <circle cx="300" cy="400" r="26" className="animate-pulse stroke-brand/40 motion-reduce:animate-none" />
        <circle cx="300" cy="400" r="6" className="fill-brand drop-shadow-[0_0_8px_var(--color-brand)]" />
        <g className="fill-brand drop-shadow-[0_0_6px_var(--color-brand)] motion-reduce:hidden">
          {LINES.map((d, i) => (
            <circle key={d} r="2.5">
              <animateMotion path={d} dur={`${5 + i * 0.7}s`} begin={`${-i * 1.3}s`} repeatCount="indefinite" calcMode="linear" keyTimes="0;1" keyPoints={i % 2 ? "1;0" : "0;1"} />
            </circle>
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
          <ThemeToggle />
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
