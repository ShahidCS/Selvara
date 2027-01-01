/* Integrations API stubs. Mock mode performs the prototype's in-memory mutation; the caller then does wsLog / toast / bumpData.
 * CONTRACT (docs/security/SOD_MATRIX.md): connecting, disconnecting and syncing a connector need the admin role (assertRole -> SodError); disconnecting is audited in the
 * workspace log and the admin log by the caller. The real API MUST enforce authorization, hold connector credentials/OAuth tokens server-side only, and request
 * least-privilege (read-only) scopes. */
import { assertRole, hasRole } from "@/lib/sod";
import seed from "@/features/integrations/data/integrationsSeed.json";
import { apiFetch, viaApi } from "@/services/http";
import { readAgain } from "@/services/readAgain";
import { wsPost } from "@/services/ws";

export interface Integration { name: string; type: string; cat: string; status: string; order: number; scope: string; lastSync: string; records: string; health: string }
const clone = <T,>(x: T): T => JSON.parse(JSON.stringify(x));
export const INTEGRATIONS: Integration[] = clone(seed.INTEGRATIONS) as Integration[];
const post = <T,>(path: string, body: unknown) => apiFetch<T>(path, { method: "POST", body: JSON.stringify(body) });
const enc = encodeURIComponent;

/** Admin only (base role). The prototype also listed super/owner/analyst, none of whom can open the Integrations module per ROLE_MODS. UI gate only: services call assertRole too. */
export const intCanManage = (roleId: string) => hasRole(roleId, "admin");
const gate = (what: string) => assertRole(what, "admin");
export const intFind = (name: string) => INTEGRATIONS.find((x) => x.name === name);

/** Prototype: intToggle. Returns the new status, or null when unknown. */
export function toggleIntegration(name: string) {
  return viaApi<{ name: string; connected: boolean } | null>(() => {
    gate("connecting or disconnecting an integration");
    const r = intFind(name); if (!r) return null;
    r.status = r.status === "Connected" ? "Not connected" : "Connected";
    if (r.status === "Connected") { r.lastSync = "just now"; r.health = "Healthy"; if (r.records === "—") r.records = "syncing…"; }
    else { r.lastSync = "—"; r.records = "—"; r.health = "—"; }
    return { name, connected: r.status === "Connected" };
  }, () => post(`/integrations/${enc(name)}/toggle`, {}));
}
/** Prototype: intSync (no status check in the source: syncing a disconnected connector marks it Healthy). */
export function syncIntegration(name: string) {
  return viaApi<boolean>(() => {
    gate("syncing an integration");
    const r = intFind(name); if (!r) return false;
    r.lastSync = "just now"; r.health = "Healthy"; return true;
  }, () => post<boolean>(`/integrations/${enc(name)}/sync`, {}));
}
/** Prototype: intSyncAll (connected connectors only). */
export function syncAllIntegrations() {
  return viaApi<number>(() => {
    gate("syncing integrations");
    const c = INTEGRATIONS.filter((x) => x.status === "Connected");
    c.forEach((r) => { r.lastSync = "just now"; r.health = "Healthy"; });
    return c.length;
  }, () => post<number>("/integrations/sync-all", {}));
}

/* ---- production only (server/ws/integrations.ts): the server re-checks every rule and writes the audit entries ---- */
const ws = <T,>(path: string, body: unknown = {}) => wsPost<T>(`/ws/integrations${path}`, body);
export const startConnection = (provider: string) => ws<{ id: string }>(`/${enc(provider)}/start`);
export const connectConnection = (id: string, fields: Record<string, string>) => ws<{ id: string; label: string; pending: boolean }>(`/${enc(id)}/connect`, { fields }).catch(readAgain);
export const syncConnection = (id: string) => ws<{ ok: boolean; error?: string; health: string }>(`/${enc(id)}/sync`);
export const syncAllConnections = () => ws<{ synced: number; of: number }>("/sync-all");
export const syncDueConnections = () => ws<{ synced: number }>("/sync-due");
export const disconnectConnection = (id: string, reason: string) => ws<{ id: string }>(`/${enc(id)}/disconnect`, { reason });
/** Links a check to a control, or (BP-005) unlinks it with a reason of at least 10 characters. */
export const linkCheck = (testId: string, controlId: string, on: boolean, reason = "") => ws<{ ok: true }>(`/checks/${enc(testId)}/link`, { controlId, on, reason });
/** After the provider's sign-in: the server exchanges the code and binds the tenant it proves. */
export const verifyCallback = (b: { code: string; state: string; installationId?: string }) => ws<{ id: string; choices: { id: string; label: string }[] | null; preselect: string | null }>("/callback", b);
