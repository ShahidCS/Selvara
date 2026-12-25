# Questionnaires module checklist

> **Wave D update.** In flight and the answer library are data tables; a questionnaire is a page (`/ws/questionnaires/:id`); import (`/ws/questionnaires/import`) and add answer (`/ws/questionnaires/answer`) are form pages. Wherever this checklist says "drawer", read "the questionnaire page". Submit for review, the reviewer separation and verify-before-publish are unchanged; the vendor portal is unchanged.

Source: lines 3443-3478 (`REND.questionnaires`, `qRender`, `vendorPortal`, `qDrawer`). React: `QuestionnairesModule.tsx`, `questionnaires/QuestionnaireLayers.tsx`, `questionnaires/VendorPortal.tsx`, `src/features/questionnaires/services/questionnaires.ts`. State (answer library, KB docs, vendor questions): `src/lib/trustData.ts` from `src/data/trustSeed.json`. `DATA.questionnaires` already existed.

| source feature | source lines | React file | status | notes |
|---|---|---|---|---|
| Vendor role gets vendor portal | 3449 | `QuestionnairesModule` | done | |
| Tabs In flight / Answer library / Knowledge base; per-tab primary action | 3450-3452 | `QuestionnairesModule` | done | `questionnaires.view` module state |
| In-flight table (progress bar + `prog`, due, status chip, chevron), clickable rows | 3456 | `QuestionnairesModule` | done | keyboard-operable rows; Complete shown as "Completed" |
| Answer library table (verified chip, uses, Verify) | 3457 | `QuestionnairesModule` | done | |
| Knowledge base table (Open toast) and "Upload document (demo)" toast | 3458, 3451 | `QuestionnairesModule` | done | source has no real upload |
| Vendor portal: header, progress bar, numbered questions, required `*`/"(optional)" | 3460-3465 | `VendorPortal` | done | count/bar update live as you type (source only on re-render) |
| Save draft toast "Draft saved" | 3466 | `VendorPortal` | done | |
| Submit: "N required question(s) still need answers", else log `vendor.questionnaire.submitted` + toast | 3467 | `VendorPortal` | done | |
| Verify answer: log `answer.verified`, toast "Answer verified" | 3468 | `svc.verifyAnswer` | done | |
| Add answer modal, "Question and answer are required.", log `answer.added`, switches to library | 3469-3470 | `AddAnswerForm` | done | |
| Drawer: ring, completion %, status, answered/remaining/due, actions | 3471-3474 | `openQuestionnaireDrawer` | done | |
| Answer next 10 (log `questionnaire.updated`, reopens drawer while incomplete) | 3475 | `svc.advanceQuestionnaire` | done | log text uses the progress before the update (source same: logs after mutate; see OQ 3) |
| Mark complete (`b / b`, due "Submitted", log `questionnaire.completed`) | 3476 | `svc.completeQuestionnaire` | done | |
| Export responses (complete only) toast | 3474 | drawer | done | demo toast |
| Import questionnaire modal (name*, total default 120 min 1, due default "30 Nov 2026" -> "TBD"), log `questionnaire.imported` | 3477-3478 | `ImportForm` | done | total capped at 100000 |

## Open questions
1. Verified answers feed the public Trust Center chatbot, yet "Verify" has no role gate or reviewer separation (any role that reaches the module, including employee). Ported as-is.
2. Import has no file upload; it only creates a row. "Upload document" is a toast.
3. In `qAdvance` the source calls `wsLog(... q.name+" "+q.prog)` after mutating, so the log shows the new progress. Ported the same.
4. Vendor portal title is hard-coded "ACME Ltd"; answers are global (`VENDOR_Q`), not per vendor/tenant. Required-answer check counts whitespace-only as empty.
5. Library "uses" never increments when the chatbot uses an answer.
6. Due dates are free text (no date validation in source); `prog` is a string "a / b".

## Security notes
* Role gating (vendor portal) and "who may verify" are UI-only. API: vendor sees only their own questionnaire (tenant/object-level authorization, IDOR); verify restricted to a reviewer role.
* Verified library answers are published to external visitors via the chatbot: require approval workflow server-side, content review, and never include internal-only text.
* All questionnaire names, answers, due text render as React text; inputs clamped (`clampText`, `maxLength`), numbers range-checked. No uploads exist in the source (none added).
* Vendor answers are held in memory only (no client storage). A real API must validate, size-limit and persist submissions and prevent edits after submit.

## Hardening (docs/security/SOD_MATRIX.md, owner decision 2026-11)
Services throw `SodError`; `wsLog` calls kept; sending uses `lib/approvals.ts` (`ApprovalsPanel` above the "In flight" table).

**What changed vs the prototype**
| Area | Prototype | Now |
|---|---|---|
| Send externally ("Mark complete" sets 100%, due "Submitted") | immediate | "Submit for review" by the author; a reviewer (admin/owner) who is not the author (importer) and has not edited it approves, then the send is applied (`questionnaire.completed` logged with author and reviewer). Edits are blocked while it awaits review |
| Verify answer (fed the public Trust Center chatbot until BP-039, below) | any viewer of the library, immediate | admin/owner only; verifier != the answer's author/editor (`author` set on Add answer); `verifiedBy` recorded; audited (`answer.verified` with author); the button is disabled with the reason, verified rows show who verified |
| Import / answer / add answer | ungated | admin, owner, employee (the roles that open the module); vendors only use the portal view |

**Open questions added**
1. "Submit for review" still lets the author mark a questionnaire complete at any progress (source behaviour: sets answered = total). The reviewer sees the progress in the approval title; decide whether to require 100% first. **Answered (owner decision of 2026-12-06, item 10):** a questionnaire is sent only when every question is answered or marked N/A with a note; the screen shows what is missing and there is no override. A question can be marked mandatory, and a mandatory question needs a real answer (N/A is not enough). Built in both builds: see "Send gate" below.
2. Questionnaires are addressed by index in the UI; a stable `qid` is added lazily for the approval payload.
3. The vendor portal view (vendor role answering our questionnaire) is outside the matrix and unchanged.

**Security notes (additions)**
* Author/editor tracking (`author`, `editors`, `ANSWER_LIB.author/editedBy`) is mock-state; the real API must record user ids and enforce reviewer != author and verifier != author itself.
* Chatbot corpus = answers made public only. Verify was the publication control until 2026-12-25; now a separate four-eyes request is (BP-039, below).

**Security batch 4 (docs/rbac-gap-report.md)**: the send review approves the answers themselves (GAP-051). Answers are kept question by question (`answers` on the questionnaire record) with their source: Answer next 10 drafts the next ten from the library (the library answer to the same question when questions were given at import, otherwise the library in order) and records the library answer's id and the version of its record; `POST ws/questionnaires/:id/answers/:n` changes one answer, typed (`written by` that person) or from a library answer (id and version); both make the person an editor, who can never review the send. Submitting needs every question answered and puts a SHA-256 fingerprint of the answers (number, question, text, source) in the `q.send` request; the reviewer sees every answer with its source; approving sends exactly that content and is refused if the answers differ, if one is missing, or if the request has no fingerprint (made before this release: reject it and submit again). No answer changes while the review is pending or after the send; the send records the fingerprint (`sentHash`). A questionnaire answered before this release has no stored answers: its progress starts again at 0. The demonstration build follows the same rules (and no longer completes a questionnaire by answering).

**WS5, phase 1a (upload validation)**: knowledge-base documents (production only) go through the platform's one upload check (`front-end/src/server/upload`, CONTROLS DATA-03 and DATA-09): the file name (NFC; no path, control, bidirectional or zero-width characters, no trailing dot or space, no Windows device name, no blocked inner extension such as `invoice.pdf.exe`), the surface's allow-list, the company's size limit (4 MB, or lower if a company admin set it in Team & Rules > Uploads), content that matches the extension, active content and encryption refused, and the malware scanner when `SCANNER_URL` is set (otherwise the file is stored as "Not scanned"; a scanner is required before go-live). Every refusal answers 422 in plain words, is audited (`file.refused` with the surface and a reason code) and logged as `upload.refused`. The upload control shows the allowed types and the limit and sets `accept` (`components/kit/UploadHint.tsx`); the browser's check is a convenience only. The knowledge base accepts documents, spreadsheets, presentations and email (pdf, doc, docx, odt, txt, xls, xlsx, ods, csv, ppt, pptx, odp, eml, msg), no pictures; a picture attached to an uploaded email is refused too. Each document records its SHA-256 and scan.

**WS2, phase 1b (view and download)**: knowledge-base documents have **View** and **Download** (shared `Attachment` component) instead of Open: served by the server (`GET /api/files/kb/<id>/<id>/<as>`) to Company Admins, Owners and Members only (the Vendor role is refused), audited `file.viewed` / `file.downloaded` when served (`kb.document.downloaded` is no longer written); the list no longer carries storage paths. Email, CSV and TXT are previewed as text, PDFs drawn by PDF.js, Office download only.

**Phase 3c-1**: Questionnaires (id, name, progress, due, status) and the answer library (question, answer, verified, verified by, uses) have the toolbar Export. Members work on questionnaires but do not export them by default (a company admin may add the role; a second company admin approves). The server builds the file from the module's own list for that person (an External Auditor: only within a live engagement, and only what it shares), with the table's tab, search and filters, formula-safe cells, credential-named columns and secret-looking values kept out, and records `data.exported`. Default permission: Company Admin and Owner where the role opens the module (Team & Rules › Export permissions). No step-up by default; a company admin may add one at once (Team & Rules › Export permissions › Step-up before export).

**Phase 3c-1c**: an export whose cells hold a value that looks like a secret is refused with how many values and where (column and record id, never the values) and goes to a company admin's review (Team & Rules › Export permissions › Flagged exports: allow once, refuse, block the person or the company); a credential-named column is still left empty. A list longer than the store's 5,000 records warns that the file stopped there.

**Low batch 4a (GAP-057)**: the "sent to me" list in Questionnaires shows vendor questionnaires only to a member whose role is still Vendor; a Member who was once the contact no longer sees or answers them (403).

**Low batch 7a (GAP-052, owner decision)**: the library answer drawer has **Edit** for Company Admins, Owners and Members (the roles that work on questionnaires). The dialog edits the question and the answer, both required. On a verified answer it first says that saving makes it unverified until a different admin or owner verifies it again (a public one leaves the public page meanwhile, BP-039); after saving, the answer is Unverified and everyone who ever edited it is excluded from verifying it. Recorded as `answer.edited`. The demonstration build applies the same rules.

**Send gate (owner decision of 2026-12-06, item 10)**: Submit for review, and the approval that sends, are refused unless every question is answered or marked N/A with a note, and every question marked mandatory has a real answer (N/A, even with a note, does not count for it). No role overrides it, an admin or owner included. The refusal says how many questions are missing and why, for example "3 questions still need an answer: 2 unanswered, 1 mandatory question marked N/A". One shared function counts and words it (`src/lib/questionnaireGate.ts`), used by the server (`src/server/ws/questionnaires.ts`) and the demonstration store (`src/features/questionnaires/services/questionnaires.ts`).
* **N/A**: the answer dialog has three choices: write the answer, a library answer, or Not applicable (N/A) with a note saying why (up to 1,000 characters). N/A did not exist before; it can be saved without the note (people work in steps), but it then counts as missing and the screen says "N/A needs a note". N/A is refused for a mandatory question. The N/A and its note are part of the fingerprint the review approves (only for N/A answers, so earlier fingerprints are unchanged).
* **Mandatory**: nobody edits the questions of an imported questionnaire, so the people who work on it (Company Admin, Owner, Member) mark a drafted question mandatory or unmark it, from the Answers list (`POST ws/questionnaires/:id/questions/:n/mandatory`). Refused while the review is pending; once the questionnaire is sent a question is never unmarked (and nothing is marked). Each mark and unmark is audited (`questionnaire.mandatory.marked` / `.unmarked`, naming the question number and text), and the person becomes an editor, so they never review that send. A question not drafted yet is marked once Answer next 10 has drafted it.
* **Screen**: Submit for review stays visible but disabled, with the reason under the completion figures (and as its description). The Completion card shows Answered, N/A with a note and Missing. "What's missing" lists each drafted question that still needs an answer with the reason (No answer yet, N/A needs a note, Mandatory: N/A is not enough), each a link that moves to the question and focuses it; questions with no draft yet are counted in one line with a button to draft the next ten. A mandatory question carries a "Mandatory" chip (flag icon and word). The list's Progress column counts what counts for the send (answered, or N/A with a note).
* **Existing data**: a questionnaire already sent is not changed and keeps its count; one in progress meets the gate at its next submission, and a review requested before this release is checked against the gate again when someone approves it.
* Tests: `tests/unit/questionnaireSendGate.test.ts` (both builds), `e2e/api/questionnaire-send-gate.api.spec.ts`.

**Follow-up fixes of 2026-12-25 (BP-036, BP-039; owner decision)**
* **Add questions**: the customer's questions, one per line, at most 1,000 at a time and 2,000 characters each; more is refused and nothing is cut. For a longer list, enter the full number as the total and add the rest later. A lower total removes the drafts beyond it, and the form says how many first.
* **Answer next 10** fills in the library answer to the same question. A similar question's answer is only suggested; without a match the answer stays empty and does not count. A send is refused while a copied library answer is unverified or changed since, unless someone saved the text as their own.
* **Verify** approves the content only. **Request to make public** asks for up to 50 verified answers; a different admin or owner who wrote or edited none of them approves within 24 hours. **Make internal** is immediate. Answers verified earlier are internal until this is done, so the public FAQ and chatbot start without library answers.
