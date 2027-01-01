/* Server-only. When a company's Team request is made, the other admins who may decide it are told (teamAsked). After it is decided (by another Company Admin, or by Selvara where the company has none): the
   person who asked, while they are an active Company Admin, is told the outcome, who decided and the reason (docs/security/SOD_MATRIX.md
   section 10; owner decision 2026-12-29), and an approved invitation is emailed at once. The decision is final once, so each happens once;
   the link goes only by email, never to a browser. When the email cannot go, the requester reads what to do, and without a link the invitation shows "Approved, link not sent". Called once the decision
   has committed, outside any unit of work (ws/connGuard.ts); a failure is logged and never fails the decision. One that ran
   out is told by the sweep that records it (expiry.ts sweepTeam). */
import { randomBytes } from "node:crypto";
import { TEAM_REQUESTS, teamAskedText } from "@/lib/requestPath";
import { ROLE_LABEL } from "@/lib/rules";
import { sha256Hex } from "./crypto";
import { logFailure } from "./errors";
import { systemEntry } from "./expiry";
import { mailConfigured, sendMail } from "./mail";
import { tellOnce, tellPeople } from "./platformNotices";
import type { Deps } from "./types";

export interface TeamDecision { tenantId: string; company: string; a: { id: string; kind: string; title: string; requestedBy: string }; approved: boolean; /** who decided */ by: string; reason: string; ip: string }
/** Creates the approved invitation's link and emails it. Null: sent; else what the requester does next. */
async function sendApproved(d: Deps, x: TeamDecision): Promise<string | null> {
  const i = (await d.dir.invitations(x.tenantId, "")).find((v) => v.approvalId === x.a.id && v.status === "Pending" && v.expiresAt > d.now()); if (!i || i.linkAt) return null;
  if (!mailConfigured(d)) return `Its email was not sent, because email is not set up for Selvara. When it is, open Team & Rules, Invitations, and choose Send invitation.`;
  const token = randomBytes(32).toString("base64url"); const now = d.now();
  const v = await d.dir.setInvitationLink(x.tenantId, "", i.id, await sha256Hex(token), now, systemEntry(now, "member.invitation.link_created", `${i.email} (${i.role}); ${i.id}; sent when the request was approved`, "Access", x.tenantId));
  if (!v) return null;
  const m = await sendMail(d, i.email, { t: "invite", company: x.company, role: ROLE_LABEL[i.role] ?? i.role, link: `${d.site.origin}/login#invite=${token}`, expires: `${new Date(v.expiresAt).toISOString().slice(0, 16).replace("T", " ")} UTC` }, { tenantId: x.tenantId, actor: "System", ip: x.ip });
  return m.sent ? null : `Its email was not sent (${m.reason === "rate limited" ? "this address got too many emails in the last hour" : m.reason === "invalid address" ? "the address does not accept email" : "the email service refused it"}). Open Team & Rules, Invitations, and choose Send again.`;
}
/** The requester, while they may open the request: Team & Rules is for the active Company Admins. */
const asker = async (d: Deps, tenantId: string, id: string) => (await d.dir.admins(tenantId, "")).filter((x) => x === id);
/** A Team request that waits for another company admin (never one Selvara decides): the admins who may decide it are told in the app, not the
 *  person who asked nor anybody `forbid` names (the member it is about, or who placed the hold). My Work lists it for the same people. */
export async function teamAsked(d: Deps, x: { tenantId: string; by: { id: string; name: string }; title: string; forbid?: readonly string[] }): Promise<void> {
  try { await tellPeople(d, (await d.dir.admins(x.tenantId, "")).filter((id) => id !== x.by.id && !x.forbid?.includes(id)), { tenantId: x.tenantId, link: TEAM_REQUESTS, text: teamAskedText(x.by.name, x.title) }); }
  catch (e) { logFailure("team request", e); }
}
export async function teamDecided(d: Deps, x: TeamDecision): Promise<void> {
  try {
    if (!(await tellOnce(d, `${x.a.id}:${x.approved ? "approved" : "rejected"}`))) return;
    const invite = x.approved && x.a.kind === "team-invite"; const todo = invite ? await sendApproved(d, x) : null;
    if (x.approved && x.a.kind === "team-owner") return; // every admin, the requester too, is told who the Company Owner is now (adminsLeft.ts)
    await tellPeople(d, await asker(d, x.tenantId, x.a.requestedBy), { tenantId: x.tenantId, link: invite ? "/ws/team/invitations" : TEAM_REQUESTS,
      text: `${x.by} ${x.approved ? "approved" : "rejected"} your request: ${x.a.title.slice(0, 160)}. ${invite ? `${todo ?? "The invitation was emailed."} ` : ""}Reason: ${x.reason.slice(0, 160)}` });
  } catch (e) { logFailure("team request outcome", e); }
}
