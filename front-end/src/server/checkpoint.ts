/* Server-only. The signed audit checkpoint (CONTROLS LOG-05; owner-approved; migration 0023; src/lib/auditCheckpoint.ts for the document).
   - Keys outside the database: an Ed25519 key pair. AUDIT_CHECKPOINT_SIGNING_KEY (PKCS#8 PEM, secret) is set in the hosting environment
     only; AUDIT_CHECKPOINT_PUBLIC_KEYS holds one or more public keys (SPKI PEM), so checkpoints signed before a rotation still verify. A
     key's id (kid) is the first 16 hex characters of the SHA-256 of its SPKI DER. node:crypto only.
   - Once a day, inside the purge job (cron/purge, purge.ts): the heads of every chain (audit_checkpoint_heads, the job only), signed over
     their canonical JSON, stored in the private bucket at platform/audit-checkpoints/<UTC day>.json (never overwritten: one a day) and
     emailed to AUDIT_CHECKPOINT_EMAIL when set. The platform log records platform.audit.checkpoint (day, scopes, kid); that entry is itself
     covered by the next day's checkpoint. Without the signing key (or the bucket) the job skips the checkpoint and logs one structured
     warning; the purge itself and readiness are unaffected.
   - Verification (Admin Console, Audit Logs; a company's admins, Chain integrity): the signature is checked against the public keys first;
     an unknown key, a bad signature, another environment or a malformed file is refused before any chain is read. Then each head is checked
     in the database. A company checks only its own line and never sees the others. */
import { createHash, createPrivateKey, createPublicKey, sign, verify, type KeyObject } from "node:crypto";
import {
  CHECKPOINT_KIND, CHECKPOINT_MAX_LINES, CHECKPOINT_PREFIX, CHECKPOINT_VERSION, ISO_DAY, canonicalJson, checkpointPath,
  type CheckpointBody, type CheckpointHead, type CheckpointRefusal, type SignedCheckpoint,
} from "@/lib/auditCheckpoint";
import { logFailure } from "./errors";
import { maskEmail, sendMail } from "./mail";
import type { Deps } from "./types";

export interface CheckpointEnv { signingKey: string; publicKeys: string; email: string }
/** The checkpoint's configuration: the tests' (Deps.checkpoint), else the environment. Values are never logged. */
export function checkpointEnvOf(d: Deps): CheckpointEnv {
  const e = process.env; const o = d.checkpoint ?? {};
  const pick = (v: string | null | undefined, env: string | undefined) => String((v === undefined ? env : v) ?? "");
  return { signingKey: pick(o.signingKey, e.AUDIT_CHECKPOINT_SIGNING_KEY), publicKeys: pick(o.publicKeys, e.AUDIT_CHECKPOINT_PUBLIC_KEYS), email: pick(o.email, e.AUDIT_CHECKPOINT_EMAIL).trim() };
}
/** Hosting settings sometimes keep a PEM on one line with literal \n. */
const pem = (v: string) => v.replace(/\\n/g, "\n").trim();
export const kidOf = (pub: KeyObject) => createHash("sha256").update(pub.export({ type: "spki", format: "der" })).digest("hex").slice(0, 16);
/** The signing key and its kid, or null when it is not an Ed25519 private key. */
export function signerOf(text: string): { key: KeyObject; kid: string } | null {
  if (!text.trim()) return null;
  try { const key = createPrivateKey(pem(text)); if (key.asymmetricKeyType !== "ed25519") return null; return { key, kid: kidOf(createPublicKey(key)) }; }
  catch { return null; }
}
/** The verification keys by kid. A block that is not an Ed25519 public key is left out (and reported once in the log). */
export function publicKeysOf(text: string): Map<string, KeyObject> {
  const out = new Map<string, KeyObject>(); let bad = 0;
  for (const block of pem(text).match(/-----BEGIN PUBLIC KEY-----[\s\S]+?-----END PUBLIC KEY-----/g) ?? []) {
    try { const k = createPublicKey(block); if (k.asymmetricKeyType === "ed25519") out.set(kidOf(k), k); else bad++; } catch { bad++; }
  }
  if (bad) console.warn(JSON.stringify({ level: "warn", event: "audit.checkpoint.public_key_ignored", count: bad, reason: "not an Ed25519 public key (SPKI PEM)" }));
  return out;
}
/** This deployment's environment, as a checkpoint names it: the host of SITE_URL. */
export const environmentOf = (d: Deps) => new URL(d.site.origin).host;
export const isoDay = (ms: number) => new Date(ms).toISOString().slice(0, 10);

/** Signs a checkpoint's body: Ed25519 over its canonical JSON (UTF-8), base64url. */
export function signCheckpoint(body: CheckpointBody, key: KeyObject): SignedCheckpoint {
  return { ...body, signature: sign(null, Buffer.from(canonicalJson(body), "utf8"), key).toString("base64url") };
}

const SIG = /^[A-Za-z0-9_-]{86}$/; const HASH = /^[0-9a-f]{64}$/; const KID = /^[0-9a-f]{16}$/;
const BODY_KEYS = ["createdAt", "environment", "heads", "kid", "kind", "signature", "version"];
const HEAD_KEYS = ["companyRef", "hash", "n", "scope"];
const sameKeys = (o: object, keys: string[]) => { const k = Object.keys(o).sort(); return k.length === keys.length && k.every((x, i) => x === keys[i]); };
/** The document's shape (nothing more, nothing less), before its signature is checked. */
function shapeOf(v: unknown): SignedCheckpoint | null {
  if (!v || typeof v !== "object" || Array.isArray(v) || !sameKeys(v, BODY_KEYS)) return null;
  const o = v as Record<string, unknown>;
  if (o.version !== CHECKPOINT_VERSION || o.kind !== CHECKPOINT_KIND || typeof o.kid !== "string" || !KID.test(o.kid) || typeof o.signature !== "string" || !SIG.test(o.signature)) return null;
  if (Buffer.from(o.signature, "base64url").toString("base64url") !== o.signature) return null; // one spelling of the signature only
  if (typeof o.createdAt !== "string" || Number.isNaN(Date.parse(o.createdAt)) || typeof o.environment !== "string" || o.environment.length > 253) return null;
  if (!Array.isArray(o.heads) || o.heads.length > CHECKPOINT_MAX_LINES) return null;
  for (const h of o.heads as unknown[]) {
    if (!h || typeof h !== "object" || Array.isArray(h) || !sameKeys(h, HEAD_KEYS)) return null;
    const x = h as Record<string, unknown>;
    if (typeof x.scope !== "string" || !x.scope || x.scope.length > 64 || typeof x.companyRef !== "string" || x.companyRef.length > 120) return null;
    if (typeof x.n !== "number" || !Number.isSafeInteger(x.n) || x.n < 1 || typeof x.hash !== "string" || !HASH.test(x.hash)) return null;
  }
  return o as unknown as SignedCheckpoint;
}

export type CheckpointVerdict = { ok: true; doc: SignedCheckpoint } | { ok: false; reason: CheckpointRefusal; kid?: string };
/** Checks a checkpoint (the stored JSON text, or the parsed object) against the public keys: the key, the signature, then the environment. */
export function verifyCheckpoint(input: unknown, keys: Map<string, KeyObject>, environment: string): CheckpointVerdict {
  let v = input;
  if (typeof v === "string") { if (v.length > 2_000_000) return { ok: false, reason: "malformed" }; try { v = JSON.parse(v); } catch { return { ok: false, reason: "malformed" }; } }
  const doc = shapeOf(v); if (!doc) return { ok: false, reason: "malformed" };
  if (!keys.size) return { ok: false, reason: "not-configured", kid: doc.kid };
  const key = keys.get(doc.kid); if (!key) return { ok: false, reason: "unknown-key", kid: doc.kid };
  const { signature, ...body } = doc;
  let good = false;
  try { good = verify(null, Buffer.from(canonicalJson(body), "utf8"), key, Buffer.from(signature, "base64url")); } catch { good = false; }
  if (!good) return { ok: false, reason: "bad-signature", kid: doc.kid };
  if (doc.environment !== environment) return { ok: false, reason: "other-environment", kid: doc.kid };
  return { ok: true, doc };
}
/** The verification for a route: this deployment's keys and environment. */
export const verifyHere = (d: Deps, input: unknown) => verifyCheckpoint(input, publicKeysOf(checkpointEnvOf(d).publicKeys), environmentOf(d));

/** What the Admin Console shows about the set-up (never a key or an address in full). */
export function checkpointSetup(d: Deps) {
  const env = checkpointEnvOf(d); const signer = signerOf(env.signingKey); const keys = publicKeysOf(env.publicKeys);
  return { signing: !!signer, kid: signer?.kid ?? null, publicKeys: [...keys.keys()], signingKeyListed: !!signer && keys.has(signer.kid), email: env.email ? maskEmail(env.email.toLowerCase()) : null, storage: d.files.configured };
}

export interface CheckpointRun {
  status: "made" | "exists" | "skipped" | "failed"; date: string; scopes?: number; kid?: string; path?: string; email?: string; reason?: string; warning?: string;
}
const skipped = (date: string, reason: string, at: number): CheckpointRun => {
  console.warn(JSON.stringify({ level: "warn", event: "audit.checkpoint.skipped", at: new Date(at).toISOString(), date, reason }));
  return { status: "skipped", date, reason };
};
/** The daily checkpoint (called by the purge job). Never throws: a failure is logged and reported in the job's answer. */
export async function runCheckpoint(d: Deps): Promise<CheckpointRun> {
  const now = d.now(); const date = isoDay(now); const env = checkpointEnvOf(d);
  if (!env.signingKey.trim()) return skipped(date, "AUDIT_CHECKPOINT_SIGNING_KEY is not set: no checkpoint is made", now);
  const signer = signerOf(env.signingKey);
  if (!signer) return skipped(date, "AUDIT_CHECKPOINT_SIGNING_KEY is not an Ed25519 private key (PKCS#8 PEM): no checkpoint is made", now);
  if (!d.files.configured) return skipped(date, "the storage bucket is not configured (EVIDENCE_BUCKET): no checkpoint is made", now);
  const path = checkpointPath(date);
  try {
    const heads: CheckpointHead[] = await d.plat.checkpointHeads(now);
    const doc = signCheckpoint({ version: CHECKPOINT_VERSION, kind: CHECKPOINT_KIND, createdAt: new Date(now).toISOString(), environment: environmentOf(d), heads, kid: signer.kid }, signer.key);
    const text = `${JSON.stringify(doc, null, 2)}\n`;
    if (!(await d.files.create(path, new TextEncoder().encode(text), "application/json"))) return { status: "exists", date, path }; // one a day, never overwritten
    const listed = publicKeysOf(env.publicKeys).has(signer.kid);
    if (!listed) console.warn(JSON.stringify({ level: "warn", event: "audit.checkpoint.key_not_listed", date, kid: signer.kid, reason: "the signing key's public key is not in AUDIT_CHECKPOINT_PUBLIC_KEYS: this checkpoint cannot be verified until it is added" }));
    let email = "not configured";
    if (env.email) {
      const m = await sendMail(d, env.email, { t: "audit-checkpoint", date, scopes: heads.length, kid: signer.kid, json: text }, { tenantId: null, actor: "System", ip: "system" });
      email = m.sent ? `sent to ${maskEmail(env.email.toLowerCase())}` : `not sent (${m.reason})`;
    }
    await d.store.audit({ at: now, actor: "System", actorId: null, tenantId: null, action: "platform.audit.checkpoint", cat: "System", space: "admin", ip: "system",
      target: `${date}: ${heads.length} scope(s) signed with key ${signer.kid}; stored at ${path}; email ${email}` });
    return { status: "made", date, scopes: heads.length, kid: signer.kid, path, email, ...(listed ? {} : { warning: "The signing key's public key is not in AUDIT_CHECKPOINT_PUBLIC_KEYS." }) };
  } catch (e) {
    logFailure("cron/purge (audit checkpoint)", e);
    return { status: "failed", date, reason: "the checkpoint could not be made; see the function log" };
  }
}

/** The stored checkpoints, newest first (the platform-only prefix). */
export async function listCheckpoints(d: Deps): Promise<{ date: string; bytes: number }[]> {
  if (!d.files.configured) return [];
  return (await d.files.list(CHECKPOINT_PREFIX)).map((f) => ({ date: f.name.replace(/\.json$/, ""), bytes: f.bytes }))
    .filter((f) => ISO_DAY.test(f.date)).sort((a, b) => b.date.localeCompare(a.date));
}
export async function readCheckpoint(d: Deps, day: string): Promise<string | null> {
  if (!ISO_DAY.test(day) || !d.files.configured) return null;
  const b = await d.files.read(checkpointPath(day)); return b ? new TextDecoder().decode(b) : null;
}
