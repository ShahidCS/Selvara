/* Server-only. Gap G4: the plan's seat limit (lib/seats.ts), checked on an invitation, an approved request to join and provisioning (SCIM and
   joining at the first single sign-on). The plan comes from the company's billing account, the seats from the price list in force (the
   reference catalogue when none was published). Read as the company: `readAs` is a member of it, for the database's row rules. */
import type { Deps } from "./types";
import { pstoreOf } from "./closure";
import { REFERENCE_PRICES, type PriceList } from "./billing";
import { billingAccountOf } from "./entitlement";
import { sha256Hex } from "./crypto";
import { logFailure } from "./errors";
import { maskEmail } from "./mail";
import { tellPeople } from "./platformNotices";
import { seatBlock, seatCounts, type SeatFacts } from "@/lib/seats";

export async function seatFacts(d: Deps, tenantId: string, readAs: string): Promise<SeatFacts | null> {
  const acc = await billingAccountOf(d, { tenantId, id: readAs }); if (!acc) return null;
  const prices = (await pstoreOf(d).company(tenantId, readAs, d.now(), (v) => v.prices<PriceList>())) ?? REFERENCE_PRICES;
  const plan = { plan: acc.plan, seats: prices.plans[acc.plan]?.seats ?? REFERENCE_PRICES.plans[acc.plan]?.seats ?? 0 };
  const now = d.now();
  const members = (await d.dir.members(tenantId, readAs, "Active")).filter((m) => seatCounts(m.role));
  const invites = (await d.dir.invitations(tenantId, readAs)).filter((i) => i.status === "Pending" && i.expiresAt > now && seatCounts(i.role) && !members.some((m) => m.email === i.email));
  return { ...plan, used: members.length + invites.length };
}

/** The refusal for one more seat in `role`, or null. */
export async function seatRefusal(d: Deps, tenantId: string, readAs: string, role: string): Promise<string | null> {
  return seatCounts(role) ? seatBlock(await seatFacts(d, tenantId, readAs), role) : null;
}

/** For a caller with no person of its own (SCIM, single sign-on): reads as one of the company's active admins. */
export async function seatRefusalAsCompany(d: Deps, tenantId: string, role: string): Promise<string | null> {
  const admin = (await d.dir.members(tenantId, "", "Active")).find((m) => m.role === "admin");
  return admin ? seatRefusal(d, tenantId, admin.userId, role) : null;
}

const DAY = 86_400_000;
/** Somebody the company lets in without an invitation (its single sign-on, SCIM) found no free seat. The company's log has it, once a day for an
 *  address and with the address masked, because the person is not a member; the active Company Admins and Billing admins, who can free or buy a
 *  seat, are told at most once a day for the company, without the address. A failure is logged and never changes the answer. */
export async function seatRefused(d: Deps, x: { tenantId: string; email: string; actor: string; how: string; ip: string }): Promise<void> {
  try {
    const who = maskEmail(x.email); const { company } = await d.dir.joinPolicy(x.tenantId);
    if ((await d.store.hit("seat-refused", `${x.tenantId}:${(await sha256Hex(x.email.toLowerCase())).slice(0, 32)}`, DAY)) === 1)
      await d.store.audit({ at: d.now(), actor: x.actor, actorId: null, tenantId: x.tenantId, action: "member.join.refused", target: `${who}: no free seat (${x.how})`, cat: "Access", space: "ws", ip: x.ip });
    if ((await d.store.hit("seat-refused", x.tenantId, DAY)) !== 1) return;
    const people = (await d.dir.members(x.tenantId, "", "Active")).filter((m) => m.role === "admin" || m.role === "billing").map((m) => m.userId);
    await tellPeople(d, people, { tenantId: x.tenantId, link: "/ws/billingws", text: `Somebody could not join ${company} through ${x.how}: every seat of your plan is taken. Remove a member or revoke an invitation in Team & Rules, or change the plan in Billing. The audit log has each refusal.` });
  } catch (e) { logFailure("seat refused", e); }
}

/** An approval that would take a seat, checked again when it is approved (the plan may have filled since the request): an invitation in an
 *  internal role, or a role change from an outside role into one. `readAs` "" reads as one of the company's admins (platform staff deciding). */
export async function approvalSeatRefusal(d: Deps, tenantId: string, readAs: string, kind: string, p: Record<string, unknown>): Promise<string | null> {
  const role = kind === "team-invite" || kind === "team-resume" ? String(p.role ?? "") : kind === "team-role" && !seatCounts(String(p.from ?? "")) ? String(p.to ?? "") : "";
  if (!role || !seatCounts(role)) return null;
  return readAs ? seatRefusal(d, tenantId, readAs, role) : seatRefusalAsCompany(d, tenantId, role);
}
