/* View and Download of attachments (WS2, phase 1b), shared by the server and the browser. The server is the control: it applies these rules
   (server/files/) together with each surface's record-level checks (auditor engagement scope, Trust Center grants and NDA, the vendor
   portal's own session) and reports to the browser, per file, what the person may do. The browser uses the same table only to show or
   hide its buttons; it never decides anything on its own.

   - View: an inline preview in Selvara's viewer (PDF drawn by PDF.js, pictures, the text of an email, CSV or TXT). Anyone who can read the
     parent record AND could download the file before (owner's rule: a preview never reaches anyone who could not already download it).
   - Download: the file's bytes as an attachment. Each surface's rule is the one that issued download links before this phase.
   Both rules give the same people on every surface but one: a risk analyst views a vendor's files and does not download them (BP-027).
   They are kept apart so the owner can narrow one of them (for example view-only
   documents under NDA) without touching the other (docs/security/SOD_MATRIX.md, "Attachments: view and download"). */
import type { Duty } from "./duties";

export type FileSurface = "evidence" | "kb" | "trust" | "vendor-q" | "evidence-request" | "trust-public" | "vendor-portal";
/** The member surfaces served by GET /api/files/<surface>/<record>/<file>/<as>. */
export const WS_FILE_SURFACES: readonly FileSurface[] = ["evidence", "kb", "trust", "vendor-q", "evidence-request"];
export type FileUse = "view" | "download";
/** What a request asks for: the bytes inline for the viewer (PDF, pictures), the bytes as an attachment, or a JSON preview (email, CSV, TXT). */
export type FileAs = "view" | "download" | "preview";
export const FILE_AS: readonly FileAs[] = ["view", "download", "preview"];
export const useOf = (as: FileAs): FileUse => (as === "download" ? "download" : "view");

/** Company roles with each right on a member surface, before the record-level checks. Deny by default: a role not listed is refused. */
const ROLE_RULES: Record<"evidence" | "kb" | "trust" | "vendor-q" | "evidence-request", Record<FileUse, readonly string[]>> = {
  // the Evidence module (admins, owners, risk analysts, and external auditors for evidence shared with their live engagement); GAP-013: a risk
  // analyst reviews evidence, so they open its files as an owner does
  evidence: { view: ["admin", "owner", "analyst", "auditor"], download: ["admin", "owner", "analyst", "auditor"] },
  // knowledge-base documents: the people who work on questionnaires (questionnaireWorkBlock)
  kb: { view: ["admin", "owner", "employee"], download: ["admin", "owner", "employee"] },
  // Trust Center documents: administration sees every document; Viewer and Vendor members only what the page shows them (public, or granted
  // to them with the NDA accepted)
  trust: { view: ["admin", "owner", "vendor", "viewer"], download: ["admin", "owner", "vendor", "viewer"] },
  // files a vendor attached in the standalone portal: admins and owners; a risk analyst who assesses the vendor opens them in the viewer only
  // (BP-027, owner decision 2026-12-25)
  "vendor-q": { view: ["admin", "owner", "analyst"], download: ["admin", "owner"] },
  // WS4: the files of an evidence request (drafts and submissions): the Evidence library (admins, owners) every file; the request's assignee
  // (an analyst or employee too) only the files they uploaded themselves; phase 4c: an external auditor only the files submitted for a
  // request they made, while it is in their live engagement scope (the record-level check, server/ws/evidenceRequests.ts)
  "evidence-request": { view: ["admin", "owner", "analyst", "employee", "auditor"], download: ["admin", "owner", "analyst", "employee", "auditor"] },
};
export const FILE_REFUSED = "You do not have permission to open this file.";
/** Null when the company role may use the file this way on that surface (the record-level checks still apply), otherwise why not. */
export function fileUseBlock(surface: FileSurface, role: string, use: FileUse): string | null {
  const rule = (ROLE_RULES as Record<string, Record<FileUse, readonly string[]>>)[surface];
  return rule && rule[use].includes(role) ? null : FILE_REFUSED;
}
/** What a duty in force adds on a surface its holder's role gives no right on: an Internal Auditor views evidence files (owner decision
 *  2026-12-29), in the viewer only, stamped with their name, each view recorded. Never a download, and never another surface. */
const DUTY_VIEWS: Partial<Record<FileSurface, readonly Duty[]>> = { evidence: ["internal_auditor"] };
/** Whether this person views the surface's files by duty: their role itself may not. */
export const viewsByDuty = (surface: FileSurface, role: string, duties: readonly Duty[]): boolean => !!fileUseBlock(surface, role, "view") && !!DUTY_VIEWS[surface]?.some((x) => duties.includes(x));
export const DUTY_VIEW_ONLY = "You can view this file, but not download it.";
/** The rights reported with each file (a hint for the browser). */
export const fileCan = (surface: FileSurface, role: string, duties: readonly Duty[] = []) => ({ view: !fileUseBlock(surface, role, "view") || viewsByDuty(surface, role, duties), download: !fileUseBlock(surface, role, "download") });
export interface FileCan { view: boolean; download: boolean }

/** Who may do what, in words, for the documents and the access matrix (the order of the surfaces in SOD_MATRIX.md). */
export const FILE_MATRIX: Readonly<Record<FileSurface, { label: string; view: string; download: string }>> = {
  evidence: { label: "Evidence attachments", view: "Company Admin, Owner, Risk Analyst; External Auditor for evidence shared with their live engagement; an Internal Auditor whose role does not open Evidence, stamped with their name", download: "The same people, but never by the Internal Auditor duty" },
  kb: { label: "Knowledge-base documents", view: "Company Admin, Owner, Member", download: "The same people" },
  trust: { label: "Trust Center documents (members)", view: "Company Admin, Owner: every document. Viewer and Vendor members: public documents, and documents under NDA granted to them once they accepted the NDA", download: "The same people" },
  "vendor-q": { label: "Vendor portal evidence (company side)", view: "Company Admin, Owner, Risk Analyst", download: "Company Admin, Owner" },
  "evidence-request": { label: "Evidence request files", view: "Company Admin, Owner: every file of a request; the assignee (any role with My Work): only the files they uploaded themselves, while the request is assigned to them; External Auditor: the files submitted for a request they made, while its control or requirement is in their live engagement scope", download: "The same people" },
  "trust-public": { label: "Public Trust Center documents", view: "Anyone for public documents; a verified visitor for documents under NDA granted to them, after accepting the NDA (60 opens an hour per network address, 1,000 per company)", download: "The same people, under the same limits" },
  "vendor-portal": { label: "Vendor portal evidence (vendor contact)", view: "The invited vendor contact, signed in with the second step, for the files currently attached to their own questionnaire while its link is live", download: "The same person" },
};

/* ---- previews ---- */
export type PreviewKind = "pdf" | "image" | "email" | "csv" | "text" | "none";
const KIND: Record<string, PreviewKind> = { pdf: "pdf", png: "image", jpg: "image", jpeg: "image", eml: "email", msg: "email", csv: "csv", txt: "text" };
/** The lower-case extension of a stored file name ("" when it has none). */
export const extOfName = (name: string) => { const m = /\.([a-z0-9]{1,5})$/i.exec(name || ""); return m ? m[1].toLowerCase() : ""; };
/** How a file is previewed: "none" for Office documents and anything else (owner decision D4: download only, no conversion). */
export const previewKind = (name: string): PreviewKind => KIND[extOfName(name)] ?? "none";
/** The kinds whose bytes are served inline (as=view); the others are previewed as JSON built on the server (as=preview). */
export const BYTES_KINDS: ReadonlySet<PreviewKind> = new Set(["pdf", "image"]);
export const JSON_KINDS: ReadonlySet<PreviewKind> = new Set(["email", "csv", "text"]);
/** How a file whose name is not shown is offered: the type of what is served, as an extension, and whether View and Download work.
 *  `stamped`: the copy is stamped for the person (a picture is then served as a PDF, and nothing is previewed as text); `stampedOnly`: a type
 *  that cannot be stamped is not served at all. */
export function servedAs(name: string, o: { stamped?: boolean; viewOnly?: boolean; stampedOnly?: boolean } = {}): { type: string; can: FileCan } {
  const kind = previewKind(name); const refused = !!o.stampedOnly && !BYTES_KINDS.has(kind);
  return { type: o.stamped && kind === "image" ? "pdf" : extOfName(name), can: { view: o.stamped ? BYTES_KINDS.has(kind) : kind !== "none", download: !o.viewOnly && !refused } };
}
export const PREVIEW_UNAVAILABLE = "Preview isn't available for this file type. Download it to open it.";
/** The file could not be read or drawn, for somebody who may only view it. */
export const UNREADABLE_VIEW_ONLY = "This file could not be shown, and you cannot download it. Ask the person who uploaded it to add it again, as a PDF if they can.";
export const PREVIEW_UNAVAILABLE_VIEW_ONLY = "Preview isn't available for this file type, and you cannot download it. Ask the person who uploaded it to show it to you or to add a PDF of it.";
/** Limits of a JSON preview (the file itself is at most 4 MB). */
export const PREVIEW_LIMITS = { TEXT_CHARS: 200_000, EMAIL_BODY_CHARS: 100_000, HEADER_CHARS: 500, ADDRESS_CHARS: 2_000, ATTACHMENTS: 100, CSV_ROWS: 500, CSV_COLS: 50 } as const;

/** A JSON preview as the server sends it. Every string is plain text: the browser shows it as text (never as HTML). */
export type FilePreview = { /** the line that names the person it was opened for, when the file is stamped */ stamp?: string } & (
  | { kind: "text" | "csv"; name: string; content: { text: string; truncated: boolean } }
  | { kind: "email"; name: string; content: { headers: { from: string; to: string; cc: string; date: string; subject: string }; body: string; bodyFrom: "text" | "html" | "none"; truncated: boolean; attachments: { name: string; size: number }[] } });
