/* WS6: a policy version is read before it is acknowledged or decided (owner brief; SOD_MATRIX section 5). The rules and texts shared by the
   server (the control: front-end/src/server/ws/policyReading.ts) and the demonstration build (the same rules on in-browser data). The scroll
   gate in the viewer (components/kit/PolicyViewer.tsx) is only the experience on top: the server refuses an acknowledgement or a decision
   unless it served that exact version (its label and content hash) to that person.
   - Content hash: SHA-256 of `policyContentText(name, body)`. The version label, dates and people are metadata, not content.
   - Acknowledgement: one record per person and version (label and hash), never overwritten; a new published version starts a new set.
   - Remarks and concerns: visible to the person who wrote them and the policy's owner, kept with the version they were written on.
   - Decisions (approve, reject, request changes, publish, save and decide later) name the hash too; an approval names the hash it approved and
     stops counting if the content changes. So does the retrospective approval or rejection of an emergency change, on the emergency version. */

/** The text whose SHA-256 is a version's content hash: its name and its body, exactly as stored. */
export const policyContentText = (name: unknown, body: unknown): string =>
  `selvara.policy.content.v1\n${JSON.stringify([String(name ?? ""), String(body ?? "")])}`;
export const HASH_RE = /^[0-9a-f]{64}$/;

/** A rejection's reason: at least this many characters (owner brief). */
export const REJECT_MIN = 15;
/** Request changes: the comment, at least this many characters (the existing return-to-draft rule). */
export const CHANGES_MIN = 10;
/** A concern: the text, at least this many characters. A remark: some text. Both at most NOTE_MAX. */
export const CONCERN_MIN = 10;
export const REMARK_MIN = 1;
export const NOTE_MAX = 2000;
/** The retrospective decision on an emergency change: its reason is the four-eyes engine's (lib/rules.ts reasonBlock), at most this long. */
export const EXCEPTION_REASON_MAX = 300;

export const NOT_READ = "Open and read this version of the policy first: it was not shown to you, so nothing was recorded.";
export const STALE_READ = "This policy changed since you opened it. Read the current version, then try again.";
export const STAFF_REJECT = "Staff cannot reject a published policy. Raise a concern with its owner instead.";
export const BINDING_BROKEN = "The policy text changed after it was approved, so that approval no longer counts. It is back in review: read it again and decide.";

/** Where a person stands with the live version of a policy. */
export type AckStatus = "Acknowledged" | "Concern raised" | "Not acknowledged";
export type FeedbackType = "remark" | "concern";
/** One message of a remark's or concern's thread: the writer (by name), whether they are the policy's owner, the server's time. */
export interface FeedbackMsg { at: string; by: string; byOwner: boolean; text: string }
/** A remark or a concern on one version of a policy, with its thread. `status`: Open (waiting for the owner) or Answered. */
export interface PolicyFeedback {
  id: string; type: FeedbackType; policyId: string; policyName: string; ver: string; hash: string;
  by: string; at: string; text: string; status: "Open" | "Answered"; thread: FeedbackMsg[];
  /** set for the policy's owner: they may answer */ canRespond?: boolean;
}
/** The label a person sees for a remark or a concern. */
export function feedbackLabel(f: Pick<PolicyFeedback, "type" | "status">): string {
  if (f.status === "Answered") return "Owner responded";
  return f.type === "concern" ? "Concern raised" : "Sent to owner";
}
/** Acknowledged wins; an open or answered concern on this version, without an acknowledgement, is "Concern raised". */
export function ackStatusOf(acknowledged: boolean, concernOnVersion: boolean): AckStatus {
  return acknowledged ? "Acknowledged" : concernOnVersion ? "Concern raised" : "Not acknowledged";
}

/** What the server sends when it serves a version for reading or for a decision (and records that it did). */
export interface PolicyReading {
  mode: "read" | "review";
  id: string; name: string; ver: string; hash: string; body: string; owner: string;
  /** the version's state: Published (reading), In review or Approved (a decision) */ status: string;
  approvedBy?: string; approvedOnBehalfOf?: string; approvedAt?: string; publishedAt?: string; effective?: string; emergency?: boolean;
  approver?: string; submittedAt?: string;
  /** review: the version before it, for the changes */ previous?: { ver: string; name: string; body: string } | null;
  /** read: the person's acknowledgement of this version, and where they stand */ ack?: { at: string } | null; ackStatus?: AckStatus;
  /** the person's own remarks and concerns on this policy (every version), newest first */ feedback: PolicyFeedback[];
  /** review: the person's private draft remarks (Save and decide later); `stale` when the text changed since */ draft?: { remarks: string; at: string; stale: boolean } | null;
  /** review: whether the person decides as the named approver, and for whom by delegation */ actsAsApprover?: boolean; onBehalfOf?: string | null;
  /** review, while an emergency change of the policy is undecided (lib/policyEmergency.ts): why the named approver or the person cannot approve this
   *  version, though they may still send it back; or that they may, because nobody else could */ approveWhy?: string; nextNote?: string;
  /** review: an approved version whose text no longer matches what was approved (publishing returns it to review) */ bindingBroken?: boolean;
  /** review of an emergency change for its retrospective decision: the exception it was published under (`actsAsApprover`: the person may
   *  decide it, as a different admin or owner) */ exception?: { id: string; by: string; at: string; reason: string; dueBy: string } | null;
  /** when the server recorded that it served this version to the person */ viewedAt: string;
}

/** Reject: the same people as approve (the named approver or their live delegate, never an editor or the owner), a reason of REJECT_MIN. */
export function policyRejectBlock(p: { role: string; workStatus: string | null; approver: string | null; isEditor: boolean; actsAsApprover: boolean; published: boolean }): string | null {
  if (p.role !== "admin" && p.role !== "owner") return p.published ? STAFF_REJECT : "Not permitted: rejecting a policy version requires admin or owner.";
  if (p.workStatus !== "In review") return "Only a version in review can be rejected.";
  return (p.approver ? null : "No approver has been named yet.")
    || (p.isEditor ? "Segregation of duties: the author or a last editor cannot decide on their own policy." : null)
    || (p.actsAsApprover ? null : `Only the named approver (${p.approver}) can do this.`);
}
/** A trimmed text of `min` to NOTE_MAX characters, or the message. */
export function noteBlock(v: unknown, min: number, what: string): string | null {
  const s = String(v ?? "").trim();
  if (s.length < min) return min <= 1 ? `${what} is required.` : `${what} of at least ${min} characters is required.`;
  return s.length > NOTE_MAX ? `${what} can be at most ${NOTE_MAX} characters.` : null;
}

/** Whether a scroll box has been read to its end (a box that does not scroll counts as read once it is laid out). */
export const scrolledToEnd = (el: { scrollTop: number; scrollHeight: number; clientHeight: number }, slack = 4): boolean =>
  el.scrollHeight - el.scrollTop - el.clientHeight <= slack;
