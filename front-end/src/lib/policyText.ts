/* Owner decision 2026-12-29: a policy needs written text before it is submitted, approved or published, as an emergency change too. Any written
   text is enough; an attached or linked document alone is not. A draft can be saved without text. Shared by the server (server/ws/policies.ts)
   and the demonstration build. Pure. */

const LINK = /\b(?:https?:\/\/|www\.)\S+/gi;
/** The policy says something in words: a letter or a number is left when its links are taken out. */
export const hasPolicyText = (body: unknown): boolean => /[\p{L}\p{N}]/u.test(String(body ?? "").replace(LINK, " "));

export const NO_TEXT_SUBMIT = "Write the policy text before you submit it. An attached or linked document alone is not enough.";
export const NO_TEXT_EMERGENCY = "Write the policy text before you publish it. An attached or linked document alone is not enough.";
export const NO_TEXT_APPROVE = "This version has no written text, so it cannot be approved. Send it back: its owner writes the text and submits it again.";
export const NO_TEXT_PUBLISH = "This version has no written text, so it cannot be published. It is back in draft: its owner writes the text and submits it again.";
/** `why` when the version has no written text (null: it has, or there is no version, which the other rules refuse). */
export const policyTextBlock = (v: { body?: string } | null | undefined, why: string): string | null => (v && !hasPolicyText(v.body) ? why : null);

/** What an approval leaves on a version, taken off when the version returns to draft for its owner. */
export const APPROVAL_FIELDS = ["approver", "approverId", "approverRole", "approvedBy", "approvedById", "approvedOnBehalfOf", "approvedAt", "approvalReason", "approvedHash", "effective", "requestId"] as const;
