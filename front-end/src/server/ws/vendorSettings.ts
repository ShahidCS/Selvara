/* Server-only. The company's vendor rules (owner decisions of 2026-12-06), set by a Company Admin in Team & Rules › Vendor rules and kept in
   the company's workspace records (kind company-settings, id vendors; no migration). A missing or malformed record has the defaults
   (lib/vendorPolicy.ts).
   - Reassessment cadence by tier (item 12): whole months, each 1 to 60, a higher tier never reviewed less often than a lower one; defaults
     Critical 6, High 12, Medium 24, Low 36. A change applies at once and is audited with each tier before and after. It sets the next review
     dates set from then on (a vendor added, reassessed or moved to another tier); the dates already set stay.
   - How many people a Critical vendor's onboarding takes (item 2): the initiator (the admin or owner who starts the approval) and the
     approvers after them, 2 to 5, default 3. Raising applies at once and is audited. Lowering is a four-eyes request
     (vendor.settings.critical-approvers) a different Company Admin (on the Regulated plan a Compliance Lead) approves, never the requester (lib/rules.ts approvalBlock, and the
     database's guard); it needs a reason and is audited when asked for and when applied. A Critical request already open keeps the count it
     started with (its own request carries it: server/ws/vendors.ts). */
import {
  CADENCE_DEFAULTS, CADENCE_MAX, CADENCE_MIN, CRITICAL_APPROVERS_KIND, CRITICAL_APPROVERS_TTL_H, CRITICAL_PEOPLE, VENDOR_TIER_LIST, cadenceChanges, cadenceInput, cadenceOf,
  criticalPeopleInput, criticalPeopleOf, peopleText, type VendorCadence,
} from "@/lib/vendorPolicy";
import { reasonBlock } from "@/lib/rules";
import type { ApprovalRow } from "../directory";
import { approvalsView, approversFor, invalid, membersOf, noApproverText, ok, refuse, sweepApprovals, txt, wsRoute, type WsHelpers } from "./common";
import { pendingOf, registerFourEyes } from "./foureyes";
import type { WsTx } from "./store";

export const VENDOR_SETTINGS = { kind: "company-settings", id: "vendors" } as const;
interface SettingsRec { cadence?: unknown; criticalPeople?: unknown; changedBy?: string; changedAt?: number }
export interface VendorSettings { cadence: VendorCadence; criticalPeople: number }
const KINDS = [CRITICAL_APPROVERS_KIND];
const REC = { record: { kind: VENDOR_SETTINGS.kind, id: VENDOR_SETTINGS.id } };
const adminOnly = (role: string) => (role === "admin" ? null : "Only a company admin can change the vendor rules.");

/** The company's vendor rules, each checked (a missing or malformed value has its default). */
export async function vendorSettingsOf(t: WsTx): Promise<VendorSettings> {
  const r = (await t.get<SettingsRec>(VENDOR_SETTINGS.kind, VENDOR_SETTINGS.id))?.data;
  return { cadence: cadenceOf(r?.cadence), criticalPeople: criticalPeopleOf(r?.criticalPeople) };
}
async function write(t: WsTx, patch: Partial<SettingsRec>) {
  const r = await t.get<SettingsRec>(VENDOR_SETTINGS.kind, VENDOR_SETTINGS.id);
  const next: SettingsRec = { ...(r?.data ?? {}), ...patch, changedBy: t.actor.name, changedAt: t.now };
  if (r) await t.update(VENDOR_SETTINGS.kind, VENDOR_SETTINGS.id, next, r.version); else await t.insert(VENDOR_SETTINGS.kind, VENDOR_SETTINGS.id, next);
}

/* Lowering, approved by a second Company Admin: the count asked for, when it still lowers the count as it is now. */
registerFourEyes(CRITICAL_APPROVERS_KIND, {
  mod: "team",
  async apply(_d, t, a: ApprovalRow, by) {
    const to = criticalPeopleInput(a.payload.to); if ("error" in to) invalid(to.error);
    const from = (await vendorSettingsOf(t)).criticalPeople; const n = (to as { people: number }).people;
    if (n >= from) invalid(`A Critical vendor's onboarding already takes ${from} people. This request no longer lowers it: reject it.`);
    await write(t, { criticalPeople: n });
    await t.audit("vendor.settings.critical_approvers.lowered", `Critical vendor onboarding: ${from} → ${n} people (${peopleText(n)}); requested by ${a.requestedByName}, approved by ${by} (${a.id})`, "Vendor", false,
      { ...REC, changes: { criticalPeople: { from, to: n } } });
  },
  async closed(t, a, how, reason) {
    await t.audit(how === "rejected" ? "vendor.settings.critical_approvers.lowering_rejected" : "vendor.settings.critical_approvers.lowering_withdrawn",
      `Critical vendor onboarding: ${String(a.payload.from)} → ${String(a.payload.to)} people (${a.id})${reason ? `; reason: ${reason}` : ""}`, "Vendor", false, REC);
  },
});

export function vendorSettingsRoutes(h: WsHelpers) {
  /** Company admins: the rules, their defaults and limits, and the requests to lower the approver count. */
  const get = wsRoute(h, null, async (d, _r, c) => {
    refuse(adminOnly(c.actor.role));
    const names = new Map((await membersOf(d, c.actor)).map((m) => [m.id, m.name])); // read before the unit of work (connGuard.ts)
    return ok(await d.ws.tx(c.actor, d.now(), async (t) => {
      await sweepApprovals(t, KINDS);
      return { ...(await vendorSettingsOf(t)), defaults: { cadence: { ...CADENCE_DEFAULTS }, criticalPeople: CRITICAL_PEOPLE.default },
        limits: { cadence: { min: CADENCE_MIN, max: CADENCE_MAX }, criticalPeople: { min: CRITICAL_PEOPLE.min, max: CRITICAL_PEOPLE.max } }, tiers: [...VENDOR_TIER_LIST],
        requests: (await approvalsView(t, KINDS, names)).reverse() };
    }));
  });
  /** A Company Admin sets the months between reviews for each tier: at once, audited with each tier before and after. */
  const cadence = wsRoute(h, null, async (d, r, c) => {
    refuse(adminOnly(c.actor.role));
    const want = cadenceInput(r.body.cadence); if ("error" in want) invalid(want.error);
    const to = (want as { cadence: VendorCadence }).cadence;
    return d.ws.tx(c.actor, d.now(), async (t) => {
      const from = (await vendorSettingsOf(t)).cadence; const changed = cadenceChanges(from, to);
      if (!changed.length) invalid("Nothing changed.");
      await write(t, { cadence: to });
      await t.audit("vendor.settings.cadence.changed", `Reassessment cadence: ${changed.join(", ")} by ${t.actor.name}`, "Vendor", false,
        { ...REC, changes: Object.fromEntries(VENDOR_TIER_LIST.filter((x) => from[x] !== to[x]).map((x) => [`cadence[${x}]`, { from: from[x], to: to[x] }])) });
      return ok({ cadence: to });
    });
  });
  /** How many people a Critical vendor's onboarding takes. Raising applies at once; lowering waits for a second Company Admin (202). */
  const people = wsRoute(h, null, async (d, r, c) => {
    const me = c.actor; refuse(adminOnly(me.role));
    const want = criticalPeopleInput(r.body.people); if ("error" in want) invalid(want.error);
    const n = (want as { people: number }).people;
    const others = await approversFor(d, me, "team", { kind: CRITICAL_APPROVERS_KIND, approverRoles: ["admin"] }); // read before the unit of work (connGuard.ts)
    return d.ws.tx(me, d.now(), async (t) => {
      await sweepApprovals(t, KINDS);
      const from = (await vendorSettingsOf(t)).criticalPeople;
      if (n === from) invalid("Nothing changed.");
      if (n > from) { // stricter: at once
        await write(t, { criticalPeople: n });
        await t.audit("vendor.settings.critical_approvers.raised", `Critical vendor onboarding: ${from} → ${n} people (${peopleText(n)}) by ${me.name}`, "Vendor", false, { ...REC, changes: { criticalPeople: { from, to: n } } });
        return ok({ criticalPeople: n, pending: null });
      }
      // lowering: a second Company Admin approves (never the requester)
      const reason = txt(r.body.reason, 300); const short = reasonBlock(reason); if (short) invalid(short);
      if (!others.length) invalid(noApproverText(me, CRITICAL_APPROVERS_KIND, "No other company admin can approve this. Invite a second company admin first."));
      if ((await pendingOf(t, KINDS)).length) invalid("A request to lower the number of people is already waiting.");
      const a = await t.request({ kind: CRITICAL_APPROVERS_KIND, title: `Critical vendor onboarding takes ${n} people instead of ${from} (${peopleText(n)})`, subject: "critical-approvers",
        payload: { from, to: n, reason }, needs: 1, approverRoles: ["admin"], forbid: [], ttlMs: CRITICAL_APPROVERS_TTL_H * 3600_000 });
      await t.audit("vendor.settings.critical_approvers.lowering_requested", `Critical vendor onboarding: ${from} → ${n} people by ${me.name}; reason: ${reason} (${a.id})`, "Vendor", false, REC);
      return { status: 202, body: { criticalPeople: from, pending: a.id } };
    });
  });
  return { "GET ws/vendor-settings": get, "POST ws/vendor-settings/cadence": cadence, "POST ws/vendor-settings/critical-approvers": people };
}
