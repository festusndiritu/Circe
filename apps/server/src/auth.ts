import type { Store } from "./store.ts";

const SESSION_MS = 12 * 60 * 60 * 1000;
const MAX_FAILS = 5;
const LOCK_MS = 5 * 60 * 1000;
export const MIN_PASSWORD = 10;

const sha256 = (s: string) => new Bun.CryptoHasher("sha256").update(s).digest("hex");

export type LoginResult = { ok: true; token: string; username: string } | { ok: false; reason: "invalid" | "locked"; retryAfterSec?: number };

export class Auth {
  private dummyHash: Promise<string>;
  constructor(
    private readonly store: Store,
    private readonly now: () => number = () => Date.now(),
  ) {
    this.dummyHash = Bun.password.hash("reploy-dummy-password");
  }

  hasUsers(): boolean {
    return (this.store.db.query("SELECT COUNT(*) AS n FROM users").get() as { n: number }).n > 0;
  }

  /** First-run only. Creates the admin account. */
  async setup(username: string, password: string): Promise<void> {
    if (this.hasUsers()) throw new Error("already set up");
    username = username.trim();
    if (username.length < 3) throw new Error("username must be at least 3 characters");
    if (password.length < MIN_PASSWORD) throw new Error(`password must be at least ${MIN_PASSWORD} characters`);
    const hash = await Bun.password.hash(password);
    this.store.db.query("INSERT INTO users(username,pass_hash,created_at) VALUES(?,?,?)").run(username, hash, this.now());
    this.store.audit(username, "auth.setup");
  }

  async login(username: string, password: string): Promise<LoginResult> {
    const u = this.store.db.query("SELECT * FROM users WHERE username = ?").get(username.trim()) as
      | { id: number; username: string; pass_hash: string; failed: number; locked_until: number }
      | null;
    if (!u) {
      await Bun.password.verify(password, await this.dummyHash); // keep timing similar
      return { ok: false, reason: "invalid" };
    }
    if (u.locked_until > this.now()) {
      return { ok: false, reason: "locked", retryAfterSec: Math.ceil((u.locked_until - this.now()) / 1000) };
    }
    if (!(await Bun.password.verify(password, u.pass_hash))) {
      const failed = u.failed + 1;
      const lock = failed >= MAX_FAILS ? this.now() + LOCK_MS : 0;
      this.store.db.query("UPDATE users SET failed=?, locked_until=? WHERE id=?").run(lock ? 0 : failed, lock, u.id);
      this.store.audit(u.username, lock ? "auth.locked" : "auth.failed");
      return { ok: false, reason: "invalid" };
    }
    this.store.db.query("UPDATE users SET failed=0, locked_until=0 WHERE id=?").run(u.id);
    const token = Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString("base64url");
    this.store.db
      .query("INSERT INTO sessions(token_hash,user_id,created_at,expires_at) VALUES(?,?,?,?)")
      .run(sha256(token), u.id, this.now(), this.now() + SESSION_MS);
    this.store.db.query("DELETE FROM sessions WHERE expires_at < ?").run(this.now());
    this.store.audit(u.username, "auth.login");
    return { ok: true, token, username: u.username };
  }

  validate(token: string | undefined): { userId: number; username: string } | null {
    if (!token) return null;
    const r = this.store.db
      .query("SELECT u.id AS id, u.username AS username FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token_hash = ? AND s.expires_at > ?")
      .get(sha256(token), this.now()) as { id: number; username: string } | null;
    return r ? { userId: r.id, username: r.username } : null;
  }

  logout(token: string | undefined) {
    if (token) this.store.db.query("DELETE FROM sessions WHERE token_hash = ?").run(sha256(token));
  }

  /** Re-check the password of a signed-in user before sensitive actions. Shares the login lockout. */
  async verify(username: string, password: string): Promise<boolean> {
    const u = this.store.db.query("SELECT id, pass_hash, failed, locked_until FROM users WHERE username=?").get(username) as
      | { id: number; pass_hash: string; failed: number; locked_until: number }
      | null;
    if (!u || u.locked_until > this.now()) return false;
    const ok = await Bun.password.verify(password, u.pass_hash);
    const failed = ok ? 0 : u.failed + 1;
    const lock = failed >= MAX_FAILS ? this.now() + LOCK_MS : 0;
    this.store.db.query("UPDATE users SET failed=?, locked_until=? WHERE id=?").run(lock ? 0 : failed, lock, u.id);
    return ok;
  }

  /** Sets a new password and signs out every other session. */
  async changePassword(username: string, next: string, keepToken?: string): Promise<void> {
    if (next.length < MIN_PASSWORD) throw new Error(`password must be at least ${MIN_PASSWORD} characters`);
    const hash = await Bun.password.hash(next);
    this.store.db.query("UPDATE users SET pass_hash=? WHERE username=?").run(hash, username);
    this.store.db
      .query("DELETE FROM sessions WHERE user_id=(SELECT id FROM users WHERE username=?) AND token_hash<>?")
      .run(username, keepToken ? sha256(keepToken) : "");
    this.store.audit(username, "auth.password");
  }
}
