/* Server-only. The malware scanner adapter (owner's decision D2, phase 1a): every upload is scanned before it is stored when a scanner is
   configured. The scanner is the owner's own service (for example ClamAV behind a small authenticated HTTP wrapper,
   docs/guides/SUPABASE.md section 4k); Selvara only speaks this contract:

     POST {SCANNER_URL}/scan
       Authorization: Bearer {SCANNER_API_KEY}
       Content-Type: application/octet-stream
       body: the file's bytes
     200 with JSON { "clean": true } or { "clean": false, "signature": "Eicar-Signature" } (optionally "engine": "ClamAV 1.4")

   Anything else (another status, another body, a network error, no answer within SCANNER_TIMEOUT_MS, 20 seconds by default) is a failure:
   the upload is refused ("could not be scanned"), never let through. A SCANNER_URL that is not https (http only for localhost, for local
   testing) or without SCANNER_API_KEY is a misconfiguration: every upload fails until it is fixed. Without SCANNER_URL nothing is scanned:
   the stored file records "Not scanned", the request logs upload.scan.skipped, and GET /api/system/ready says scanner: "not configured". */

export type ScanOutcome = { clean: true; engine?: string } | { clean: false; signature: string; engine?: string };
export interface Scanner {
  /** Throws when the file could not be scanned. */
  scan(bytes: Uint8Array): Promise<ScanOutcome>;
}
/** What is recorded on a stored file. */
export type ScanRecord = { status: "Clean"; at: string; engine?: string } | { status: "Not scanned" };
export type ScannerState = "configured" | "not configured" | "misconfigured";

export const SCANNER_TIMEOUT_DEFAULT = 20_000;
type Fetch = (url: string, init: { method: string; headers: Record<string, string>; body: Uint8Array; signal: AbortSignal; redirect: "error" }) => Promise<{ ok: boolean; status: number; json(): Promise<unknown> }>;

const short = (v: unknown, n: number) => (typeof v === "string" ? v.replace(/[^\x20-\x7e]/g, "").slice(0, n) : undefined);
export class HttpScanner implements Scanner {
  constructor(private url: string, private key: string, private timeoutMs: number, private fetcher: Fetch) {}
  async scan(bytes: Uint8Array): Promise<ScanOutcome> {
    const ctl = new AbortController(); const timer = setTimeout(() => ctl.abort(), this.timeoutMs);
    try {
      const res = await this.fetcher(`${this.url}/scan`, { method: "POST", headers: { Authorization: `Bearer ${this.key}`, "Content-Type": "application/octet-stream", Accept: "application/json" }, body: bytes, signal: ctl.signal, redirect: "error" });
      if (!res.ok) throw new Error(`scanner answered ${res.status}`);
      const j = (await res.json()) as { clean?: unknown; signature?: unknown; engine?: unknown } | null;
      if (!j || typeof j !== "object" || typeof j.clean !== "boolean") throw new Error("scanner answer is not { clean: boolean }");
      const engine = short(j.engine, 60);
      return j.clean ? { clean: true, ...(engine ? { engine } : {}) } : { clean: false, signature: short(j.signature, 120) || "unnamed", ...(engine ? { engine } : {}) };
    } finally { clearTimeout(timer); }
  }
}
/** A scanner that always fails (a SCANNER_URL that cannot be used): uploads are refused until the configuration is fixed. */
class BrokenScanner implements Scanner { async scan(): Promise<ScanOutcome> { throw new Error("scanner misconfigured"); } }

/** The scanner from the environment: null when SCANNER_URL is not set. */
export function scannerFromEnv(e: Record<string, string | undefined>, fetcher: Fetch = fetch as unknown as Fetch): { scanner: Scanner | null; state: ScannerState } {
  const raw = (e.SCANNER_URL ?? "").trim();
  if (!raw) return { scanner: null, state: "not configured" };
  let url: URL | null = null; try { url = new URL(raw); } catch { /* below */ }
  const local = url?.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
  const key = (e.SCANNER_API_KEY ?? "").trim();
  if (!url || (url.protocol !== "https:" && !local) || url.username || url.password || url.search || url.hash || !key) return { scanner: new BrokenScanner(), state: "misconfigured" };
  const t = Number(e.SCANNER_TIMEOUT_MS); const timeout = Number.isInteger(t) && t >= 1000 && t <= 55_000 ? t : SCANNER_TIMEOUT_DEFAULT;
  return { scanner: new HttpScanner(url.origin + url.pathname.replace(/\/+$/, ""), key, timeout, fetcher), state: "configured" };
}
