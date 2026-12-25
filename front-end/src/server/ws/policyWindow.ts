/* Server-only. Owner decision 2026-12-06 (evening, "Policy review expiry: keep 24 hours, or choose a longer window? > make it configurable"):
   the policy approval window, a company setting in Team & Rules › Policy approvals (lib/rulesWs.ts POLICY_WINDOW_*). It is how long a policy
   version's request in the approvals queue (`policy.approve`, owner decision 2026-12-06 item 7) stays open for its named approver; when it runs
   out the version returns to draft (policies.ts lapseReviews). Whole hours from 24 to 336 (14 days), 24 by default.
   - Kept in the company's workspace records (kind company-settings, as the company time zone; no migration). Read by every submission and
     renamed approver (policies.ts openReview), which stores the expiry on the request: a change applies to requests opened from then on, and
     an open request keeps the expiry it was opened with.
   - Only a company admin changes it (deny by default, 403). A shorter window applies at once. A longer window keeps an unreviewed request
     open longer, a weaker control: it is a four-eyes request (POLICY_WINDOW_KIND) a different company admin approves through the shared
     decision route (on the Regulated plan a Compliance Lead, whatever their role; foureyes.ts: never the requester, the database's vote guard, a reason, one vote), one waiting at a time, with a reason.
   - Audited: the change (`policy.settings.window.changed`, the value before and after), the request, its approval, rejection or withdrawal
     (`approval.policy.window.lengthen.*`, written by the engine). */
import {
  POLICY_APPROVE_TTL_H, POLICY_WINDOW_ADMIN_ONLY, POLICY_WINDOW_CHOICES, POLICY_WINDOW_KIND, POLICY_WINDOW_MAX_H, POLICY_WINDOW_MIN_H, POLICY_WINDOW_NO_SECOND,
  POLICY_WINDOW_REQUEST_TTL_H, POLICY_WINDOW_WAITING, policyWindowBlock, policyWindowOf, policyWindowText, policyWindowTitle,
} from "@/lib/rulesWs";
import { reasonBlock } from "@/lib/rules";
import type { ApprovalRow } from "../directory";
import { approvalsView, approversFor, invalid, membersOf, noApproverText, ok, refuse, sweepApprovals, txt, wsRoute, type WsHelpers } from "./common";
import { pendingOf, registerFourEyes } from "./foureyes";
import type { WsTx } from "./store";

export const POLICY_WINDOW = { kind: "company-settings", id: "policy-approval-window" } as const;
interface WindowRec { hours: number; changedBy: string; changedAt: number }
const KINDS = [POLICY_WINDOW_KIND];

/** The company's policy approval window in hours (the default when it was never set, or the stored value is not valid). */
export async function policyWindowIn(t: WsTx): Promise<number> { return policyWindowOf((await t.get<WindowRec>(POLICY_WINDOW.kind, POLICY_WINDOW.id))?.data.hours); }
/** Writes the window and its audit entry (the value before and after; `how`: who asked and approved, or the reason). */
async function writeWindow(t: WsTx, to: number, how: string): Promise<number> {
  const rec = await t.get<WindowRec>(POLICY_WINDOW.kind, POLICY_WINDOW.id); const from = policyWindowOf(rec?.data.hours);
  const data: WindowRec = { hours: to, changedBy: t.actor.name, changedAt: t.now };
  if (rec) await t.update(POLICY_WINDOW.kind, POLICY_WINDOW.id, data, rec.version); else await t.insert(POLICY_WINDOW.kind, POLICY_WINDOW.id, data);
  await t.audit("policy.settings.window.changed", `Policy approval window: ${policyWindowText(from)} → ${policyWindowText(to)} (for requests opened from now on)${how}`, "Policy", false,
    { record: null, changes: { policyApprovalWindowH: { from, to } } });
  return from;
}

/* A longer window approved by a second company admin: the window becomes the hours asked for (the value as it is then is recorded as before). */
registerFourEyes(POLICY_WINDOW_KIND, {
  mod: "team",
  async apply(_d, t, a: ApprovalRow, by) {
    const to = a.payload.hours; const bad = policyWindowBlock(to); if (bad) invalid(bad);
    await writeWindow(t, to as number, `; requested by ${a.requestedByName}, approved by ${by} (${a.id}); reason: ${String(a.payload.reason ?? "").slice(0, 300)}`);
  },
});

export function policyWindowRoutes(h: WsHelpers) {
  /** Company admins: the window, the choices, and the requests to lengthen it (with who may decide them on the screen). */
  const get = wsRoute(h, null, async (d, _r, c) => {
    refuse(c.actor.role === "admin" ? null : POLICY_WINDOW_ADMIN_ONLY);
    const names = new Map((await membersOf(d, c.actor)).map((m) => [m.id, m.name])); // read before the unit of work (connGuard.ts)
    return ok(await d.ws.tx(c.actor, d.now(), async (t) => {
      await sweepApprovals(t, KINDS);
      return { hours: await policyWindowIn(t), defaultHours: POLICY_APPROVE_TTL_H, min: POLICY_WINDOW_MIN_H, max: POLICY_WINDOW_MAX_H, choices: [...POLICY_WINDOW_CHOICES],
        requests: await approvalsView(t, KINDS, names) };
    }));
  });
  /** A company admin sets the window (body: `hours`, and `reason` when it is longer). Shorter: at once (200). Longer: a request (202). */
  const set = wsRoute(h, null, async (d, r, c) => {
    const me = c.actor; refuse(me.role === "admin" ? null : POLICY_WINDOW_ADMIN_ONLY);
    const to = r.body.hours; const bad = policyWindowBlock(to); if (bad) invalid(bad);
    const others = await approversFor(d, me, "team", { kind: POLICY_WINDOW_KIND, approverRoles: ["admin"] }); // read before the unit of work (connGuard.ts)
    return d.ws.tx(me, d.now(), async (t) => {
      await sweepApprovals(t, KINDS);
      const from = await policyWindowIn(t); const hours = to as number;
      if (hours === from) invalid(`The policy approval window is already ${policyWindowText(from)}.`);
      if (hours < from) { // stricter: at once
        await writeWindow(t, hours, ` by ${me.name}`);
        return ok({ hours, pending: null });
      }
      // longer: a different company admin approves (never the requester), one request at a time, with a reason
      const reason = txt(r.body.reason, 300); const short = reasonBlock(reason); if (short) invalid(short);
      if (!others.length) invalid(noApproverText(me, POLICY_WINDOW_KIND, POLICY_WINDOW_NO_SECOND));
      if ((await pendingOf(t, KINDS)).length) invalid(POLICY_WINDOW_WAITING);
      const a = await t.request({ kind: POLICY_WINDOW_KIND, title: policyWindowTitle(from, hours), subject: POLICY_WINDOW.id, payload: { hours, from, reason },
        needs: 1, approverRoles: ["admin"], forbid: [], ttlMs: POLICY_WINDOW_REQUEST_TTL_H * 3600_000 });
      return { status: 202, body: { hours: from, pending: a.id } };
    });
  });
  return { "GET ws/policy-settings": get, "POST ws/policy-settings": set };
}
