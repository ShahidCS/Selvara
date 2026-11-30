/* The audit chain's head, recorded outside the database (GAP-069). Every audit log export and evidence package carries the head of the chain
   it was taken from (scope, entry number, hash, time). Checking such a record later says whether the chain still contains it: that entry
   exists with that hash, and it is not beyond the current head. Verification also compares the newest entry with the head the database keeps,
   so removing the newest entries is reported. Shared by the server (stand-in chain for tests) and the demonstration build; the database does
   the real check (migration 0020). */

/** The head of one chain: `scope` is "platform" or the company's id; `n` the newest entry's number (0: empty); `hash` its hash; `at` when read. */
export interface ChainHead { scope: string; n: number; hash: string; at: string }
/** A head recorded earlier, given back to check the chain against it. */
export interface ExpectedHead { n: number; hash: string }
export type HeadReason = "entry" | "gap" | "head-ahead" | "head-hash" | "head-behind" | "no-head";
export type AnchorReason = "ok" | "beyond-head" | "missing" | "hash-differs";
export interface AnchorResult { n: number; hash: string; contained: boolean; reason: AnchorReason }
/** The full check: the first entry that fails (null: intact) and why, the number of entries, and the exported head's result when one was given. */
export interface ChainCheck { firstBad: number | null; reason: HeadReason | null; entries: number; head: { n: number; hash: string }; anchor?: AnchorResult }

const SHA256 = /^[0-9a-f]{64}$/;
/** Reads an exported head from a request body: null when none was given, "invalid" when it is not an entry number and a hash of the expected form. */
export function parseExpectedHead(v: unknown, hashRe: RegExp = SHA256): ExpectedHead | null | "invalid" {
  if (v === undefined || v === null) return null;
  if (typeof v !== "object" || Array.isArray(v)) return "invalid";
  const o = v as Record<string, unknown>;
  const n = typeof o.n === "string" && /^\d{1,15}$/.test(o.n.trim()) ? Number(o.n.trim()) : o.n;
  const hash = typeof o.hash === "string" ? o.hash.trim().toLowerCase() : "";
  if (typeof n !== "number" || !Number.isSafeInteger(n) || n < 1 || !hashRe.test(hash)) return "invalid";
  return { n, hash };
}
export const EXPECTED_HEAD_FORMAT = "Enter the entry number and the 64-character SHA-256 hash from the export's chain head.";

/** The newest entry against the head the store keeps (the walk over the entries found nothing wrong). */
export function headCheck(last: { n: number; hash: string }, head: { n: number; hash: string } | null): { firstBad: number | null; reason: HeadReason | null } {
  if (!head) return last.n > 0 ? { firstBad: 1, reason: "no-head" } : { firstBad: null, reason: null };
  if (head.n > last.n) return { firstBad: last.n + 1, reason: "head-ahead" };
  if (head.n < last.n) return { firstBad: head.n + 1, reason: "head-behind" };
  if (head.hash !== last.hash) return { firstBad: last.n, reason: "head-hash" };
  return { firstBad: null, reason: null };
}
/** Whether the chain (its entries by number and the current head) still contains an exported head. */
export function anchorCheck(hashOf: (n: number) => string | undefined, headN: number, e: ExpectedHead): AnchorResult {
  const got = hashOf(e.n);
  const reason: AnchorReason = e.n > headN ? "beyond-head" : got === undefined ? "missing" : got !== e.hash ? "hash-differs" : "ok";
  return { n: e.n, hash: e.hash, contained: reason === "ok", reason };
}

/** What a failed check means, for people. */
export function chainText(c: Pick<ChainCheck, "firstBad" | "reason" | "entries">): string {
  if (c.firstBad == null) return `intact, ${c.entries} entries`;
  switch (c.reason) {
    case "head-ahead": return `BROKEN: the newest entries are missing (the chain's head is beyond entry ${c.firstBad - 1})`;
    case "head-hash": return `BROKEN: entry ${c.firstBad} is not the entry the chain's head names`;
    case "head-behind": return `BROKEN: entries from ${c.firstBad} are beyond the chain's head`;
    case "no-head": return "BROKEN: the chain has entries but no head";
    case "gap": return `BROKEN: entry ${c.firstBad} is missing`;
    default: return `BROKEN at entry ${c.firstBad}`;
  }
}
export function anchorText(a: AnchorResult): string {
  const at = `exported head (entry ${a.n}, ${a.hash.slice(0, 12)}…)`;
  switch (a.reason) {
    case "ok": return `${at} still in the chain`;
    case "beyond-head": return `${at} NOT in the chain: it is beyond the current head (entries removed, or not from this log)`;
    case "missing": return `${at} NOT in the chain: there is no entry ${a.n}`;
    default: return `${at} NOT in the chain: entry ${a.n} has a different hash (the chain was rewritten)`;
  }
}
/** One line for a CSV file: the head the file was taken from, after the rows (a comment line, so the table above stays as it was). */
export const headCsvLine = (h: ChainHead) => `# chain head: scope ${h.scope}, entry ${h.n}, hash ${h.hash}, recorded ${h.at}. Keep this file: its head can be checked against the log later (Chain integrity).`;
