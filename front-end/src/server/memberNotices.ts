/* Server-only. The in-app notice to a member when their own role or duties changed or their access was resumed (lib/memberNotices.ts;
   SOD_MATRIX.md section 10): once for each change, whichever way it was made (a company admin, a second admin's approval, Selvara staff,
   SCIM), without a reason, and never by email. Only a duty that one admin gives or takes away on their own names that admin. Called once the change has committed; a failure is logged and never fails it. */
import { randomId } from "./crypto";
import { logFailure } from "./errors";
import type { Deps } from "./types";
import { dutyDoes } from "@/lib/dutyEffect";
import { dutiesOf, type Duty } from "@/lib/duties";
import { effectiveAll } from "@/lib/governance";
import { dutyGivenText, dutyTakenText, resumedText, roleChangedText } from "@/lib/memberNotices";
import { modAllowed } from "./ws/common";

const tell = async (d: Deps, tenantId: string, userId: string, text: (company: string) => string) => {
  try { await d.store.insertNotice({ id: randomId(9), userId, at: d.now(), tenantId, text: text((await d.dir.joinPolicy(tenantId)).company) }); }
  catch (e) { logFailure("member notice", e); }
};
export const tellRoleChanged = (d: Deps, tenantId: string, x: { userId: string; from: string; to: string }) => tell(d, tenantId, x.userId, (c) => roleChangedText(c, x.from, x.to));
/** The same when Selvara staff decided the change: the request, read as the admin who made it, names the person. */
export async function tellAssistedRole(d: Deps, tenantId: string, id: string, askedBy: string): Promise<void> {
  const p = (await d.dir.approvals(tenantId, askedBy).catch((e) => { logFailure("member notice", e); return []; })).find((x) => x.id === id)?.payload;
  if (p) await tellRoleChanged(d, tenantId, { userId: String(p.userId), from: String(p.from), to: String(p.to) });
}
export const tellResumed = (d: Deps, tenantId: string, userId: string) => tell(d, tenantId, userId, resumedText);
/** Duties the member holds now or no longer holds, each on its own: `by`, the admin who changed it without a second person. */
export async function tellDuties(d: Deps, tenantId: string, x: { userId: string; added?: readonly Duty[]; removed?: readonly Duty[]; by?: string }): Promise<void> {
  try {
    const f = x.added?.length ? await d.dir.dutyFacts(tenantId, x.userId) : null; const g = f ? await d.dir.governanceOf(tenantId, "") : null;
    const tier = g?.platform.tier ?? "standard";
    const does = (duty: Duty) => !f || !g || dutyDoes({ role: f.role, tier, effective: dutiesOf(f.role, f.duties, tier).effective, settings: effectiveAll(g.platform, g.company), opens: (m) => modAllowed(f.role, m) }, duty);
    for (const duty of x.added ?? []) await tell(d, tenantId, x.userId, (c) => dutyGivenText(c, duty, { by: x.by, recorded: !does(duty) }));
    for (const duty of x.removed ?? []) await tell(d, tenantId, x.userId, (c) => dutyTakenText(c, duty, x.by));
  } catch (e) { logFailure("member notice", e); }
}
