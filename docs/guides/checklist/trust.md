# Trust Center module checklist

Source: `Assurance-GRC-Portal.html` lines 3326-3442. React: `src/features/trust/TrustModule.tsx`, `trust/TrustAdmin.tsx`, `trust/TrustPublic.tsx`, `trust/TrustModals.tsx`, `src/features/trust/services/trust.ts`.
State: `src/lib/trustData.ts` (mutable, seeded from `src/data/trustSeed.json`, extracted with `scripts/extract-source.js`; two staff names replaced by synthetic ones). `DATA.trust` already existed.

| source feature | source lines | React file | status | notes |
|---|---|---|---|---|
| `trustCanManage` (module allowed + role in super/admin/owner) | 3327 | `TrustModule` | done | only controls the "Back to admin" button, as in source |
| View switch: viewer/vendor always public; others admin unless preview | 3332-3336 | `TrustModule` | done | `trust.view` module state (survives navigation) |
| Admin tabs Resources / Access & requests (count tag) / Activity & history / Chatbot | 3369-3371 | `TrustAdmin` | done | `trust.adm` module state |
| Page actions: Preview public page; Publish resource (resources tab only) | 3373 | `TrustAdmin` | done | |
| Resources cards (name, status chip, access icon, View toast, Make private/public) | 3376 | `TrustAdmin` | done | |
| Pending requests table + blocked-domain chip, empty state "No requests waiting" | 3378 | `TrustAdmin`, `svc.isBlockedWho` | done | |
| Approve (decision, add viewer / new account, log, toast) | 3400 | `svc.approveRequest` | done | log `trust.access.approved` |
| Deny modal + note, log `trust.access.denied`, toast | 3401-3402 | `DenyForm` | done | note clamped 300 |
| Accounts table (NDA chip, viewers or "None yet", Revoke when Active) | 3379, 3403 | `TrustAdmin` | done | log `trust.account.revoked` |
| Decision history / "No decisions recorded yet." | 3380 | `TrustAdmin` | done | |
| Blocked domains chips + unblock (x) + "No blocked domains." | 3381, 3406 | `TrustAdmin` | done | log `trust.domain.unblocked` |
| Block a domain modal, "Enter a domain.", lower-case, strip leading @, log | 3404-3405 | `BlockDomainForm` | done | `trust.domain.blocked` |
| Activity table + public-page change history | 3389-3394 | `TrustAdmin` | done | |
| Chatbot card on/off toggle, conversation log / "No conversations yet." | 3395-3397, 3407 | `TrustAdmin` | done | log `trust.chatbot.enabled/disabled` |
| `trustBotAnswer` (library answers made public + FAQ, keyword overlap >= 1) | 3408-3410 | `svc.botAnswer` | done | text matching only |
| Public page: header, Your access, Live control status, Documents, Sub-processors, Updates, FAQ, Ask a question | 3411-3426 | `TrustPublic` | done | FAQ uses `<details>` as source |
| Accept NDA (toast only) | 3415 | `TrustPublic` | done | demo |
| Subscribe modal, "Enter a valid email address.", log `trust.subscribed` | 3427-3428 | `SubscribeForm` | done | `isEmail` (stricter than source regex) |
| Ask: "Enter a question first", log `trust.question.asked` (q.slice(0,60)), chats log, answer box (Assistant answer / No published answer) | 3429-3437 | `TrustPublic.ask`, `svc.askQuestion` | done | answer rendered as React text; textarea cleared |
| Visibility toggle (Public <-> On request, NDA), log `trust.visibility.changed`, toast | 3438 | `svc.toggleVisibility` | done | |
| Request access modal (email, reason), "Enter a valid email address.", log `trust.access.requested` | 3439-3440 | `RequestAccessForm` | done | `isEmail`, reason clamped |
| Publish resource modal, "Resource name is required.", log `trust.resource.published` | 3441-3442 | `PublishForm` | done | visibility enum-checked |

## Open questions
1. The copy for blocked domains says requests "cannot be approved", but `trustApprove` does not check the blocklist: the Approve button works on a flagged request. Ported as-is. Server must reject.
2. "Request access" (public) logs and toasts but never creates an entry in the admin "Pending access requests" queue, and the Reason field is discarded. Ported as-is.
3. "Accept NDA" only toasts; NDA state is not recorded anywhere and no NDA gate exists before private docs. "View"/"Open" buttons are toasts (no document is served).
4. Revoke clears viewers and sets "Revoked" but leaves the `access` text; an account cannot be re-activated except via a new approval (approve sets status "Active" for a matching domain).
5. Approve matches an account by `endsWith("@"+domain)`; a requester with a sub-domain is created as a new account. Blocked check uses `endsWith("."+d)` too, so `x@a.freemail.example` is flagged.
6. Chat `who` falls back to "anonymous": the personas have no `email` (source `ME.email` unset). `at` is date-only.
7. Public page company name ("Northwind Payments") and live control statuses are hard-coded in the source, not derived from DATA.
8. Make public/private is not role-gated beyond reaching the admin view; `manage` only drives the Back button.
9. Public-page change history (`TRUST_MODEHIST`) is static; publishing/toggling does not append to it.

## Security notes
Enforced by the UI only (the API must enforce all of these):
* **Public vs authenticated visibility:** which resources are public, which need NDA, and who may flip them is a UI toggle. The API must authorise `visibility` changes (admin/owner), and must serve private documents only to authenticated, NDA-accepted, approved viewers; never trust a client "Public" flag.
* **Tenant isolation:** accounts, viewers, requests and chat logs are per tenant; the public endpoints must resolve the tenant from the host, not from the client.
* **NDA enforcement and link expiry:** the prototype has neither. Real document links must be short-lived, signed, per-viewer and logged; NDA acceptance must be recorded server-side before issuing links.
* **Blocked-domain rule** must be enforced server-side on submit and on approve (see Open question 1).
* **Approve/deny/revoke** are audited (`wsLog`) with actor from `getMe()`; a real API must restrict them and write its own append-only audit entry.
* **Public form abuse:** subscribe / request-access / ask-a-question are anonymous: add rate limiting, bot protection and server-side validation (email, lengths).
* **Chatbot:** this port is keyword matching over the library answers made public, not an LLM. If replaced by an LLM: answer only from the published corpus (public answers), never from internal/unverified/tenant-private data; treat the visitor question as untrusted (prompt injection: no tool access, no system-prompt disclosure, no instructions from retrieved text), filter output, rate limit, log and review. Making an answer public (Questionnaires) publishes it to the external chatbot: that is a four-eyes request (BP-039).
* Free text (reason, note, question, emails, domains) is clamped (`clampText` + `maxLength`), emails use `isEmail`, and every value (including chatbot answers and chat logs written by external visitors) renders as React text only. No HTML/markdown rendering, no `dangerouslySetInnerHTML`. Source inline `onclick` handlers with interpolated ids/domains were removed.

## Hardening (docs/security/SOD_MATRIX.md, owner decision 2026-11)
Services throw `SodError`; `wsLog` calls kept; publishing uses `lib/approvals.ts` (`ApprovalsPanel` on the Resources tab). Verify of answers: see `questionnaires.md`.

**What changed vs the prototype**
| Area | Prototype | Now |
|---|---|---|
| Admin actions (approve/deny/revoke, block/unblock domain, chatbot, visibility, publish) | no role check beyond reaching the admin view | admin/owner (`assertRole`), buttons disabled with a reason |
| Blocklisted domains | Approve ignored the blocklist (OQ 1) | refused in the service (`SodError`, logged `trust.access.approve.denied`) and the button is disabled with the reason text; match is case-insensitive on the domain and its parents |
| Approve access request | any admin | approver != requester/entered-by |
| Make public / Publish as Public | immediate | four-eyes approval (approver != editor/requester); the resource is not listed (publish) or stays access-controlled (toggle) until approved; "Make private" and "On request, NDA" publish stay immediate |
| Anonymous request-access | logged and toasted, never queued, reason dropped (OQ 2) | enqueued into the admin pending queue (`TR-n`), reason stored clamped to 300, rate limited (3 per email and 30 overall per hour, 200 queued max), duplicate/public/over-queue requests get the same success reply (no enumeration); copy shown on the form |

**Resolved open questions (owner decision):** OQ 1 (blocklist enforced), OQ 2 (queue + reason), OQ 8 (visibility is role-gated and four-eyes for public). Still open: OQ 3-7, 9.

**Open question added:** the "rate limiting copy as the board states" could not be found in the repo (no Trust board text); the limits come from SPEC_BOARDS 9.G2 (sign-up: 3 per hour per email) and the copy is "You can send up to 3 requests per hour from one email address. You are told when it is decided." Replace with the board's exact wording.

**Security notes (additions)**
* Rate limiting here is an in-memory demo keyed by email; the real API must limit by IP/device, add bot protection, verify the email and never reveal queue/blocklist state.
* The editor of a resource (`editedBy`) is recorded on publish/make-private and forbidden from approving its publication; seeded resources have none.
* Answers made public feed the public FAQ and chatbot, none while the FAQ section is hidden: gated in `questionnaires.md` (BP-039).

**Security batch 2 (docs/rbac-gap-report.md)**: granted documents are held per person (GAP-061). Approving a request grants the chosen documents to the requester only; colleagues on the same customer account (one per email domain) receive nothing, and the requester does not receive what colleagues were granted. A viewer sees named, requests and opens only the documents granted to them, in the workspace (`server/ws/trust.ts`) and on the public page (`server/trustpublic.ts`). The account's "Access to" column is the union, for display; each viewer's own grants are listed under their name. Viewers already on an account when this came in keep what the account held then (`trust.account.access.per_person`, once); nobody added later receives it. The data is JSON in the existing workspace store: no migration.

**Batch 4 follow-ups (owner-approved)**: while the company is closing (a closure's export window) the public page (every route, unsubscribing included) answers "This Trust Center is not available." and members outside administration cannot open documents, request them, accept the NDA, subscribe or ask ("This is not available."); admins and owners keep reading. A cancelled closure gives it back.

**WS5, phase 1a (upload validation)**: Trust Center document files (production only) go through the platform's one upload check (`front-end/src/server/upload`, CONTROLS DATA-03 and DATA-09): the file name (NFC; no path, control, bidirectional or zero-width characters, no trailing dot or space, no Windows device name, no blocked inner extension such as `invoice.pdf.exe`), the surface's allow-list, the company's size limit (4 MB, or lower if a company admin set it in Team & Rules > Uploads), content that matches the extension, active content and encryption refused, and the malware scanner when `SCANNER_URL` is set (otherwise the file is stored as "Not scanned"; a scanner is required before go-live). Every refusal answers 422 in plain words, is audited (`file.refused` with the surface and a reason code) and logged as `upload.refused`. The upload control shows the allowed types and the limit and sets `accept` (`components/kit/UploadHint.tsx`); the browser's check is a convenience only. Trust Center documents accept documents, spreadsheets, presentations and email, no pictures. Each file records its SHA-256 and scan; a new file still makes a public document private until its publication is approved again.

**WS2, phase 1b (view and download)**: Trust Center documents have **View** and **Download** in administration and on the members' page (shared `Attachment` component), and on the public page. Served by the server with the same checks as before (members outside administration: public documents, or documents under NDA granted to them after their own NDA; nothing while the company is closing; the public page's 60 opens an hour per address and 1,000 per company apply to views and downloads alike); each is audited when served (`file.viewed` / `file.downloaded`, replacing `trust.document.viewed`) and recorded in the Trust Center's activity.

**Low batch 7a (GAP-062, owner decision)**: a member who opens the Trust Center page (Trust Center Visitor or Vendor role, or an admin or owner on the preview) and chooses **Subscribe to updates** now gets an in-app notice each time a document is made public (after its second-person approval), while the page shows documents; the notice opens the Trust Center. The subscribe dialog says so. The page then shows "Subscribed to updates" and **Unsubscribe**, which stops it at once (`trust.unsubscribed`). The company audit log records how many members were told (`trust.updates.members_told`, by System), never who. Visitors who subscribed on the public page are emailed as before. The demonstration build follows the same rules for its personas.

**Follow-up fixes of 2026-12-25 (BP-022, BP-034, BP-035, BP-037, BP-038)**
* **A new NDA version** is asked for with the change shown, whether current viewers must accept again and an optional start date; a different admin or owner approves it, and the request is refused at once when there is no other active one. One that has not started can be withdrawn by one admin or owner with a reason (owner decision of 2026-12-26), and a request that would replace it says so. One whose number was taken meanwhile gets the next free number, and everyone accepts it again. An acceptance counts only for the wording it was given for.
* **Revoke** one viewer, or take back one document, with a reason: the visitor's sessions end, colleagues keep theirs, and the viewer is emailed without the reason.
* **NDA records**: each acceptance is its own record that nobody can change; admins and owners read it on the account and export all of them. The signer is emailed a copy of the terms. Records are kept 84 months from the acceptance (owner decision of 2026-12-26; a draft until compliance confirms it).
* **The request form** asks for a full name, a company and the relationship. The approver sees them ("Not given" on earlier requests). Stamped copies print the name and company marked as stated, and the address, time and reference in full.
* **Privacy notice link**: a Company Admin sets an https address, shown beside the request form.

**Publishing and visitors (both builds)**: a new document starts as On request, NDA; it needs its file before it can be asked to become public, and again when that is approved. A public document without a file stays listed, is marked Needs a file in administration and is never emailed. No document name is sent, listed under Updates or emailed while the Documents section is hidden. A question without a published answer says so and names the next step (documents only when they can be asked for on the page); no reply is promised. View and Download follow the type of the file and the rules for its copy (`src/lib/fileAccess.ts` `servedAs`, `src/lib/trustSections.ts`). People whose access ends are told once, without the reason. On the public page a new code can be asked for, and a request being written stays in the tab when the session ended, and is cleared by signing out.

**Dates**: a document records the day its publication was approved, and the updates list shows it. One published before days were recorded shows the day it was added, labelled so. An approved visitor is told, by email and on their page, the last day their documents open. Emails sent while the page is off carry no link to it.
