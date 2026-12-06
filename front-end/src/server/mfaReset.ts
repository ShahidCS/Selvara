import type { Deps } from "./types";

/* Server-only. GAP-076 (owner's decision "Either one", 2026-12-05): a passkey can complete the second step of anyone but a platform super
   admin, so it is one of their second factors. An MFA reset (a company's own, ws/flow.ts; the platform's for a company admin, admin8.ts)
   therefore removes the person's passkeys with their authenticator apps and recovery codes: a passkey on a lost device must not keep working
   after the reset. A platform super admin's passkeys stay: theirs is required, and it is not a company's to remove. (The app never makes
   platform staff a company member, and a person who is platform staff always signs in as staff, core.ts accessAtSignIn; this holds even if an
   operator did.) Whether they stay is a directory read, so it is made before the decision's unit of work (connGuard.ts). */

/** Whether a reset keeps the person's passkeys: only a platform super admin's. A directory read: call it before the unit of work. */
export const resetKeepsPasskeys = async (d: Deps, userId: string): Promise<boolean> => (await d.dir.platformRole(userId)) === "super";

/** Removes the person's passkeys unless `keep` (resetKeepsPasskeys). Returns how many were removed. Safe to repeat. */
export async function removePasskeysOnReset(d: Deps, userId: string, keep: boolean): Promise<number> {
  if (keep) return 0;
  const keys = await d.store.passkeysOf(userId);
  for (const k of keys) await d.store.deletePasskey(k.id);
  return keys.length;
}
