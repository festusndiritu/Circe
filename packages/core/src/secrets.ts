import { chmod, mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { run } from "./proc.ts";

const b64 = (u: Uint8Array) => Buffer.from(u).toString("base64");
const unb64 = (s: string): Uint8Array<ArrayBuffer> => new Uint8Array(Buffer.from(s, "base64"));

/** AES-256-GCM sealing of small strings. Token format: v1.<iv>.<ciphertext+tag> (base64). */
export class SecretBox {
  private constructor(private readonly key: CryptoKey) {}

  static async fromKey(raw: Uint8Array): Promise<SecretBox> {
    if (raw.byteLength !== 32) throw new Error("secret key must be 32 bytes");
    const key = await crypto.subtle.importKey("raw", raw as Uint8Array<ArrayBuffer>, "AES-GCM", false, ["encrypt", "decrypt"]);
    return new SecretBox(key);
  }

  static newKey(): Uint8Array {
    return crypto.getRandomValues(new Uint8Array(32));
  }

  async seal(plain: string): Promise<string> {
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const ct = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv }, this.key, new TextEncoder().encode(plain)));
    return `v1.${b64(iv)}.${b64(ct)}`;
  }

  async open(token: string): Promise<string> {
    const [v, iv, ct] = token.split(".");
    if (v !== "v1" || !iv || !ct) throw new Error("unrecognised secret format");
    const pt = await crypto.subtle.decrypt({ name: "AES-GCM", iv: unb64(iv) }, this.key, unb64(ct));
    return new TextDecoder().decode(pt);
  }
}

/** Where the master key lives between runs. */
export interface KeyStore {
  readonly describe: string;
  load(): Promise<Uint8Array | null>;
  save(key: Uint8Array): Promise<void>;
}

/** Plain key file with owner-only permissions. For Linux/dev; not for Windows production. */
export class FileKeyStore implements KeyStore {
  readonly describe: string;
  constructor(private readonly path: string) {
    this.describe = `key file ${path}`;
  }
  async load() {
    try {
      return unb64((await readFile(this.path, "utf8")).trim());
    } catch {
      return null;
    }
  }
  async save(key: Uint8Array) {
    await mkdir(dirname(this.path), { recursive: true });
    await writeFile(this.path, b64(key), { mode: 0o600 });
    await chmod(this.path, 0o600).catch(() => {});
  }
}

const PS = ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-Command"];
const PROTECT = `Add-Type -AssemblyName System.Security; $b=[Convert]::FromBase64String([Console]::In.ReadToEnd().Trim()); [Convert]::ToBase64String([Security.Cryptography.ProtectedData]::Protect($b,$null,'CurrentUser'))`;
const UNPROTECT = `Add-Type -AssemblyName System.Security; $b=[Convert]::FromBase64String([Console]::In.ReadToEnd().Trim()); [Convert]::ToBase64String([Security.Cryptography.ProtectedData]::Unprotect($b,$null,'CurrentUser'))`;

/**
 * Windows DPAPI (current user scope) through PowerShell. The file on disk is useless
 * on any other machine or user account. Verified by P0 spike 5.
 */
export class DpapiKeyStore implements KeyStore {
  readonly describe: string;
  constructor(
    private readonly path: string,
    private readonly powershell = "powershell.exe",
  ) {
    this.describe = `DPAPI-protected key ${path}`;
  }
  async load() {
    let blob: string;
    try {
      blob = (await readFile(this.path, "utf8")).trim();
    } catch {
      return null;
    }
    const r = await run(this.powershell, [...PS, UNPROTECT], { input: blob, timeoutMs: 30_000 });
    if (r.code !== 0) throw new Error(`DPAPI unprotect failed: ${r.stderr.trim()}`);
    return unb64(r.stdout.trim());
  }
  async save(key: Uint8Array) {
    const r = await run(this.powershell, [...PS, PROTECT], { input: b64(key), timeoutMs: 30_000 });
    if (r.code !== 0) throw new Error(`DPAPI protect failed: ${r.stderr.trim()}`);
    await mkdir(dirname(this.path), { recursive: true });
    await writeFile(this.path, r.stdout.trim());
  }
}

export async function loadOrCreateBox(store: KeyStore): Promise<SecretBox> {
  let key = await store.load();
  if (!key) {
    key = SecretBox.newKey();
    await store.save(key);
  }
  return SecretBox.fromKey(key);
}
