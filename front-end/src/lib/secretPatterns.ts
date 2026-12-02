/* The patterns that say a value looks like a secret, in one place. Used by the server's response guard (server/responseGuard.ts: a
   secret-looking value is never sent to a browser), the PII blocker for AI requests (lib/pii.ts) and, phase 3c-1c, the table exports
   (lib/exportFlags.ts: an export holding such a value is refused and flagged for a company admin). Each check reports what kind of secret
   it found, never the value. Pattern detection cannot find every secret (a plain password with nothing around it looks like any word). */

/** The response guard's value checks: a JWT, a private key block, a provider secret key, an otpauth:// URI, a Selvara API key. */
export const SECRET_VALUE_PATTERNS: readonly (readonly [string, RegExp])[] = [
  ["jwt", /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/],
  ["private key", /-----BEGIN [A-Z ]*PRIVATE KEY-----/],
  ["provider secret key", /\b(?:sk|rk)_(?:live|test)_[A-Za-z0-9]{8,}|\bwhsec_[A-Za-z0-9]{8,}|\bsb_secret_[A-Za-z0-9_-]{8,}/],
  ["otpauth uri", /\botpauth:\/\//i],
  ["Selvara API key", /\bsel_[a-z0-9-]+_k\d+_[A-Za-z0-9_-]{30,}/],
];

/** The PII blocker's credential checks (global: it finds and masks every match): a private key block with its body; the access keys and
 *  tokens of common providers (cloud access keys, payment keys, code-host and chat tokens, Selvara keys); and "password: ..." or
 *  "token=..." written into text. */
export const CREDENTIAL_PATTERNS: readonly (readonly [string, RegExp])[] = [
  ["private key", /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z ]*PRIVATE KEY-----|$)/g],
  ["access key or token", /\b(?:sk-[A-Za-z0-9_-]{20,}|sk_(?:live|test)_[A-Za-z0-9]{16,}|AKIA[0-9A-Z]{16}|gh[pousr]_[A-Za-z0-9]{30,}|xox[abprs]-[A-Za-z0-9-]{10,}|AIza[0-9A-Za-z_-]{35}|sel_[a-z0-9-]+_[A-Za-z0-9]+_[A-Za-z0-9_-]{20,})\b/g],
  ["password or key written in text", /\b(?:password|passwd|pwd|secret|api[ _-]?key|token)\s*[:=]\s*\S{4,}/gi],
];

const ONE = [...SECRET_VALUE_PATTERNS, ...CREDENTIAL_PATTERNS].map(([why, re]) => [why, new RegExp(re.source, re.flags.replace("g", ""))] as const);
/** What kind of secret a value looks like (the response guard's checks, then the PII blocker's credential checks), or null. Never the value. */
export function secretKindOf(v: unknown): string | null {
  if (typeof v !== "string" || v.length < 8) return null;
  for (const [why, re] of ONE) if (re.test(v)) return why;
  return null;
}
