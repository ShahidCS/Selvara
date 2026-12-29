/* The policy approval window (owner decision 2026-12-06, evening: "make it configurable"), Team & Rules › Policy approvals. How long a policy
   version's request in the approvals queue stays open for its named approver before the version returns to draft. Whole hours from 24 to 336
   (14 days), 24 by default (lib/rulesWs.ts POLICY_WINDOW_*). Only a company admin changes it; a shorter window applies at once; a longer one
   is a request a different company admin approves (never the requester), one waiting at a time, with a reason. A change applies to requests
   opened from then on: an open request keeps the expiry it was opened with.
   Production: GET and POST /api/ws/policy-settings, decided through POST /api/ws/four-eyes/<id>/<decision> (server/ws/policyWindow.ts). The
   demonstration keeps the window in this browser tab and runs the same rules and messages through the in-browser four-eyes engine
   (lib/approvals.ts and lib/approvalFlow.ts); the policies store reads it when it opens a request (features/policies/services/policies.ts). */
import {
  POLICY_APPROVE_TTL_H, POLICY_WINDOW_ADMIN_ONLY, POLICY_WINDOW_CHOICES, POLICY_WINDOW_KIND, POLICY_WINDOW_MAX_H, POLICY_WINDOW_MIN_H, POLICY_WINDOW_NO_SECOND,
  POLICY_WINDOW_REQUEST_TTL_H, POLICY_WINDOW_WAITING, policyWindowBlock, policyWindowText, policyWindowTitle,
} from "@/lib/rulesWs";
import { reasonBlock } from "@/lib/rules";
import { approvals, requestApproval, sweepExpired, type Approval } from "@/lib/approvals";
import { decideApproval, registerKind, settle, whyCannotDecide, withdrawApproval } from "@/lib/approvalFlow";
import { wsLog } from "@/lib/audit";
import { DATA } from "@/lib/data";
import { getActor, isSamePerson, SodError } from "@/lib/sod";
import { appStore, bumpData } from "@/lib/store";
import { ADMIN_ROLE, memberRole } from "@/lib/teamRoles";
import { apiFetch, viaApi } from "./http";
import { demoDecision } from "./identity";

export interface PolicyWindowRequest {
  id: string; title: string; hours: number; from: number; reason: string; requestedBy: string; status: string; createdAt: number; expiresAt: number;
  /** The signed-in person asked for it (they may withdraw it, never approve it). */ mine: boolean;
  /** Why the signed-in person cannot decide it (null: they may). */ block: string | null;
}
export interface PolicyWindowView { hours: number; defaultHours: number; min: number; max: number; choices: number[]; requests: PolicyWindowRequest[] }

/* ---------- the demonstration's state (this browser tab only) ---------- */
let demoHours: number = POLICY_APPROVE_TTL_H;
/** The window the demonstration's policies store opens a request with (hours). */
export const demoPolicyWindowH = (): number => demoHours;
/** Tests: back to the default, no request. */
export function resetPolicyWindowDemo() { demoHours = POLICY_APPROVE_TTL_H; approvals.set((s) => ({ list: s.list.filter((a) => a.kind !== POLICY_WINDOW_KIND) })); }
function demoWrite(to: number, how: string) {
  const from = demoHours; demoHours = to;
  wsLog("policy.settings.window.changed", `Policy approval window: ${policyWindowText(from)} → ${policyWindowText(to)} (for requests opened from now on)${how}`, "Policy"); bumpData();
}
/* A longer window approved by a second company admin (lib/approvalFlow.ts applies it once, on the final approval). */
registerKind(POLICY_WINDOW_KIND, {
  describe: (a) => a.title,
  apply: (a) => { const to = a.payload.hours; if (policyWindowBlock(to)) return; demoWrite(to as number, `; requested by ${a.requestedBy}, approved by ${a.approvals.map((x) => x.by).join(", ")} (${a.id}); reason: ${String(a.payload.reason ?? "").slice(0, 300)}`); },
});
const SAME_TEXT = (h: number) => `The policy approval window is already ${policyWindowText(h)}.`;
const MINE_TEXT = "You asked for this: another company admin decides.";
const demoRequests = (): PolicyWindowRequest[] => approvals.get().list.filter((a) => a.kind === POLICY_WINDOW_KIND).map((a: Approval) => {
  const mine = isSamePerson(a.requestedBy, getActor().name);
  return { id: a.id, title: a.title, hours: Number(a.payload.hours), from: Number(a.payload.from), reason: String(a.payload.reason ?? ""), requestedBy: a.requestedBy,
    status: a.status === "Pending" && a.expiresAt <= Date.now() ? "Expired" : a.status, createdAt: a.createdAt, expiresAt: a.expiresAt, mine,
    block: mine ? MINE_TEXT : a.status === "Pending" ? whyCannotDecide(a) : null };
});
const view = (hours: number, requests: PolicyWindowRequest[]): PolicyWindowView =>
  ({ hours, defaultHours: POLICY_APPROVE_TTL_H, min: POLICY_WINDOW_MIN_H, max: POLICY_WINDOW_MAX_H, choices: [...POLICY_WINDOW_CHOICES], requests });

type ApiRequest = { id: string; title: string; requestedBy: string; status: string; createdAt: number; expiresAt: number; payload?: Record<string, unknown>; /** why the reader cannot decide it (ws/common.ts approvalsView) */ block?: string | null };
/** The window, the choices and the requests to lengthen it (company admins). */
export function getPolicyWindow(): Promise<PolicyWindowView> {
  return viaApi<PolicyWindowView>(() => { settle(); return view(demoHours, demoRequests()); }, async () => {
    const x = await apiFetch<{ hours: number; requests: ApiRequest[] }>("/ws/policy-settings");
    const who = appStore.get().who;
    return view(x.hours, x.requests.map((r) => {
      const mine = !!who && r.requestedBy === who;
      return { id: r.id, title: r.title, hours: Number(r.payload?.hours), from: Number(r.payload?.from), reason: String(r.payload?.reason ?? ""), requestedBy: r.requestedBy, status: r.status,
        createdAt: r.createdAt, expiresAt: r.expiresAt, mine, block: mine ? MINE_TEXT : r.block ?? null };
    }));
  });
}
/** A company admin sets the window. Shorter: at once (`pending` null). Longer: a request for a different company admin (`pending`: its id),
 *  with a reason; the window stays as it is until they approve. */
export function setPolicyWindow(hours: number, reason = ""): Promise<{ hours: number; pending: string | null }> {
  return viaApi(() => {
    const me = getActor(); if (me.base !== "admin") throw new SodError(POLICY_WINDOW_ADMIN_ONLY);
    const bad = policyWindowBlock(hours); if (bad) throw new SodError(bad);
    settle(); const from = demoHours;
    if (hours === from) throw new SodError(SAME_TEXT(from));
    if (hours < from) { demoWrite(hours, ` by ${me.name}`); return { hours, pending: null }; } // stricter: at once
    const why = String(reason ?? "").trim().slice(0, 300); const short = reasonBlock(why); if (short) throw new SodError(short);
    if (!DATA.people.some((p: { name: string }) => memberRole(p) === ADMIN_ROLE && !isSamePerson(p.name, me.name))) throw new SodError(POLICY_WINDOW_NO_SECOND);
    sweepExpired();
    if (approvals.get().list.some((a) => a.kind === POLICY_WINDOW_KIND && a.status === "Pending")) throw new SodError(POLICY_WINDOW_WAITING);
    const a = requestApproval({ kind: POLICY_WINDOW_KIND, title: policyWindowTitle(from, hours), subject: "policy-approval-window", payload: { hours, from, reason: why },
      needs: 1, approverRoles: ["admin"], ttlHours: POLICY_WINDOW_REQUEST_TTL_H, domain: "ws" });
    return { hours: from, pending: a.id };
  }, () => apiFetch<{ hours: number; pending: string | null }>("/ws/policy-settings", { method: "POST", body: JSON.stringify({ hours, reason }) }));
}
/** A different company admin approves or rejects a request to lengthen the window (with a reason); the requester may withdraw it. */
export function decidePolicyWindowRequest(id: string, decision: "approve" | "reject" | "withdraw", reason = ""): Promise<unknown> {
  return viaApi<unknown>(() => {
    const a = approvals.get().list.find((x) => x.id === id && x.kind === POLICY_WINDOW_KIND); if (!a) throw new SodError("Request not found.");
    if (decision === "withdraw") return withdrawApproval(id);
    return demoDecision(a, decision === "approve", whyCannotDecide(a), reason, () => decideApproval(id, decision === "approve", reason));
  }, () => apiFetch<unknown>(`/ws/four-eyes/${encodeURIComponent(id)}/${decision}`, { method: "POST", body: JSON.stringify({ reason }) }));
}
