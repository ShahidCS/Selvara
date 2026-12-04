/* Auth service (credential checks). Contract: docs/security/SOD_MATRIX.md section 6.
 * checkBreached: mock mode = local common/breached blocklist. Real mode (GAP-075): no lookup from the browser. The breached-password check is
 * Supabase Auth's leaked-password protection, run by Supabase when the server sets the password (join, invitation, reset, change); the server
 * turns its refusal into a message. Until the operator switches it on (docs/guides/SUPABASE.md section 6) breached passwords are not refused.
 * The browser never sends the password or any part of its hash anywhere for this check. Nothing here stores or logs the password. */
import { isCommon, POLICY } from "@/lib/credentials";
import { apiFetch, viaApi } from "./http";

export interface BreachResult { breached: boolean; checked: boolean }

/** Returns { breached, checked }. `checked: false` means nothing was checked here: the UI must not block on it (the server decides). */
export function checkBreached(password: string): Promise<BreachResult> {
  return viaApi<BreachResult>(
    () => ({ breached: isCommon(password), checked: true }),
    async () => ({ breached: false, checked: false }));
}

/* Tenant credential settings: only the minimum length is adjustable (12 to POLICY.maxLength). Breach check and MFA are locked on. In-memory in mock mode. */
export interface CredentialSettings { minLength: number; breachCheck: true; mfaRequired: true }
const state: CredentialSettings = { minLength: POLICY.minLength, breachCheck: true, mfaRequired: true };
export const getCredentialSettings = (): CredentialSettings => ({ ...state });
export function setMinLength(n: number): Promise<CredentialSettings> {
  return viaApi<CredentialSettings>(() => {
    if (!Number.isInteger(n) || n < POLICY.minLength || n > POLICY.maxLength) throw new Error(`Minimum length must be between ${POLICY.minLength} and ${POLICY.maxLength}`);
    state.minLength = n; return { ...state };
  }, () => apiFetch<CredentialSettings>("/settings/credential-policy", { method: "PUT", body: JSON.stringify({ minLength: n }) }));
}
