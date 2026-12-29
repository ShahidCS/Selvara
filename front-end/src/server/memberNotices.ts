/* Server-only. The in-app notice to a member when their own role changed or their access was resumed (lib/memberNotices.ts; SOD_MATRIX.md
   section 10): once for each change, whichever way it was made (a company admin, a second admin's approval, Selvara staff, SCIM), without a
   name or a reason, and never by email. Called once the change has committed; a failure is logged and never fails it. */
import { randomId } from "./crypto";
import { logFailure } from "./errors";
import type { Deps } from "./types";
import { resumedText, roleChangedText } from "@/lib/memberNotices";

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
