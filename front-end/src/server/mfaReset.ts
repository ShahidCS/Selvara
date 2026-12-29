import type { Deps } from "./types";
import { isPrivilegedRole } from "@/lib/rules";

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

/* An authenticator belongs to the account, not to one company, so a reset reaches every company the person belongs to. For a member of more
   than one company it is therefore made only by Selvara platform staff (owner decision; SOD_MATRIX sections 3 and 4): their company's admins
   are refused, when they ask and again when the request is approved, with an answer that says nothing about other companies. A membership
   that can come back counts (directory.ts inSeveralCompanies): the reset would still hold when it does. */
export const SUPPORT_RESETS = "Selvara support resets this person's two-step verification. Contact Selvara support, who check the person's identity first.";
/** Whether only platform staff may reset this person. A directory read: call it before the unit of work. */
export const supportResets = (d: Deps, userId: string): Promise<boolean> => d.dir.inSeveralCompanies(userId);

/** The companies told about a platform reset: the one it was asked for, and every other where the person is an active member with a privileged
 *  role, by id (the order in which their logs are written). `admins`: their active admins, the person excepted. Directory reads: call it
 *  before the unit of work. */
export interface ResetTold { tenantId: string; company: string; admins: string[] }
export async function companiesToldOfReset(d: Deps, userId: string, askedFor: { tenantId: string; company: string }): Promise<ResetTold[]> {
  const others = (await d.dir.companiesOf(userId)).filter((x) => x.company.id !== askedFor.tenantId && isPrivilegedRole(x.role)).map((x) => ({ tenantId: x.company.id, company: x.company.name }));
  const out: ResetTold[] = [];
  for (const x of [askedFor, ...others]) out.push({ ...x, admins: (await d.dir.admins(x.tenantId, "")).filter((id) => id !== userId) });
  return out.sort((a, b) => a.tenantId.localeCompare(b.tenantId));
}
