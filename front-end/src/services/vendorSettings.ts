/* The company's vendor rules in the browser (owner decisions of 2026-12-06; Team & Rules › Vendor rules): the reassessment cadence by tier and
   how many people a Critical vendor's onboarding takes. Production: the server decides every change (server/ws/vendorSettings.ts); this file
   asks it, and keeps what the vendors data load said (`vendorRules`) for the screens. The demonstration build applies the same rules
   (lib/vendorPolicy.ts) to this browser tab's state: a cadence change and a raise apply at once and are recorded; lowering is a request in the
   approvals engine that a second company admin persona approves, never the requester. Contract: docs/security/SOD_MATRIX.md, Vendor rows. */
import {
  CADENCE_DEFAULTS, CRITICAL_APPROVERS_KIND, CRITICAL_APPROVERS_TTL_H, CRITICAL_PEOPLE, VENDOR_TIER_LIST, cadenceChanges, cadenceInput, cadenceOf, criticalPeopleInput,
  criticalPeopleOf, peopleText, type VendorCadence,
} from "@/lib/vendorPolicy";
import { approvals, requestApproval, whyCannotApprove } from "@/lib/approvals";
import { decideApproval, registerApprovalHandler } from "@/lib/approvalKit";
import { wsLog } from "@/lib/audit";
import { REASON_MIN } from "@/lib/rules";
import { baseRole, getActor, isSamePerson, SodError } from "@/lib/sod";
import { appStore, bumpData, createStore } from "@/lib/store";
import roles from "@/data/roles.json";
import { apiFetch, viaApi } from "./http";
import { demoDecision } from "./identity";
import { wsPost } from "./ws";

export interface VendorRules { cadence: VendorCadence; criticalPeople: number }
const defaults = (): VendorRules => ({ cadence: { ...CADENCE_DEFAULTS }, criticalPeople: CRITICAL_PEOPLE.default });
/** The company's vendor rules as the screens read them: production, from the last vendors data load (GET ws/data/vendors `settings`);
 *  demonstration, this tab's state. */
export const vendorRules = createStore<VendorRules>(defaults());
/** Production: what the server sent, each value checked again (a malformed one shows the default). */
export const setVendorRulesFromServer = (x: unknown) => {
  const o = (x && typeof x === "object" ? x : {}) as { cadence?: unknown; criticalPeople?: unknown };
  vendorRules.set({ cadence: cadenceOf(o.cadence), criticalPeople: criticalPeopleOf(o.criticalPeople) });
};
export const resetVendorRules = () => vendorRules.set(defaults());

/** A request to lower the count, as Team & Rules lists it. `block`: why the signed-in person cannot decide it (null: they can). */
export interface VendorRulesRequest { id: string; title: string; requestedBy: string; status: string; createdAt: number; from: number; to: number; approvals: string[]; mine: boolean; block: string | null }
export interface VendorRulesView extends VendorRules { requests: VendorRulesRequest[] }

const ADMIN_ONLY = "Only a company admin can change the vendor rules.";
const MINE = "You asked for this: another company admin decides.";
const me = () => getActor();
const num = (v: unknown) => (typeof v === "number" ? v : Number(v));
/** Demonstration: the company admin personas (the second one approves a lowering). */
const ADMIN_PERSONAS = (roles as unknown as { ROLES: { id: string; person: string }[] }).ROLES.filter((r) => baseRole(r.id) === "admin").map((r) => r.person);

/* Demonstration: a lowering approved by a second company admin, applied when it still lowers the count as it is now. */
registerApprovalHandler(CRITICAL_APPROVERS_KIND, {
  apply: (a) => {
    const to = criticalPeopleInput(a.payload.to); if ("error" in to) throw new SodError(to.error);
    const from = vendorRules.get().criticalPeople;
    if (to.people >= from) throw new SodError(`A Critical vendor's onboarding already takes ${from} people. This request no longer lowers it: reject it.`);
    vendorRules.set({ criticalPeople: to.people });
    wsLog("vendor.settings.critical_approvers.lowered", `Critical vendor onboarding: ${from} → ${to.people} people (${peopleText(to.people)}); requested by ${a.requestedBy}, approved by ${a.approvals.map((x) => x.by).join(", ")} (${a.id})`, "Vendor");
  },
  closed: (a, how) => wsLog(how === "rejected" ? "vendor.settings.critical_approvers.lowering_rejected" : "vendor.settings.critical_approvers.lowering_withdrawn",
    `Critical vendor onboarding: ${String(a.payload.from)} → ${String(a.payload.to)} people (${a.id})${a.decidedReason ? `; reason: ${a.decidedReason}` : ""}`, "Vendor"),
});

const demoView = (): VendorRulesView => ({
  ...vendorRules.get(),
  requests: approvals.get().list.filter((a) => a.kind === CRITICAL_APPROVERS_KIND).map((a) => ({
    id: a.id, title: a.title, requestedBy: a.requestedBy, status: a.status, createdAt: a.createdAt, from: num(a.payload.from), to: num(a.payload.to), approvals: a.approvals.map((x) => x.by),
    mine: isSamePerson(a.requestedBy, me().name), block: a.status !== "Pending" ? null : isSamePerson(a.requestedBy, me().name) ? MINE : whyCannotApprove(a),
  })),
});
/** The rules and the requests to lower the count (company admins). */
export function getVendorRules(): Promise<VendorRulesView> {
  return viaApi<VendorRulesView>(demoView, async () => {
    const x = await apiFetch<{ cadence: unknown; criticalPeople: unknown; requests: { id: string; title: string; requestedBy: string; status: string; createdAt: number; payload: Record<string, unknown>; approvals: { by: string }[]; /** why the reader cannot decide it (ws/common.ts approvalsView) */ block?: string | null }[] }>("/ws/vendor-settings");
    const who = appStore.get().who;
    return { cadence: cadenceOf(x.cadence), criticalPeople: criticalPeopleOf(x.criticalPeople),
      requests: x.requests.map((r) => ({ id: r.id, title: r.title, requestedBy: r.requestedBy, status: r.status, createdAt: r.createdAt, from: num(r.payload?.from), to: num(r.payload?.to), approvals: r.approvals.map((v) => v.by),
        mine: r.requestedBy === who, block: r.status !== "Pending" ? null : r.requestedBy === who ? MINE : r.block ?? null })) };
  });
}

/** A Company Admin sets the months between reviews for each tier: at once, recorded with each tier before and after. */
export function setVendorCadence(cadence: Record<string, unknown>): Promise<{ cadence: VendorCadence }> {
  return viaApi(() => {
    if (me().base !== "admin") throw new SodError(ADMIN_ONLY);
    const want = cadenceInput(cadence); if ("error" in want) throw new SodError(want.error);
    const from = vendorRules.get().cadence; const changed = cadenceChanges(from, want.cadence);
    if (!changed.length) throw new SodError("Nothing changed.");
    vendorRules.set({ cadence: want.cadence });
    wsLog("vendor.settings.cadence.changed", `Reassessment cadence: ${changed.join(", ")} by ${me().name}`, "Vendor");
    bumpData(); return { cadence: want.cadence };
  }, () => wsPost<{ cadence: VendorCadence }>("/ws/vendor-settings/cadence", { cadence }));
}

/** How many people a Critical vendor's onboarding takes. Raising applies at once; lowering becomes a request a second company admin
 *  approves (`pending`), with a reason. */
export function setCriticalPeople(people: number, reason = ""): Promise<{ criticalPeople: number; pending: string | null }> {
  return viaApi(() => {
    const a = me(); if (a.base !== "admin") throw new SodError(ADMIN_ONLY);
    const want = criticalPeopleInput(people); if ("error" in want) throw new SodError(want.error);
    const from = vendorRules.get().criticalPeople; const n = want.people;
    if (n === from) throw new SodError("Nothing changed.");
    if (n > from) {
      vendorRules.set({ criticalPeople: n });
      wsLog("vendor.settings.critical_approvers.raised", `Critical vendor onboarding: ${from} → ${n} people (${peopleText(n)}) by ${a.name}`, "Vendor");
      bumpData(); return { criticalPeople: n, pending: null };
    }
    const why = String(reason ?? "").trim();
    if (why.length < REASON_MIN) throw new SodError(`Give a reason of at least ${REASON_MIN} characters.`);
    if (!ADMIN_PERSONAS.some((p) => !isSamePerson(p, a.name))) throw new SodError("No other company admin can approve this. Invite a second company admin first.");
    if (approvals.get().list.some((x) => x.kind === CRITICAL_APPROVERS_KIND && x.status === "Pending" && x.expiresAt > Date.now())) throw new SodError("A request to lower the number of people is already waiting.");
    const ap = requestApproval({ kind: CRITICAL_APPROVERS_KIND, title: `Critical vendor onboarding takes ${n} people instead of ${from} (${peopleText(n)})`, subject: "critical-approvers",
      payload: { from, to: n, reason: why.slice(0, 300) }, needs: 1, approverRoles: ["admin"], forbid: [], ttlHours: CRITICAL_APPROVERS_TTL_H });
    wsLog("vendor.settings.critical_approvers.lowering_requested", `Critical vendor onboarding: ${from} → ${n} people by ${a.name}; reason: ${why.slice(0, 300)} (${ap.id})`, "Vendor");
    bumpData(); return { criticalPeople: from, pending: ap.id };
  }, () => wsPost<{ criticalPeople: number; pending: string | null }>("/ws/vendor-settings/critical-approvers", { people, reason }));
}

/** A second company admin approves or rejects a lowering (with a reason); the requester may withdraw it. */
export function decideVendorRulesRequest(id: string, decision: "approve" | "reject" | "withdraw", reason = ""): Promise<unknown> {
  return viaApi<unknown>(() => { const a = approvals.get().list.find((x) => x.id === id); return demoDecision(a, decision === "approve", a ? whyCannotApprove(a) : null, reason, () => decideApproval(id, decision, reason)); }, () => wsPost(`/ws/four-eyes/${encodeURIComponent(id)}/${decision}`, { reason }));
}
/** The tiers in order, for the settings form. */
export const RULE_TIERS = VENDOR_TIER_LIST;
