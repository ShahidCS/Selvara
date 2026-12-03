/* My Work (Policies tab) API stubs. Mock mode mutates in-memory demo state; the caller does the toast and bumpData.
 * The server binds an acknowledgement to the authenticated user, the policy id, the exact version and its content hash (WS6: only a version it
 * served to that person) and a server timestamp (non-repudiation); it generates and hashes recovery codes and returns the plaintext once; it
 * revokes sessions (refresh/session tokens). */
import { modAllowed } from "@/lib/rbac";
import { appStore } from "@/lib/store";
import { DATA } from "@/lib/data";
import { wsLog } from "@/lib/audit";
import { ackOf, recordAck, generateRecoveryCodes, type Ack } from "@/lib/me";
import { STALE_READ, type PolicyReading } from "@/lib/policyReading";
import { apiFetch, apiLive, viaApi } from "./http";
import { wsPost } from "./ws";
import { assertReadDemo, contentHashOf, liveText } from "./policyReading";
import { hasRecentAuth } from "@/lib/accountSecurity";
import { signOutOtherSessions } from "@/lib/session";
import { baseRole, SodError } from "@/lib/sod";

const send = <T,>(method: string, path: string, body?: unknown) => apiFetch<T>(path, { method, body: body === undefined ? undefined : JSON.stringify(body) });

/** WS6: acknowledges the version the person read (its label and content hash, as served by services/policyReading.ts readPolicy). The server
 *  refuses it unless it served that exact version to the person; the demonstration checks the same (deny by default) and writes the entry. */
export async function acknowledge(user: string, r: Pick<PolicyReading, "id" | "ver" | "hash">): Promise<Ack | null> {
  if (baseRole(appStore.get().role) === "auditor") throw new SodError("Auditors do not acknowledge policies: acknowledgement is for the company's own members."); // the server refuses it too
  const body = { ver: r.ver, hash: r.hash };
  if (apiLive()) return modAllowed(appStore.get().role, "ws", "policies") ? wsPost<Ack>(`/ws/policies/${encodeURIComponent(r.id)}/acknowledge`, body) : wsPost<Ack>("/ws/me/acknowledgements", { policyId: r.id, ...body });
  const p = DATA.policies.find((x: { id: string }) => x.id === r.id); const l = liveText(p); if (!l) return null;
  if (r.ver !== l.ver) throw new SodError(STALE_READ);
  const hash = assertReadDemo(r.id, l.ver, await contentHashOf(l), r.hash);
  const fresh = !ackOf(user, r.id); const a = recordAck(user, r.id, hash);
  if (a && fresh) wsLog("policy.acknowledged", `${r.id} v${a.ver} by ${user}`, "Policy");
  return a;
}
/** Ends every other session of the signed-in person (safe direction, no re-authentication). Returns how many ended. */
export function signOutOthers(): Promise<number> {
  return viaApi(() => signOutOtherSessions(), () => send<number>("POST", "/me/sessions/revoke-others"));
}
/** Returns the new plaintext codes ONCE. Callers must not store, log or persist them. */
export function regenerateCodes(): Promise<string[]> {
  return viaApi(() => { if (!hasRecentAuth()) throw new SodError("Confirm your password first."); return generateRecoveryCodes(10); }, () => send<{ codes: string[] }>("POST", "/me/recovery-codes").then((r) => r.codes));
}
