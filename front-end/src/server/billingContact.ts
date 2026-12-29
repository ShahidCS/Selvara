/* Server-only. The billing contact whose membership ended (lib/billingContact.ts; owner decision 2026-12-29): is it so, and telling the
   company's admins and Billing admins, once for each time they leave. The company's record of it (a `job-stamp`) names the contact by a hash
   of the address, so the warning stays while the contact does, also when the person's account no longer exists. Read and written outside any
   open unit of work (connGuard.ts). */
import { billingContactLeftEntry, billingContactLeftNotice } from "@/lib/billingContact";
import type { Account } from "./billing";
import { sha256Hex } from "./crypto";
import { billingAccountOf } from "./entitlement";
import { logFailure } from "./errors";
import { once, STAMP } from "./jobStamp";
import type { Deps } from "./types";
import type { Actor } from "./ws/store";

const LEFT = "billing-contact-left";
/** `contact`: the contact who left, as a hash of their address; empty when the contact is another one, or a member again. */
interface LeftRecord { at: number; contact: string }
const mailbox = (email: string) => email.trim().toLowerCase();

/** The member who was the contact and left, or null (also for a contact who was never a member). `at`: when, if their account says so. */
export async function contactLeft(d: Deps, a: { tenantId: string; id: string }, acc: Pick<Account, "contact"> | null): Promise<{ id: string; at: number | null } | null> {
  const email = mailbox(acc?.contact?.email ?? ""); if (!email) return null;
  const left = await d.dir.leftMember(a.tenantId, a.id, email); if (left) return left;
  const rec = await d.ws.tx({ id: a.id, name: "System", role: "system", tenantId: a.tenantId, ip: "system" }, d.now(), (t) => t.get<LeftRecord>(STAMP, LEFT), { readOnly: true });
  if (!rec?.data.contact || rec.data.contact !== (await sha256Hex(email))) return null;
  const p = await d.store.profileByEmail(email); const m = p && (await d.dir.membership(a.tenantId, p.id, a.id));
  return m && ["Active", "Suspended"].includes(m.status) ? null : { id: p?.id ?? "", at: null };
}

/** After a membership ended, and every day (scheduler.ts job 28) for one that could not be told then. */
export async function tellContactLeft(d: Deps, a: Actor): Promise<void> {
  const acc = await billingAccountOf(d, a); const left = await contactLeft(d, a, acc); const contact = acc && left ? await sha256Hex(mailbox(acc.contact.email)) : "";
  const who = left ? new Set([...(await d.dir.admins(a.tenantId, a.id)), ...(await d.dir.members(a.tenantId, a.id, "Active")).filter((m) => m.role === "billing").map((m) => m.userId)]) : [];
  await d.ws.tx(a, d.now(), async (t) => {
    const rec = await t.get<LeftRecord>(STAMP, LEFT); const known = (rec?.data.contact ?? "") === contact;
    if (!known) { if (rec) await t.update(STAMP, LEFT, { at: t.now, contact }, rec.version); else await t.insert(STAMP, LEFT, { at: t.now, contact }); }
    if (!acc || !left) return;
    if (left.at ? !(await once(t, `billing-contact:${left.id}:${left.at}`)) : known) return; // without a time (they asked to join again, or the account is gone) the record says whether it was told
    await t.audit("billing.contact.left", billingContactLeftEntry(acc.contact.name), "System", true);
    for (const id of who) await t.notify(id, billingContactLeftNotice(acc.contact.name), "/ws/billingws");
  });
}
/** The same for a membership that has just ended: that change has committed and is never reported as failed (the daily job tells later). */
export const afterLeaving = (d: Deps, a: Actor) => tellContactLeft(d, a).catch((e) => logFailure("billing contact", e));
