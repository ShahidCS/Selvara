/* Server-only. The billing contact whose membership ended (lib/billingContact.ts; owner decision 2026-12-29): is it so, and telling the
   company's admins and Billing admins, once for each time they leave. Read and written outside any open unit of work (connGuard.ts). */
import { billingContactLeftEntry, billingContactLeftNotice } from "@/lib/billingContact";
import type { Account } from "./billing";
import { billingAccountOf } from "./entitlement";
import { logFailure } from "./errors";
import { once } from "./jobStamp";
import type { Deps } from "./types";
import type { Actor } from "./ws/store";

/** The member who was the contact and left, or null (also for a contact who was never a member). */
export const contactLeft = (d: Deps, a: { tenantId: string; id: string }, acc: Pick<Account, "contact"> | null) => (acc?.contact?.email ? d.dir.leftMember(a.tenantId, a.id, acc.contact.email) : Promise.resolve(null));

/** After a membership ended, and every day (scheduler.ts job 28) for one that could not be told then. */
export async function tellContactLeft(d: Deps, a: Actor): Promise<void> {
  const acc = await billingAccountOf(d, a); const left = await contactLeft(d, a, acc); if (!acc || !left?.at) return;
  const who = new Set([...(await d.dir.admins(a.tenantId, a.id)), ...(await d.dir.members(a.tenantId, a.id, "Active")).filter((m) => m.role === "billing").map((m) => m.userId)]);
  await d.ws.tx(a, d.now(), async (t) => {
    if (!(await once(t, `billing-contact:${left.id}:${left.at}`))) return;
    await t.audit("billing.contact.left", billingContactLeftEntry(acc.contact.name), "System", true);
    for (const id of who) await t.notify(id, billingContactLeftNotice(acc.contact.name), "/ws/billingws");
  });
}
/** The same for a membership that has just ended: that change has committed and is never reported as failed (the daily job tells later). */
export const afterLeaving = (d: Deps, a: Actor) => tellContactLeft(d, a).catch((e) => logFailure("billing contact", e));
