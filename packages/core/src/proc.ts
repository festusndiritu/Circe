export interface RunOpts {
  cwd?: string;
  env?: Record<string, string>;
  input?: string;
  timeoutMs?: number;
  onLine?: (line: string) => void;
  signal?: AbortSignal;
}

export interface RunResult {
  code: number;
  stdout: string;
  stderr: string;
}

/**
 * Stop a child and everything it started. On Windows `proc.kill()` leaves grandchildren running (podman starts the
 * compose provider, which starts the build), so the whole tree is ended with taskkill.
 */
export function killTree(proc: { pid: number; kill(): void }) {
  if (process.platform === "win32" && proc.pid) {
    try {
      Bun.spawn(["taskkill", "/PID", String(proc.pid), "/T", "/F"], { stdout: "ignore", stderr: "ignore", stdin: "ignore", windowsHide: true });
      return;
    } catch {
      // fall through to a plain kill
    }
  }
  proc.kill();
}

async function pump(stream: ReadableStream<Uint8Array> | null | undefined, onChunk: (text: string) => void) {
  if (!stream) return;
  const reader = stream.getReader();
  const dec = new TextDecoder();
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    onChunk(dec.decode(value, { stream: true }));
  }
  const tail = dec.decode();
  if (tail) onChunk(tail);
}

/** Splits text chunks into lines, keeping the partial last line until the next chunk. */
export function lineSplitter(emit: (line: string) => void) {
  let buf = "";
  return {
    push(chunk: string) {
      buf += chunk;
      const parts = buf.split(/\r?\n/);
      buf = parts.pop() ?? "";
      for (const p of parts) emit(p);
    },
    flush() {
      if (buf) emit(buf);
      buf = "";
    },
  };
}

/** Run a command to completion. Never throws for a missing binary: returns code 127. */
export async function run(cmd: string, args: string[], o: RunOpts = {}): Promise<RunResult> {
  let proc: ReturnType<typeof Bun.spawn>;
  try {
    proc = Bun.spawn([cmd, ...args], {
      cwd: o.cwd,
      env: o.env ? { ...process.env, ...o.env } : process.env,
      stdin: o.input !== undefined ? new Blob([o.input]) : "ignore",
      stdout: "pipe",
      stderr: "pipe",
      // circe.exe has no console, so without this Windows opens a new window for every program it starts.
      windowsHide: true,
    });
  } catch (e) {
    return { code: 127, stdout: "", stderr: `failed to start ${cmd}: ${(e as Error).message}` };
  }

  let timer: ReturnType<typeof setTimeout> | undefined;
  if (o.timeoutMs) timer = setTimeout(() => killTree(proc), o.timeoutMs);
  const onAbort = () => killTree(proc);
  o.signal?.addEventListener("abort", onAbort, { once: true });

  let stdout = "";
  let stderr = "";
  const outSplit = lineSplitter((l) => o.onLine?.(l));
  const errSplit = lineSplitter((l) => o.onLine?.(l));
  await Promise.all([
    pump(proc.stdout as ReadableStream<Uint8Array>, (t) => {
      stdout += t;
      outSplit.push(t);
    }),
    pump(proc.stderr as ReadableStream<Uint8Array>, (t) => {
      stderr += t;
      errSplit.push(t);
    }),
  ]);
  outSplit.flush();
  errSplit.flush();
  const code = await proc.exited;
  if (timer) clearTimeout(timer);
  o.signal?.removeEventListener("abort", onAbort);
  return { code, stdout, stderr };
}

/**
 * Stream stdout+stderr of a long-running command line by line until it exits or `signal` aborts.
 * Aborting kills the child process.
 */
export async function* streamLines(
  cmd: string,
  args: string[],
  o: { cwd?: string; signal?: AbortSignal } = {},
): AsyncGenerator<string> {
  const queue: string[] = [];
  let wake: (() => void) | null = null;
  let finished = false;
  const notify = () => {
    wake?.();
    wake = null;
  };

  let proc: ReturnType<typeof Bun.spawn>;
  try {
    proc = Bun.spawn([cmd, ...args], { cwd: o.cwd, stdin: "ignore", stdout: "pipe", stderr: "pipe", windowsHide: true });
  } catch (e) {
    throw new Error(`failed to start ${cmd}: ${(e as Error).message}`);
  }

  const onAbort = () => {
    proc.kill();
    // A grandchild may keep the pipes open after the child dies; do not wait for it.
    finished = true;
    notify();
  };
  if (o.signal?.aborted) onAbort();
  o.signal?.addEventListener("abort", onAbort, { once: true });

  const push = (l: string) => {
    queue.push(l);
    notify();
  };
  const a = lineSplitter(push);
  const b = lineSplitter(push);
  const done = Promise.all([
    pump(proc.stdout as ReadableStream<Uint8Array>, (t) => a.push(t)),
    pump(proc.stderr as ReadableStream<Uint8Array>, (t) => b.push(t)),
  ]).then(() => {
    a.flush();
    b.flush();
    finished = true;
    notify();
  });

  try {
    for (;;) {
      while (queue.length) yield queue.shift() as string;
      if (finished) break;
      await new Promise<void>((r) => (wake = r));
    }
  } finally {
    proc.kill();
    o.signal?.removeEventListener("abort", onAbort);
    await Promise.race([done.catch(() => {}), new Promise((r) => setTimeout(r, 500))]);
  }
}

export async function which(cmd: string): Promise<boolean> {
  return Bun.which(cmd) !== null;
}
