/* Server-only. The MFA reset or password recovery of an ordinary member that nobody else in the company could approve, decided by an elevated
   Selvara super admin (owner decision 2026-12-30; lib/assistedReset.ts; SOD_MATRIX sections 3, 4 and 23). ws/people.ts files the request;
   admin.ts lists it and calls this. The database (0052 platform_reset_decide) holds the rule: elevated, a reason, nobody of the company, nobody
   there who could approve it, the person an active ordinary member, the requester still its admin. Read here first, for an answer that says what
   to do: everything that allowed the request (ws/flow.ts checks the same when the company decides). */
import type { AssistRequest, ResetAnswer } from "./platform";
import type { AuditRow, Deps } from "./types";
import { PLATFORM_STAFF } from "@/lib/assistedReset";
import { RECOVERY_NOT_SENT, SUPPORT_RECOVERS } from "@/lib/passwordRecovery";
import { requestDecidedText } from "@/lib/requestPath";
import { resetKeepsPasskeys, supportResets } from "./mfaReset";
import { recoveryEnds, recoveryMailBlock, recoveryRefusal, sendRecoveryLink } from "./passwordRecovery";
import { ASSIST_REFUSED } from "./platform";
import { quiet, tellNowYours, tellOnce, tellPeople } from "./platformNotices";
import { activeMembers, applyMfaReset, mailMfaReset, personOf, privileged } from "./ws/people";

export const RESET_OWN = "You belong to this company or to this request, so another platform super admin decides it.";
const REFUSED: Record<Exclude<ResetAnswer, "ok">, { code: number; error: string }> = { ...ASSIST_REFUSED, own: { code: 403, error: RESET_OWN },
  "has-approver": { code: 409, error: "The company has somebody else who can approve this now, so it decides it itself. Whoever asked is told to ask again and name an approver." },
  conflict: { code: 409, error: "The person or the requester has another role or access now. Reject this request." } };
const SEVERAL = "This person belongs to more than one company. Ask for it in MFA Resets instead.";

/** Why an approval cannot restore the person now, or null. Directory reads: before the decision's transaction (connGuard.ts). */
async function refusal(d: Deps, row: AssistRequest, userId: string, ip: string): Promise<string | null> {
  const system = { id: "", name: "System", role: "system", tenantId: row.tenantId, ip }; const members = await activeMembers(d, system);
  if (!members.some((m) => m.userId === userId)) return "This person is not an active member of the company.";
  if (!members.some((m) => m.userId === row.requestedBy && m.role === "admin")) return `${row.requester || "The requester"} is no longer an active admin of the company.`;
  if (await supportResets(d, userId)) return SEVERAL;
  if (privileged(await d.ws.tx(system, d.now(), (t) => personOf(d, t, userId, members), { readOnly: true }))) return "This person holds privileged access now, so two people of their company approve it.";
  const no = row.kind === "mfa-reset-member" ? null : await recoveryRefusal(d, userId, row.tenantId, false, ip); return no === SUPPORT_RECOVERS ? SEVERAL : no;
}

export async function decideReset(d: Deps, by: { id: string; ip: string }, row: AssistRequest, approve: boolean, why: string, entry: AuditRow): Promise<{ error: string; code: number } | { status: string; warning?: string }> {
  const userId = String(row.reset?.payload.personId ?? ""); if (row.reset?.own) return REFUSED.own;
  const recovery = row.kind !== "mfa-reset-member"; let passkeys = false; let ends: Awaited<ReturnType<typeof recoveryEnds>> = [null, null];
  if (approve && !(await d.dir.members(row.tenantId, "", "Active")).some((m) => (m.role === "admin" || m.role === "owner") && m.userId !== row.requestedBy && m.userId !== userId)) { // else the database answers has-approver
    const no = await refusal(d, row, userId, by.ip); if (no) return { code: 409, error: `${no} Reject this request.` };
    const mail = recovery ? recoveryMailBlock(d) : null; if (mail) return { code: 409, error: mail };
    passkeys = await resetKeepsPasskeys(d, userId); if (recovery) ends = await recoveryEnds(d, userId, row.tenantId);
  }
  // an MFA reset is made before the decision commits, as in ws/flow.ts: when it fails, the decision is undone too and can be made again
  const out = await d.plat.resetDecide(by.id, row.id, approve, why, d.now(), entry, async () => { if (!recovery) await applyMfaReset(d, userId, passkeys, PLATFORM_STAFF); });
  if (out === "has-approver") await tellNowYours(d, row);
  if (out !== "ok") return REFUSED[out];
  const answer: { status: string; warning?: string } = { status: approve ? "Approved" : "Rejected" };
  if (approve && !recovery) await mailMfaReset(d, row.tenantId, userId, PLATFORM_STAFF).catch(() => undefined); // never fails the committed decision
  if (approve && recovery && !(await sendRecoveryLink(d, { userId, tenantId: row.tenantId, requestId: row.id, platform: false, ends }, PLATFORM_STAFF).catch(() => false))) answer.warning = `${RECOVERY_NOT_SENT}.`;
  await quiet("reset outcome", async () => {
    if (!(await d.dir.admins(row.tenantId, "")).includes(row.requestedBy) || !(await tellOnce(d, `${row.id}:decided`))) return;
    await tellPeople(d, [row.requestedBy], { tenantId: row.tenantId, link: "/ws/people", text: requestDecidedText(PLATFORM_STAFF, row.title, approve ? "approved" : "rejected", why) });
  });
  return answer;
}
