/* Gap G5 (ADR-006 VC-31 and VC-32): what the measured storage of passwords and authenticator secrets says. Supabase Auth stores both; Selvara
   cannot change how, only measure it (migration 0045, platform_credential_storage: counts by shape, never a hash or a secret) and say whether
   the assumption ADR-006 relies on holds. A verdict is a measurement for the security owner, not an approval. */
export interface StorageRow { kind: string; shape: string; n: number }
export type VerdictStatus = "met" | "not-met" | "unknown";
export interface Verdict { id: "VC-31" | "VC-32"; title: string; status: VerdictStatus; text: string }
/** OWASP ASVS 4.0.3 2.4.4: a bcrypt work factor of at least 10. */
export const BCRYPT_MIN_COST = 10;

const sum = (rows: { n: number }[]) => rows.reduce((a, r) => a + r.n, 0);

export function passwordVerdict(all: StorageRow[]): Verdict {
  const rows = all.filter((r) => r.kind === "password"); const base = { id: "VC-31" as const, title: "Password hashing" };
  if (rows.some((r) => r.shape === "unreadable")) return { ...base, status: "unknown", text: "The auth tables could not be read on this project. Ask Supabase support for the algorithm and cost (runbook E5)." };
  const total = sum(rows); if (!total) return { ...base, status: "unknown", text: "No password has been set yet. Check again after the first account." };
  const other = sum(rows.filter((r) => r.shape === "other"));
  const costs = rows.filter((r) => r.shape.startsWith("bcrypt-")).map((r) => ({ cost: Number(r.shape.slice(7)), n: r.n }));
  const argon = sum(rows.filter((r) => r.shape === "argon2id"));
  const low = costs.filter((c) => !(c.cost >= BCRYPT_MIN_COST));
  const parts = [...costs.sort((a, b) => a.cost - b.cost).map((c) => `bcrypt cost ${c.cost}: ${c.n}`), ...(argon ? [`Argon2id: ${argon}`] : []), ...(other ? [`unrecognised: ${other}`] : [])].join("; ");
  if (low.length) return { ...base, status: "not-met", text: `${parts}. ${sum(low)} hash(es) below cost ${BCRYPT_MIN_COST}, the ASVS 2.4.4 minimum.` };
  if (other) return { ...base, status: "unknown", text: `${parts}. Some hashes are in a form this check does not recognise; ask Supabase support.` };
  return { ...base, status: "met", text: `${parts}. At or above the ASVS 2.4.4 minimum (bcrypt cost ${BCRYPT_MIN_COST}). Supabase sets the cost; Selvara cannot raise it.` };
}

export function totpVerdict(all: StorageRow[]): Verdict {
  const rows = all.filter((r) => r.kind === "totp"); const base = { id: "VC-32" as const, title: "Authenticator app secrets at rest" };
  if (rows.some((r) => r.shape === "unreadable")) return { ...base, status: "unknown", text: "The auth tables could not be read on this project. Ask Supabase support (runbook C5, E5)." };
  const total = sum(rows); if (!total) return { ...base, status: "unknown", text: "No authenticator app is enrolled yet. Check again after the first one." };
  const n = (shape: string) => sum(rows.filter((r) => r.shape === shape));
  if (n("plain") || n("none")) return { ...base, status: "not-met", text: `${n("plain") + n("none")} of ${total} secret(s) are stored unencrypted. ADR-006's fallback (AG-14: Selvara-side TOTP with encrypted seeds) applies: an owner decision, as every person re-enrols.` };
  if (n("unrecognised")) return { ...base, status: "unknown", text: `${n("unrecognised")} of ${total} secret(s) are in a form this check does not recognise; ask Supabase support.` };
  return { ...base, status: "met", text: `All ${total} secret(s) are stored encrypted by Supabase Auth.` };
}

export const credentialVerdicts = (rows: StorageRow[]): Verdict[] => [passwordVerdict(rows), totpVerdict(rows)];
