# Evidence module checklist

> **Wave B update.** Evidence is now a register (`/ws/evidence`, a data table with review tabs) and an item is a page (`/ws/evidence/:id`). Add and edit are form pages (`/ws/evidence/new`, `/ws/evidence/:id/edit`). Wherever this checklist says "list", "preview" or "modal form", read "the register", "the evidence page" or "the form page". Accept, reject, deletion request and decision, attach file and new version remain dialogs.

Source: `Assurance-GRC-Portal.html` lines 2217-2251. React: `src/features/evidence/EvidenceModule.tsx`, `evidence/{EvidencePreview,EvidenceForms}.tsx`, `src/features/evidence/services/evidence.ts`.
No seed data extraction was needed (`DATA.evidence` already exists).

| source feature | source lines | React file/component | status | notes |
|---|---|---|---|---|
| evInit defaults (ver, attachments from name+type ext, history) | 2218 | `features/evidence/services/evidence.evInit`, called on render | done | random attachment size is demo-only |
| Selected id state EVSEL | 2219 | `useModState("evidence.sel")` | done | persists across navigation; ignored when the record no longer exists |
| Split layout: list card + preview card, count tag | 2221 | `EvidenceModule` | done | |
| "Add evidence" page action | 2222 | `EvidenceModule` | done | |
| List rows (name, `type, vN, updated`), selected highlight | 2224 | `EvidenceModule` | done | rows keyboard-operable (`activate`) |
| Empty preview "Select evidence" | 2221 | `EmptyPreview` | done | |
| Preview: header, Active chip, Edit, Delete | 2227 | `EvidencePreview` | done | |
| Preview: meta grid, notes | 2228-2229 | `EvidencePreview` | done | |
| Attachments table + "No files attached." + Remove | 2230-2231 | `EvidencePreview` | done | icon button has aria-label |
| Version history (newest first) | 2232-2233 | `EvidencePreview` | done | |
| Add/edit form (name*, type, collected by, notes) | 2235-2238 | `EvidenceForm` | done | default collected-by "J. Avery" (synthetic owner name) |
| Create: id `EV-(209+n)`, unshift, history "Evidence created", log `evidence.created`, toast "Evidence added", select new | 2239-2242 | `EvidenceForm`, `svc.createEvidence` | done | |
| Validation "Name is required." | 2240, 2244 | `EvidenceForm` | done | |
| Edit: log `evidence.updated`, toast "Changes saved" | 2243-2244 | `EvidenceForm`, `svc.updateEvidence` | done | |
| Delete confirm modal + log `evidence.deleted`, toast "Evidence deleted", clears selection | 2245-2246 | `DeleteEvidence` | done | |
| Attach file modal, help text, "File name is required.", log `evidence.attachment.added`, toast "File attached" | 2247-2248 | `AttachFile` | done | see Security notes (extension check added) |
| Remove attachment: log `evidence.attachment.removed`, toast "File removed" | 2249 | `EvidencePreview.detach` | done | |
| New version modal, "A note is required.", log `evidence.version.created`, toast `Version vN created` | 2250-2251 | `NewVersion`, `svc.createVersion` | done | |

## Open questions
1. Edit does not default "Collected by" when blank (create uses "Unassigned"); an edit can store an empty string. Ported as-is.
2. The source id scheme `EV-(209+count)` can collide after a delete followed by an add. Ported, but the service bumps the number until the id is unique (no change otherwise).
3. "Attach file" only records a typed name with a random size; no real file is chosen or read. Kept (copy says "No file is uploaded"). Should the real product use a file picker?
4. Delete asks for confirmation but has no role gate; same for add/edit/version. Source had none.
5. The preview always shows an "Active" chip regardless of record state (source hard-codes it).

## Security notes
Enforced by the UI (all of it also needs server enforcement):
* All names, notes, file names and history text render as React text; no `dangerouslySetInnerHTML`/innerHTML (source used `esc()` into innerHTML strings, ids were also interpolated into inline `onclick="..."` handlers, which is removed entirely).
* Free text capped with `clampText` (name 160, collected by 80, notes 2000, version note 300) plus `maxLength`; type checked against the allow-list `EVIDENCE_TYPES`.
* Attachment names pass `safeFileName` (strips path separators/control chars, caps length) on input and display. If the name has an extension it must pass the `validateUpload` allow-list (pdf, png, jpg, jpeg, txt, csv, docx, xlsx, json, md); this blocks e.g. `.html`/`.svg`/`.exe` names. Names with no extension are accepted as in the prototype. This adds one possible error message not in the source (the `validateUpload` text).
* No upload happens, so no file contents are read or rendered. When real uploads arrive: the API must re-validate extension, MIME and magic bytes, size (malware scanning: not done, an accepted risk, see the batch 4 note below), store outside the web root, and serve with `Content-Disposition: attachment` and `nosniff`.
* Every `wsLog` call from the source is kept (`evidence.created|updated|deleted|attachment.added|attachment.removed|version.created`); actor comes from `getMe()`. Log text is rendered as React text.
* Ids from the module state are looked up in `DATA`; a missing record renders the empty preview / "Evidence not found." rather than throwing.
* Service errors show a generic toast, never exception text.

Must be enforced by the real API (UI only in the prototype):
* Authorization for create, edit, delete, attach, detach and new version (source has no role gate for any of them). Deletion of evidence is destructive and affects audit support; it needs RBAC, soft delete and an immutable audit trail.
* Authoritative version numbers, timestamps and "collected by" (client supplies actor and dates in the demo; server must derive them from the session).
* Server-side length/enum validation, id generation (the `EV-nnn` scheme is demo-only; `Math.random` sizes are not meaningful).
* Version history immutability; history is editable in memory here.

---
## Hardening update (docs/security/SOD_MATRIX.md section 3, Evidence)
Files: `features/evidence/services/evidence.ts`, `evidence/EvidenceForms.tsx`, `evidence/EvidencePreview.tsx`, `EvidenceModule.tsx`, `src/lib/grcSod.ts`, approvals engine.

### What changed vs the prototype
* New review state per record (Pending review / Accepted / Rejected, with reviewer, date, note). Accept/Reject by owner/analyst/admin; the reviewer must differ from the collector and from every contributor (collector, each version author, each attachment adder). Reject needs a note of >= 10 chars.
* "Collected by" is always the signed-in person (read-only field); it can no longer be typed or edited, so it cannot be used to dodge the reviewer check.
* Delete is now "Request deletion": admin only, reason >= 15 chars, creates an approvals-engine request (`evidence.delete`, 72 h); a DIFFERENT admin approves (record removed, tombstone with requester/approver/reason kept in `EVIDENCE_TOMBSTONES`) or rejects; requester can withdraw. A banner shows the pending request.
* Any content change to accepted evidence (edit, new version, attach) resets it to Pending review (logged `evidence.review.reset`). A file cannot be removed from accepted evidence: attach a corrected file instead, or request deletion (a second admin approves). While a legal hold covers control evidence (Team & Rules › Data retention), deletion requests, their approval and file removal are refused (server: `src/server/ws/evidence.ts`; rule: `evidenceFileRemoveBlock`, `EVIDENCE_HOLD_BLOCK` in `src/lib/rulesWs.ts`).
* Add/edit/attach/new version limited to admin/owner/analyst (auditors and employees read-only, buttons disabled with the reason).
* Attachments keep `validateUpload` + `safeFileName` (unchanged).
* wsLog now written by the service with ids and versions: `evidence.created|updated|accepted|rejected|delete.requested|delete.rejected|delete.withdrawn|deleted|attachment.added|attachment.removed|version.created|review.reset`.

### Conflicts resolved by owner decision
Prototype had no role gate and one-click delete: replaced by the matrix (accept: reviewer != collector; delete: admin + reason + second admin).

### Security notes
* All gates are mirrored by the API requirement: reviewer identity from the session (not a name), contributor tracking server-side, immutable review record, soft delete + tombstone, second-admin approval verified server-side.
* Still a typed file name only (no real upload); real uploads need MIME/magic-byte checks (no malware scan: accepted risk, batch 4 note), storage outside web root, `Content-Disposition: attachment`.
* Open question: should "Accepted" evidence be locked from deletion without an audit freeze reference? Not enforced today.

**Security batch 1 (docs/rbac-gap-report.md)**: an approved deletion of evidence younger than the company's retention period for control evidence (Team & Rules › Data retention) is refused, at request and again at approval, with the day it becomes deletable. Exception: an item uploaded by mistake, when deletion is asked within 30 days of upload with the reason "Uploaded in error" or "Contains data that must not be kept"; it still needs the second admin and is audited as `evidence.deleted.uploaded_in_error`. The request dialog asks why and shows the date or the exception (GAP-090). Evidence also records the controls it supports, part of what the reviewer accepts (GAP-091).

**Security batch 2 (docs/rbac-gap-report.md)**: while an audit engagement's populations are frozen and the engagement is not complete, the evidence it shares with its auditor cannot be changed or deleted (GAP-025). The refusal names the engagement and is recorded as `audit.populations.change_refused`; completing the engagement releases the lock. See the audits checklist for what stays allowed.

**Security batch 4 (docs/rbac-gap-report.md)**: Uploaded files are **not scanned for malware**: an accepted risk (owner's decision, GAP-012 and GAP-055: no scanning now; `docs/security/CONTROLS.md` DATA-09). The compensating controls as built (`src/server/ws/files.ts` `checkFile`, `src/server/scan.ts`): an extension allow-list, 4 MB per file, content that must match the extension (magic bytes, or valid UTF-8 text), refusal of active content (macros, embedded objects, remote templates, DDE, PDF JavaScript and launch actions, attached files, CSV formulas, decompression bombs, the EICAR test file) with a `file.refused` audit entry, the stored content type taken from the allow-list (never the browser's), a private bucket reached only by the server with generated names under the company's folder, and downloads only through 60-second signed links on the storage domain, sent as attachments (never served or rendered from Selvara's own origin).

**WS5, phase 1a (upload validation)**: evidence files go through the platform's one upload check (`front-end/src/server/upload`, CONTROLS DATA-03 and DATA-09): the file name (NFC; no path, control, bidirectional or zero-width characters, no trailing dot or space, no Windows device name, no blocked inner extension such as `invoice.pdf.exe`), the surface's allow-list, the company's size limit (4 MB, or lower if a company admin set it in Team & Rules > Uploads), content that matches the extension, active content and encryption refused, and the malware scanner when `SCANNER_URL` is set (otherwise the file is stored as "Not scanned"; a scanner is required before go-live). Every refusal answers 422 in plain words, is audited (`file.refused` with the surface and a reason code) and logged as `upload.refused`. The upload control shows the allowed types and the limit and sets `accept` (`components/kit/UploadHint.tsx`); the browser's check is a convenience only. Evidence accepts documents (pdf, doc, docx, odt, txt), spreadsheets (xls, xlsx, ods, csv), presentations (ppt, pptx, odp), email (eml, msg) and pictures (png, jpg, jpeg); md and json are no longer accepted. Pictures are decoded and encoded again (EXIF orientation applied, all metadata dropped) and only the new bytes are stored, with their own size and SHA-256. Each attachment records its scan (`scan: Clean` with time and engine, or `Not scanned`), and the upload's audit entry says which. A name with a path in it is now refused instead of repaired. The demonstration's "Attach file" applies the same name and type rules to the typed name (a name without an extension is no longer accepted).

**WS2, phase 1b (view and download)**: every attachment shows **View** and **Download** (the shared `components/kit/Attachment.tsx`; Remove is unchanged next to them). Both are served by the server (`GET /api/files/evidence/<id>/<file>/<view|download|preview>`), never through a storage link: the Evidence module, the View or Download rule (Company Admin, Owner; an External Auditor only for evidence shared with their live engagement, 404 otherwise) and the stored file's SHA-256 are checked each time, and each view and download is audited when served (`file.viewed`, `file.downloaded`; `evidence.attachment.downloaded` is no longer written). The viewer draws PDFs with PDF.js (no scripting, eval or forms), shows pictures, the text of emails, CSV (as a table of text) and TXT, and says that Office files have no preview. In the demonstration a seeded file exists by name only and the viewer says the production server is needed; a file chosen in the Attach dialog stays in that browser tab and can be viewed (CONTROLS DATA-10, SOD_MATRIX section 17).

**Phase 3a (WS3, owner decisions D6, D8, D10)**: No floating selection bar and no 'Export selected' (it replaces the batch 1 'Export selected' recording above). The table's one Export is in its toolbar for the roles in the company's export permission for this module (Team & Rules › Export permissions; default Company Admin, Owner and External Auditor where the role opens the module): the server builds the file from the list it would show the person, with the table's filters, formula-safe cells and the name `company-dataset-UTC time.csv`, and records `data.exported`. The demonstration build runs the same rules over the rows in the tab. Bulk: select evidence to **Assign reviewer**: a company admin or owner who did not collect, version or attach to it; they are told, and decide with the usual review SoD.

**Phase 3b (WS10, owner decision D13)**: Remove no longer deletes a file. It asks why (10 to 300 characters) and makes a new version without the file, which goes back to review and which the remover cannot accept; the file stays under Version history › Files of earlier versions, with View and Download for the same people as before, audited against that version. Bytes are deleted only by the two-admin deletion of the evidence (every version's files) or by the retention purge once the file has been out of use longer than the evidence period (migration 0026; never under a legal hold). The rule 'accepted evidence keeps its files' and the legal hold block on Remove are gone because nothing is destroyed. The demonstration build keeps the removed file's bytes in the tab.

**Phase 4 (WS4, evidence requests)**: Evidence has a **Requests** view beside the register (Company Admins and Owners): every request with its status in words and an icon (Open, Submitted, Accepted, Returned, Cancelled, Overdue), **Request evidence** (choose the control, the person, the due date, the instructions and, optionally, the expected file types), and for company admins the reminder (no reminder, or 1 to 14 days before the due date). A request's page is under My Work (`/ws/work/ER-n`): the assignee uploads files (the platform's upload check and the expected types), may discard a draft, and submits with an optional note; the first submission creates the evidence (collected by the assignee, linked to the control and the request), a later one makes a new version (the earlier files stay in the version history). The requester is the evidence's reviewer unless they contributed to it. Review on the evidence page as before; the request's assignee and every contributor are refused; accepting closes the request, rejecting (a note of 10+ characters) returns it to the assignee, who is told and may submit again. The requester may reassign (a reason; the old and the new assignee are told; the old assignee's unsubmitted files are discarded) or cancel (a reason). Someone without the Evidence library (Risk Analyst, Employee) sees only requests assigned to them and their own files. Server: SOD_MATRIX section 20, CONTROLS ACC-32 and GOV-07.
