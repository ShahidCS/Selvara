/* API / Webhooks / Custom tests stubs. Mock mode performs the in-memory mutations; the caller then does wsLog / toast / bumpData.
 * CONTRACT (docs/security/SOD_MATRIX.md section 3, API): everything here is admin-only (assertRole, deny by default). A key with the WRITE scope and every webhook need approval
 * from a SECOND admin (approvals engine): until then the key has no secret and no prefix, the webhook never delivers. After approval the key is generated and shown ONCE,
 * only to the requester (never to the approver). Read-only keys are issued by a single admin. Webhook URLs stay https on port 443 only (lib/webhookUrl.ts). Violations throw SodError.
 * The real API MUST generate and hash keys server-side (plaintext once, store only a hash + prefix), keep webhook signing secrets server-side, enforce RBAC and the
 * second-admin rule on every call, and defend webhook delivery against SSRF (resolve + pin the IP, block private ranges, no redirects). */
import seed from "@/features/api/data/apiSeed.json";
import { ON_PUSH, SCHEDULE_REFUSED, TEST_SCHEDULES } from "@/lib/customTests";
import { nowStamp } from "@/lib/format";
import { randInt, secureHex } from "@/lib/security";
import { webhookUrlBlock } from "@/lib/webhookUrl";
import { approvals, requestApproval } from "@/lib/approvals";
import { CREATOR_LEFT } from "@/lib/apiKeys";
import { DATA } from "@/lib/data";
import { notifyDemo } from "@/lib/demoNotices";
import { ADMIN_ROLE, memberRole } from "@/lib/teamRoles";
import { payloadStr, registerApprovalHandler } from "@/lib/approvalKit";
import { assertRole, getActor, hasRole, isSamePerson, SodError } from "@/lib/sod";
import { wsLog } from "@/lib/audit";
import { viaApi } from "@/services/http";
import { wsDelete, wsPost } from "@/services/ws";
import { API_ON } from "@/lib/rbac";
import { G6 } from "@/lib/g6";
import { NO_OTHER_ADMIN } from "@/lib/requestPath";
import { assertDeciders } from "@/services/deciders";

const clone = <T,>(x: T): T => JSON.parse(JSON.stringify(x));
/** status: Active | Revoked | "Pending approval" (write scope, no secret yet) | "Not approved" (rejected, withdrawn or expired). */
/** Production adds: expires, uses, revealable (the signed-in requester may open it now). */
export interface ApiKey { id: string; label: string; prefix: string; created: string; lastUsed: string; scope: string; status: string; approvalId?: string; requestedBy?: string; /** Why it was revoked, when nobody pressed Revoke. */ endedWhy?: string | null; expires?: string; uses?: number; revealable?: boolean }
/** status: Active | Paused | "Pending approval" | "Not approved". */
export interface Webhook { id: string; url: string; events: string[]; status: string; lastDelivery: string; approvalId?: string; failures?: number; secretRevealable?: boolean }
export interface CustomTest { id: string; name: string; target: string; schedule: string; last: string; result: string }
export interface ApiEvent { id?: string; ev: string; res: string; http: string; lat: string; when: string; dir?: "In" | "Out"; detail?: string }
/** Production: the events the server raises (lib/g6.ts). */
export const WH_EVENTS: string[] = API_ON ? G6.webhookEvents : seed.WH_EVENTS;
export const KEY_SCOPES = ["Read", "Read/Write"];
const EVENT_CAP = 200;
/** Mutable demo collections (prototype globals API_KEYS / WEBHOOKS / CUSTOM_TESTS / API_EVENTS). */
export const API = {
  // production: the server's records (lib/g6.ts, filled by services/ws.ts); the demonstration: its seed
  keys: API_ON ? (G6.keys as ApiKey[]) : clone(seed.API_KEYS) as ApiKey[], hooks: API_ON ? (G6.hooks as Webhook[]) : clone(seed.WEBHOOKS) as Webhook[],
  tests: API_ON ? (G6.tests as CustomTest[]) : clone(seed.CUSTOM_TESTS) as CustomTest[], events: API_ON ? (G6.events as ApiEvent[]) : clone(seed.API_EVENTS) as ApiEvent[],
};
/** Production: server/ws/apikeys.ts, which re-checks every rule and writes the audit entries. */
const post = <T,>(path: string, body: unknown) => wsPost<T>(`/ws${path}`, body);
const enc = encodeURIComponent;
/** Demo id in the source's style ("K"+Date.now()), bumped if it would collide. Not a security token. */
function uid(prefix: string, list: { id: string }[]) { let n = Date.now(); while (list.some((x) => x.id === prefix + n)) n++; return prefix + n; }
const pushEvent = (e: ApiEvent) => { API.events.unshift(e); if (API.events.length > EVENT_CAP) API.events.length = EVENT_CAP; };

/** Admin only (base role). The prototype also listed super/owner, who cannot open the API module per ROLE_MODS. UI gate only: services call assertRole too. */
export const apiCanManage = (roleId: string) => hasRole(roleId, "admin");
const gate = (what: string) => assertRole(what, "admin");
const APPROVERS = ["admin"];
export const KEY_REVEAL_MIN = 60;
/** The one-time secrets of approved write keys, held only until the requester reveals them (mock stand-in for the server's issue-once flow). */
const VAULT = new Map<string, { full: string; by: string; until: number }>();
const issue = (): { full: string; prefix: string } => { const full = "ak_demo_" + secureHex(16); return { full, prefix: "ak_demo_" + full.slice(8, 12) + "…" }; };

registerApprovalHandler("api.key", {
  apply: (ap) => {
    const k = API.keys.find((x) => x.id === payloadStr(ap, "id")); if (!k) throw new SodError("Key request not found.");
    const { full, prefix } = issue(); k.prefix = prefix; k.status = "Active";
    VAULT.set(k.id, { full, by: ap.requestedBy, until: Date.now() + KEY_REVEAL_MIN * 60_000 });
    wsLog("api.key.approved", `${k.label} (${k.scope}; approved by ${ap.approvals.map((x) => x.by).join(", ")}; requested by ${ap.requestedBy})`, "System"); // never the key
  },
  closed: (ap) => { const k = API.keys.find((x) => x.id === payloadStr(ap, "id")); if (k && k.status === "Pending approval") k.status = "Not approved"; },
});
registerApprovalHandler("api.webhook", {
  apply: (ap) => {
    const w = API.hooks.find((x) => x.id === payloadStr(ap, "id")); if (!w) throw new SodError("Webhook request not found.");
    w.status = "Active";
    wsLog("webhook.approved", `${logSafe(w.url)} (approved by ${ap.approvals.map((x) => x.by).join(", ")}; requested by ${ap.requestedBy})`, "System");
  },
  closed: (ap) => { const w = API.hooks.find((x) => x.id === payloadStr(ap, "id")); if (w && w.status === "Pending approval") w.status = "Not approved"; },
});
const logSafe = (u: string) => { try { const x = new URL(u); return x.origin + x.pathname; } catch { return "(invalid url)"; } };

/** A key ends for good when the admin who created it stops being one (server/ws/apikeys.ts revokeKeysOf, adminsLeft.ts); the module calls it
 *  when the people change. The other admins are told which keys. */
export function endFormerAdminKeys(): number {
  if (API_ON) return 0;
  const isAdmin = (p: any) => memberRole(p) === ADMIN_ROLE && !p.suspended; // eslint-disable-line @typescript-eslint/no-explicit-any
  const gone = API.keys.filter((k) => k.requestedBy && ["Active", "Pending approval"].includes(k.status) && DATA.people.some((p) => isSamePerson(p.name, k.requestedBy!)) && !DATA.people.some((p) => isSamePerson(p.name, k.requestedBy!) && isAdmin(p)));
  for (const k of gone) {
    if (k.status === "Pending approval") approvals.set((s) => ({ list: s.list.map((x) => (x.id === k.approvalId && x.status === "Pending" ? { ...x, status: "Withdrawn" as const } : x)) }));
    k.status = "Revoked"; k.endedWhy = CREATOR_LEFT; VAULT.delete(k.id); wsLog("api.key.revoked", `${k.label}: ${k.requestedBy}, who created it, is no longer an active Company Admin`, "System", "System");
    for (const p of DATA.people.filter(isAdmin)) notifyDemo(p.name, `An API key was revoked for good because ${k.requestedBy}, who created it, is no longer a Company Admin: "${k.label}". An integration that uses it needs a new key.`, "/ws/api");
  }
  return gone.length;
}
/** Prototype: apiDoNewKey. Read-only: issued at once (shown once). Read/Write: a pending request; the secret exists only after a second admin approves. */
export function createKey(input: { label: string; scope: string; days?: number }) {
  return viaApi<{ id: string; full?: string; pending: boolean }>(() => {
    gate("creating an API key");
    const scope = KEY_SCOPES.includes(input.scope) ? input.scope : "Read";
    const id = uid("K", API.keys); const me = getActor().name;
    if (scope === "Read") {
      const { full, prefix } = issue();
      API.keys.unshift({ id, label: input.label, prefix, created: nowStamp().slice(0, 10), lastUsed: "never", scope, status: "Active", requestedBy: me });
      return { id, full, pending: false };
    }
    assertDeciders(APPROVERS, [], NO_OTHER_ADMIN);
    const ap = requestApproval({ kind: "api.key", title: `Create write-scope API key "${input.label.slice(0, 60)}"`, subject: id, payload: { id }, needs: 1, approverRoles: APPROVERS });
    API.keys.unshift({ id, label: input.label, prefix: "—", created: nowStamp().slice(0, 10), lastUsed: "never", scope, status: "Pending approval", approvalId: ap.id, requestedBy: me });
    return { id, pending: true };
  }, () => post<{ id: string; full?: string; pending: boolean }>("/api-keys", input));
}
/** Can the signed-in person reveal this key now? (approved write key, they requested it, secret not yet shown, not expired) */
export function keyRevealable(id: string): boolean {
  if (API_ON) return !!API.keys.find((k) => k.id === id)?.revealable;
  const v = VAULT.get(id); return !!v && v.until > Date.now() && isSamePerson(v.by, getActor().name);
}
/** Shows the secret of an approved key ONCE to its requester, then forgets it. */
export function revealKey(id: string) {
  return viaApi<{ full: string; label: string; scope: string; expired?: boolean; message?: string }>(() => {
    gate("revealing an API key");
    const k = API.keys.find((x) => x.id === id); const v = VAULT.get(id); if (!k || !v) throw new SodError("This key was already shown or is not available. Create a new key if it was lost.");
    if (!isSamePerson(v.by, getActor().name)) throw new SodError("Only the admin who requested this key can see it.");
    VAULT.delete(id);
    if (v.until <= Date.now()) { k.status = "Revoked"; wsLog("api.key.expired_unrevealed", k.label, "System", "System"); throw new SodError("The reveal window has expired and the key was revoked. Create a new key."); }
    wsLog("api.key.revealed", `${k.label} (shown once to ${v.by})`, "System");
    return { full: v.full, label: k.label, scope: k.scope };
  }, () => post<{ full: string; label: string; scope: string; expired?: boolean; message?: string }>(`/api-keys/${enc(id)}/reveal`, {}));
}
/** Whether a key can be revoked from the list: one in use, and one approved that nobody opened yet (a waiting request is withdrawn instead). */
export const keyRevocable = (k: { status: string }): boolean => k.status === "Active" || k.status === "Approved, not yet issued";
export function revokeKey(id: string) {
  return viaApi<ApiKey | null>(() => { gate("revoking an API key"); const k = API.keys.find((x) => x.id === id); if (!k) return null; k.status = "Revoked"; VAULT.delete(id); return k; }, () => post<ApiKey | null>(`/api-keys/${enc(id)}/revoke`, {}));
}
/** Prototype: whAdd. A webhook is created "Pending approval" (it never delivers) and a second admin must approve it. The https-only URL rule is re-checked here. */
export function addWebhook(input: { url: string; events: string[] }) {
  return viaApi<Webhook>(() => {
    gate("adding a webhook");
    const bad = webhookUrlBlock(input.url); if (bad) throw new SodError(bad);
    const events = input.events.filter((e) => WH_EVENTS.includes(e));
    const id = uid("W", API.hooks);
    assertDeciders(APPROVERS, [], NO_OTHER_ADMIN);
    const ap = requestApproval({ kind: "api.webhook", title: `Add webhook ${logSafe(input.url).slice(0, 120)}`, subject: id, payload: { id }, needs: 1, approverRoles: APPROVERS });
    const w: Webhook = { id, url: input.url, events: events.length ? events : ["control.failed"], status: "Pending approval", lastDelivery: "—", approvalId: ap.id };
    API.hooks.unshift(w); return w;
  }, () => post<Webhook>("/webhooks", input));
}
const approvedHook = (id: string): Webhook | null => {
  const w = API.hooks.find((x) => x.id === id); if (!w) return null;
  if (w.status !== "Active" && w.status !== "Paused") throw new SodError("This webhook has not been approved by a second admin.");
  return w;
};
/** Production returns the delivery's real result (status, time, error). */
export function testWebhook(id: string) {
  return viaApi<Webhook | { status: number; ms: number; error: string } | null>(() => {
    gate("testing a webhook");
    const w = approvedHook(id); if (!w) return null;
    pushEvent({ ev: w.events[0] || "test.ping", res: "webhook-test", http: "200", lat: 60 + randInt(90) + "ms", when: "just now" });
    w.lastDelivery = "200 · just now"; return w;
  }, () => post<{ status: number; ms: number; error: string }>(`/webhooks/${enc(id)}/test`, {}));
}
export function toggleWebhook(id: string) {
  return viaApi<Webhook | null>(() => { gate("changing a webhook"); const w = approvedHook(id); if (!w) return null; w.status = w.status === "Active" ? "Paused" : "Active"; return w; }, () => post<Webhook | null>(`/webhooks/${enc(id)}/toggle`, {}));
}
export function deleteWebhook(id: string) {
  return viaApi<Webhook | null>(() => { gate("deleting a webhook"); const w = API.hooks.find((x) => x.id === id); if (!w) return null; API.hooks = API.hooks.filter((x) => x.id !== id); return w; }, () => wsDelete<Webhook | null>(`/ws/webhooks/${enc(id)}`));
}
export function createTest(input: { name: string; target: string; schedule: string }) {
  return viaApi<CustomTest>(() => {
    gate("creating a custom test"); if (input.schedule && !TEST_SCHEDULES.includes(input.schedule)) throw new SodError(SCHEDULE_REFUSED);
    const t: CustomTest = { id: uid("T", API.tests), name: input.name, target: input.target || "—", schedule: ON_PUSH, last: "not run", result: "Pending" };
    API.tests.unshift(t); return t;
  }, () => post<CustomTest>("/custom-tests", input));
}
/** Prototype: ctRun. Simulated result (75% pass). A custom test's logic is NEVER executed client-side. */
export function runTest(id: string) {
  return viaApi<CustomTest | null>(() => { gate("running a custom test"); const t = API.tests.find((x) => x.id === id); if (!t) return null; t.result = randInt(100) < 75 ? "Pass" : "Fail"; t.last = "just now"; return t; }, () => post<CustomTest | null>(`/custom-tests/${enc(id)}/run`, {}));
}
export function deleteTest(id: string) {
  return viaApi<CustomTest | null>(() => { gate("deleting a custom test"); const t = API.tests.find((x) => x.id === id); if (!t) return null; API.tests = API.tests.filter((x) => x.id !== id); return t; }, () => wsDelete<CustomTest | null>(`/ws/custom-tests/${enc(id)}`));
}
const SAMPLE_EVENTS: [string, string][] = [["resource.pushed", "s3://logs-prod"], ["test.evaluated", "edge-01"], ["resource.pushed", "vpc/flow-logs"], ["test.evaluated", "iam/root"]];
export function pushTestEvent() {
  return viaApi<[string, string]>(() => {
    gate("pushing a test event");
    const s = SAMPLE_EVENTS[randInt(SAMPLE_EVENTS.length)];
    pushEvent({ ev: s[0], res: s[1], http: "200", lat: 60 + randInt(90) + "ms", when: "just now" }); return s;
  }, () => post<[string, string]>("/api-events/test", {}));
}
/** Production: the webhook's signing secret, once, to the admin who asked for it, within the reveal window. */
export const revealHookSecret = (id: string) => wsPost<{ secret: string; url: string }>(`/ws/webhooks/${enc(id)}/secret`, {});
export const KEY_DAYS = [30, 90, 365];
