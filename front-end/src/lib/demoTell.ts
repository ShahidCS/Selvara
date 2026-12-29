/* The demonstration's notices about a record or a request, by the server's rule (server/ws/common.ts tellAboutRecord, tellAbout): each person
   once, with the page when their role opens its module, else My Work, and not at all when it opens neither; never the person acting
   (`ranOut`: nobody acted) and nobody whose access is suspended. */
import { approvals, type Approval } from "./approvals";
import { DATA } from "./data";
import { notifyDemo } from "./demoNotices";
import { API_ON, ROLES, modAllowed } from "./rbac";
import { OWN_EXPIRY, approverGoneText, requestDecidedText, requestExpiredText, requestHome, requestPath, reviewerGoneText } from "./requestPath";
import { vendorManageBlock } from "./rulesWs";
import { baseRole, getActor, isSamePerson } from "./sod";
import { vendorAskedText } from "./workItems";

const personaRole = (name: string) => ROLES.find((r) => r.tenant && isSamePerson(r.person, name))?.id ?? "";
/** The page for a persona by name: `path` when their role opens the module. */
export function demoLink(name: string, mod: string | undefined, path: string): string | null {
  const role = personaRole(name);
  return mod && modAllowed(role, "ws", mod) ? path : modAllowed(role, "ws", "work") ? "/ws/work" : null;
}
export function tellDemo(names: readonly (string | null | undefined)[], mod: string | undefined, path: string, text: string, ranOut = false): void {
  const who: string[] = []; for (const n of names) if (n && !who.some((x) => isSamePerson(x, n))) who.push(n);
  for (const n of who) {
    if ((!ranOut && isSamePerson(n, getActor().name)) || DATA.people.some((p: { name: string; suspended?: boolean }) => p.suspended && isSamePerson(p.name, n))) continue;
    const link = demoLink(n, mod, path); if (link || !personaRole(n)) notifyDemo(n, text, link);
  }
}
const tellAsker = (a: Approval, text: string, ranOut: boolean) => { const mod = requestHome(a.kind); tellDemo([a.requestedBy], mod, a.kind === "evidence.delete" && a.status === "Approved" ? "/ws/evidence" : requestPath(a.kind, mod ?? "work", a.subject, a.payload), text, ranOut); };
/** The person who asked, when their request was decided. A policy review tells its people in the policy's own words. */
export const tellDecided = (a: Approval, reason: string): void => { if (a.domain === "ws" && a.kind !== "policy.approve" && a.kind !== "risk.board-evidence" && (a.status === "Approved" || a.status === "Rejected")) tellAsker(a, requestDecidedText(getActor().name, a.title, a.status === "Approved" ? "approved" : "rejected", reason), false); };
/** Whoever has to name another approver, when the one a waiting request names has left (server/ws/namedApprover.ts tellApproverGone). */
export function tellApproverLeft(name: string): void {
  for (const a of approvals.get().list) {
    if (a.status !== "Pending" || a.domain !== "ws" || !isSamePerson(a.payload.approver, name)) continue;
    const mod = requestHome(a.kind); const policy = a.kind === "policy.approve"; const owner = policy ? DATA.policies.find((p: { id: string }) => p.id === String(a.payload.policyId ?? a.subject ?? ""))?.owner : null;
    tellDemo([owner, a.requestedBy], mod, requestPath(a.kind, mod ?? "work", a.subject, a.payload), policy ? reviewerGoneText(name, a.title) : approverGoneText(name, a.title));
  }
}
/** Whoever may decide a new vendor request. */
export const tellVendorAsked = (q: { id: string; name: string; crit: string }): void => tellDemo(ROLES.filter((r) => r.tenant && !vendorManageBlock(baseRole(r.id))).map((r) => r.person), "vendors", "/ws/vendors", vendorAskedText(getActor().name, q));
/** The person who asked, when nobody decided in time (the kinds with a sweep of their own say it there). A request that was already over when
 *  the page opened is not announced. */
if (!API_ON) {
  const waiting = new Set<string>();
  const look = () => { for (const a of approvals.get().list) if (a.status === "Pending") waiting.add(a.id); else if (waiting.delete(a.id) && a.status === "Expired" && a.domain === "ws" && !OWN_EXPIRY.test(a.kind)) tellAsker(a, requestExpiredText(a.title), true); };
  look(); approvals.subscribe(look);
}
