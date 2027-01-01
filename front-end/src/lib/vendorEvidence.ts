/* Evidence on a vendor's answers, for the server, the vendor portal and the company's view. A "Yes" on a required question needs a file, and so
   does a "Yes" that was reopened for a clarification (a new one). While the company cannot accept files, a comment stands in for the file, and
   the company sees "Evidence not attached". A file is never accepted without its check. */
export interface EvidenceAnswer { answer?: string; comment?: string; file?: unknown }
/** Whether a "Yes" that needs evidence has what it needs now. `files`: the company can accept files. */
export const hasEvidence = (a: EvidenceAnswer | undefined, files: boolean, file: boolean = !!a?.file) => file || (!files && !!a?.comment?.trim());
export const NO_FILES = "Files cannot be added at the moment. For a \"Yes\" that needs evidence, describe the evidence in the comment. Your customer sees that no file is attached and may ask for it later.";
/** How the company sees an answer sent without the file it needs: `earlier` when a file of an earlier version is still there. */
export const evidenceGap = (earlier: boolean) => (earlier ? "New evidence not attached" : "Evidence not attached");
/** What is still missing, for the page and for the refusal of a submission. */
export const evidenceMissing = (n: number, files: boolean) => files ? `${n} "Yes" answer${n === 1 ? "" : "s"} on required items still need${n === 1 ? "s" : ""} evidence attached.`
  : `${n} "Yes" answer${n === 1 ? "" : "s"} on required items still need${n === 1 ? "s" : ""} a comment that describes the evidence.`;
export const clarificationMissing = (files: boolean) => (files ? 'Add a new clarification for each reopened answer, and new evidence for any "Yes".' : "Add a new clarification for each reopened answer.");
