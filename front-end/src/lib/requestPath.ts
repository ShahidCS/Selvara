/* Where a workspace four-eyes request opens (WS9): its record's page when it has one, else its module's screen. One table for My Work, for the
   notices about a request (server/ws/common.ts tellRequester) and for the demonstration. */
import { FOUR_EYES_DECIDED_IN, POLICY_WINDOW_KIND, fourEyesPath } from "./rulesWs";
import { vendorPath } from "./vendorNotices";
import { CRITICAL_APPROVERS_KIND } from "./vendorPolicy";

/** The module of the kinds FOUR_EYES_DECIDED_IN does not list, by how they start; the first that fits. */
const HOME: readonly (readonly [string, string])[] = [
  ["vendor.", "vendors"], ["trust.", "trust"], ["q.", "questionnaires"], ["ai.enable", "assistant"], ["ai.mask", "assistant"], ["assistant.", "assistant"], ["ai.", "ai"],
  ["api.", "api"], ["integration.", "integrations"], ["ropa.", "auditlog"], ["policy.approve", "policies"], ["policy.window", "team"], ["export.", "team"], ["scim.", "team"], ["team-", "team"],
];
/** The module a request of this kind is raised and decided in; undefined for a kind the workspace does not know. */
export const requestHome = (kind: string): string | undefined => (Object.hasOwn(FOUR_EYES_DECIDED_IN, kind) ? FOUR_EYES_DECIDED_IN[kind] : HOME.find(([p]) => kind.startsWith(p))?.[1]);
/** The tabs of Team & Rules where a company admin decides a Team request, and what the identity provider asks for. */
export const TEAM_REQUESTS = "/ws/team/requests", TEAM_SCIM = "/ws/team/scim";
export function requestPath(kind: string, mod: string, subject: string | null | undefined, payload: Record<string, unknown> | undefined): string {
  if (kind === POLICY_WINDOW_KIND) return "/ws/team/policies"; // a longer policy approval window: Team & Rules › Policy approvals
  if (kind === CRITICAL_APPROVERS_KIND) return "/ws/team/vendors"; // the number of people a Critical vendor takes: Team & Rules › Vendor rules
  if (kind.startsWith("team-")) return TEAM_REQUESTS;
  if (kind.startsWith("scim.")) return TEAM_SCIM; // decided on Team & Rules › Provisioning
  if (kind.startsWith("export.")) return "/ws/team/exports"; // decided on Team & Rules › Export permissions (phase 3c-1c)
  if (kind === "policy.approve" && subject) return `/ws/policies/${subject}`;
  if (mod === "vendors" && typeof payload?.vendorId === "string") return vendorPath(payload.vendorId);
  return fourEyesPath(kind, mod, subject, payload);
}
/** Kinds whose own sweep tells the people concerned in its own words: policy reviews and emergency changes (server/ws/policies.ts), risk acceptances (risk.ts) and access (access.ts). */
export const OWN_EXPIRY = /^(policy\.(approve|emergency)|risk\.(board-evidence|owner-acceptance|acceptance\..*)|access-request)$/;
/** The company admins who may decide a Team request, when it is made. */
export const teamAskedText = (by: string, title: string): string => `${by} asked to ${title.charAt(0).toLowerCase()}${title.slice(1, 200)}. Another company admin decides it in Team & Rules.`;
/** The person who asked, when nobody decided in time. */
export const requestExpiredText = (title: string): string => `Nobody decided "${title.slice(0, 160)}" in time, so it expired. Ask again if it is still needed.`;
/** The person who asked, when it was decided (a rejection with its reason). */
export const requestDecidedText = (by: string, title: string, outcome: "approved" | "rejected", reason = ""): string => `${by} ${outcome} "${title.slice(0, 120)}"${outcome === "rejected" && reason ? `: ${reason.slice(0, 140)}` : "."}`;
/** Whoever collected evidence that was rejected. */
export const evidenceRejectedText = (by: string, e: { id: string; name: string }, note: string): string => `${by} rejected evidence ${e.id} ${e.name.slice(0, 60)}: ${note.slice(0, 120)}. Add a new version, then ask for a review again.`;
/** Whoever started a request to approve a vendor that a colleague then blocked. */
export const vendorBlockedText = (by: string, vendor: string, reason: string): string => `${by} blocked vendor ${vendor.slice(0, 80)}, so your request to approve it was withdrawn: ${reason.slice(0, 120)}`;
/** A request only a company admin decides, in a company with no other active one. */
export const NO_OTHER_ADMIN = "No other company admin can approve this. Resume or invite one in Team & Rules first.";
/** The same for a change to the workspace's configuration that an owner may decide too, and for one about an agent or an AI system, which the
 *  agent's creator or the system's owner never decides. */
export const NO_OTHER_ADMIN_OR_OWNER = "No other company admin or owner can approve this. Resume or invite one in Team & Rules first.";
export const NO_AGENT_DECIDER = "Nobody else could approve this: it needs an admin or owner other than you and the person who created the agent. Resume or invite one in Team & Rules first.";
export const NO_AI_DECIDER = "Nobody else could approve this: it needs an admin or owner other than you and the owner of the AI system. Resume or invite one in Team & Rules first.";
/** The person who asked, when the approver it names can no longer decide it. */
export const approverGoneText = (name: string, title: string): string => `${name} can no longer decide "${title.slice(0, 120)}". Withdraw it and ask again, naming someone else.`;
/** A policy version's review: its owner names another approver on its page. */
export const reviewerGoneText = (name: string, title: string): string => `${name} can no longer decide "${title.slice(0, 120)}". The policy's owner names another approver on the policy's page.`;
/** On the Regulated plan, when the last active member who holds a duty that alone decides has lost it. */
export const lastDutyText = (duty: string): string => `Nobody active holds the ${duty} duty now, so on the Regulated plan the requests it decides wait until they expire. Give a colleague the duty in Team & Rules › Duties.`;
/** Access that needed a second approver who did not decide in time: who asked, and who gave the first approval. */
export const accessExpiredText = (q: { id: string; system: string; level: string }): string => `Access request ${q.id} (${q.system.slice(0, 80)}, ${q.level}) expired: no second approver decided it in time. Make the request again if the access is still needed.`;
/** Whoever asked for access, when it was decided (`denied`: why it was refused). */
export const accessDecidedText = (q: { id: string; system: string; level: string }, denied?: string): string =>
  `Your access request ${q.id} (${q.system}, ${q.level}) ${denied === undefined ? "was approved. The system's administrators complete it." : `was denied: ${denied}`}`;
/** An exception nobody but its requester and the control's owner could decide. */
export const NO_EXCEPTION_DECIDER = "Nobody else could decide this exception: it needs an admin or owner other than you and the control's owner. Resume or invite one in Team & Rules first.";
/** A risk import that changes risks. */
export const RISK_NO_REGISTER_ADMIN = "This file changes risks, and nobody else in your company can approve that. Ask an admin to invite a second admin in Team & Rules.";
/** The same for the closure of an issue, a questionnaire to a customer and what the Trust Center shows without an access request. */
export const NO_CLOSURE_VERIFIER = "Nobody else could verify this closure: it needs an admin, owner or risk analyst other than you and the issue's owner. Resume or invite one in Team & Rules first.";
export const NO_SEND_REVIEWER = "Nobody could review this questionnaire: it needs an admin or owner who did not write or edit it. Resume or invite one in Team & Rules first.";
export const NO_PUBLISH_APPROVER = "Nobody could approve this: it needs an active admin or owner other than you and whoever edited it. Resume or invite one in Team & Rules first.";
/** Whoever submitted a policy version, and the policy's owner. */
export const policyApprovedText = (by: string, id: string, v: { name: string; ver: string }): string => `${by} approved policy ${id} ${v.name.slice(0, 80)} v${v.ver}. It is not in force until it is published.`;
export const policyPublishedText = (by: string, id: string, v: { name: string; ver: string }): string => `${by} published policy ${id} ${v.name.slice(0, 80)} v${v.ver}.`;
/** Whoever published an emergency change of a policy, and the policy's owner, when a second person decided it (a rejection with its reason; the
 *  policy's page and change log say which version is in force). */
export const emergencyDecidedText = (by: string, p: { id: string; name: string }, x: { id: string; ver: string }, rejected?: string): string =>
  `${by} ${rejected === undefined ? "approved" : "rejected"} emergency change ${x.id} (v${x.ver}) of policy ${p.id} ${p.name.slice(0, 60)}${rejected === undefined ? "." : `: ${rejected.trim().slice(0, 100).replace(/[.\s]+$/, "")}. Open it to see which version is in force.`}`;
/** The same people, when nobody decided it by its deadline. */
export const emergencyLapsedText = (p: { id: string; name: string }, what: string): string => `${what} (policy ${p.id} ${p.name.slice(0, 60)}).`;
