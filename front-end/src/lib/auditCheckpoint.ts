/* The signed audit checkpoint (CONTROLS LOG-05, migration 0023). Once a day the purge job reads the head of every audit chain (the platform's
   and each company's), signs the list with an Ed25519 key kept only in the hosting environment, and stores the signed document outside the
   database (the private storage bucket and an email). A database owner who rewrites a chain and its head together cannot make an earlier
   checkpoint agree with it: checking the checkpoint later finds every head it names that the chain no longer contains.
   Shared by the server (src/server/checkpoint.ts signs and verifies) and the screens: the document's shape, its canonical serialisation, and
   what a line's result means. No key material here. */

export const CHECKPOINT_KIND = "selvara.audit.checkpoint";
export const CHECKPOINT_VERSION = 1;
/** The most lines a checkpoint may carry (the database function refuses more). */
export const CHECKPOINT_MAX_LINES = 10_000;

/** One chain's head: `scope` is "platform" or the company's id; `companyRef` the company's code, for people ("platform" for the platform). */
export interface CheckpointHead { scope: string; companyRef: string; n: number; hash: string }
/** The signed part. */
export interface CheckpointBody { version: 1; kind: typeof CHECKPOINT_KIND; createdAt: string; environment: string; heads: CheckpointHead[]; kid: string }
/** As stored and emailed: the body and its Ed25519 signature (base64url) over canonicalJson(body). */
export interface SignedCheckpoint extends CheckpointBody { signature: string }

/** Sorted keys, no whitespace (RFC 8785 for the value types a checkpoint holds: strings, safe integers, arrays, objects). */
export function canonicalJson(v: unknown): string {
  if (v === null || typeof v === "boolean" || typeof v === "string") return JSON.stringify(v);
  if (typeof v === "number") { if (!Number.isFinite(v)) throw new Error("canonicalJson: a number must be finite"); return JSON.stringify(v); }
  if (Array.isArray(v)) return `[${v.map(canonicalJson).join(",")}]`;
  if (typeof v === "object") {
    const o = v as Record<string, unknown>;
    return `{${Object.keys(o).filter((k) => o[k] !== undefined).sort().map((k) => `${JSON.stringify(k)}:${canonicalJson(o[k])}`).join(",")}}`;
  }
  throw new Error(`canonicalJson: ${typeof v} cannot be serialised`);
}

/** The demonstration build's honest answer: it has no server and no key, so it does not imitate a checkpoint. */
export const CHECKPOINT_DEMO_NOTE = "Signed checkpoints are made by the production server once a day, with a signing key kept in the hosting environment and never in the database or the browser. The demonstration build has no server and no key, so it does not imitate them: a checkpoint signed here would prove nothing.";

/** Where a checkpoint is stored in the private bucket: a platform-only prefix no company path or signed link reaches (src/server/ws/files.ts). */
export const CHECKPOINT_PREFIX = "platform/audit-checkpoints";
export const checkpointPath = (day: string) => `${CHECKPOINT_PREFIX}/${day}.json`;
export const ISO_DAY = /^\d{4}-\d{2}-\d{2}$/;

/** Why a checkpoint was refused before any chain was checked. */
export type CheckpointRefusal = "malformed" | "not-configured" | "unknown-key" | "bad-signature" | "other-environment";
export const REFUSAL_TEXT: Record<CheckpointRefusal, string> = {
  malformed: "This is not a Selvara audit checkpoint (it must be the JSON file exactly as it was stored or emailed).",
  "not-configured": "Checkpoint verification is not configured on this server (AUDIT_CHECKPOINT_PUBLIC_KEYS is not set).",
  "unknown-key": "Refused: the checkpoint names a signing key this server does not know. It was not signed by this environment's key, or the key's public half was removed from AUDIT_CHECKPOINT_PUBLIC_KEYS.",
  "bad-signature": "Refused: the signature does not match the document. The checkpoint was changed after it was signed, or it is not genuine.",
  "other-environment": "Refused: the checkpoint was made for another environment.",
};

/** A line's result: as 0020's exported-head check, plus broken-before and no-chain (migration 0023). */
export type CheckpointReason = "ok" | "beyond-head" | "missing" | "hash-differs" | "broken-before" | "no-chain";
export interface CheckpointLineResult {
  scope: string; companyRef: string; n: number; hash: string; contained: boolean; reason: CheckpointReason;
  chain?: { firstBad: number | null; reason: string | null }; companyStatus?: string | null;
}
/** One line's result in a word, and what it means. */
export function checkpointLineText(l: Pick<CheckpointLineResult, "n" | "reason" | "companyStatus">): { label: string; text: string } {
  switch (l.reason) {
    case "ok": return { label: "Intact", text: `Entry ${l.n} is still in the chain with the same hash, and the chain verifies up to it.` };
    case "beyond-head": return { label: "Beyond head", text: `Entry ${l.n} is beyond the chain's current head: entries were removed and the head rewound.` };
    case "missing": return { label: "Missing", text: `Entry ${l.n} is no longer in the chain.` };
    case "hash-differs": return { label: "Differs", text: `Entry ${l.n} has a different hash: the chain was rewritten.` };
    case "broken-before": return { label: "Broken", text: `Entry ${l.n} is there, but the chain fails at or before it: an earlier entry was changed or removed.` };
    default: return l.companyStatus === "Closed"
      ? { label: "Deleted", text: "The company was closed and its audit log deleted at the end of its contract (company closure)." }
      : { label: "Missing", text: "This chain does not exist in this database." };
  }
}
/** Decides a company line from company_audit_check's result (anchor and chain), as platform_audit_checkpoint_check does. */
export function lineReason(anchor: { reason: string } | undefined, firstBad: number | null, n: number): CheckpointReason {
  const r = (anchor?.reason ?? "missing") as CheckpointReason;
  return r === "ok" && firstBad !== null && firstBad <= n ? "broken-before" : r;
}
