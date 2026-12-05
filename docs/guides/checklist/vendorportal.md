# Vendor assessment portal (external)

Board: `vendor-assessment-portal` (template.html + script1.js), SPEC_BOARDS section 10. Route `/vendor-portal` (standalone, no AppShell chrome, `noindex`). DRAFT, needs security and product review before any real use.

Files: `src/features/vendorportal/*` (VendorPortalPage, VerifyEmail, OtpStep, MfaStep, Questionnaire, QuestionCard, EvidenceUpload, Clarification, EndStates, parts, useAnswers), `src/features/vendorportal/lib/vendorSubmission.ts`, `src/features/vendorportal/services/vendorPortal.ts`, `src/features/vendorportal/data/vendorQuestions.json`, `src/features/vendorportal/data/vendorInviteSeed.json`. The in-shell `questionnaires/VendorPortal.tsx` is untouched.

## Feature table

| Source feature | Source lines | React component / file | Status | Notes |
|---|---|---|---|---|
| Step machine verify/otp/mfa/portal/clarify/done/dead | script1 5, 77-117 | VendorPortalPage.tsx | Done | State in memory only |
| Header: product name, "requested by <customer>", masked email, "session ends after 15 min idle", Sign out | tpl 136-153 | VendorPortalPage.tsx | Done | Customer parameterised ("Example Co"); "Back to TPRM (prototype)" link dropped (internal navigation must not reach an external user) |
| Entry gate copy, expiry date | tpl 168-179 | VerifyEmail.tsx | Done | |
| Email validation, personal/temporary rejection, mismatch message, 3 strikes void | 13-20, 84-91 | VerifyEmail.tsx, features/vendorportal/services/vendorPortal.ts, vendorSubmission.ts | Done | Mismatch/unknown share one message; counters client demo only |
| Email code step (6 digits, 10 min copy, 5 strikes void, `000000` demo wrong code) | 92-97, tpl 182-191 | OtpStep.tsx | Done | `autoComplete="one-time-code"`, numeric pattern, paste allowed |
| Second step: authenticator app (TOTP) added at the first sign-in, its code afterwards, recovery codes | 98, tpl 194-207 | MfaStep.tsx (MfaStep, RecoveryCodesStep), services/vendorPortal.ts | Done (GAP-055) | Production: server/vendorportal.ts; the demonstration checks a real TOTP in the browser and shows the code an app would show |
| Dead-link state + Restart demo | tpl 210-216 | EndStates.tsx | Done | |
| 12 questions, domain label, id, EVIDENCE REQUIRED tag | 21-34 | Questionnaire, QuestionCard, vendorQuestions.json | Done | Domain label per card as on the board (no extra group headings) |
| Choice Yes/Partially/No/Not applicable, comment 2,000 chars | 40-41 | QuestionCard.tsx | Done | Plain text |
| Evidence upload 25 MB, pdf/docx/xlsx/png/jpg, scanning 1.2 s -> clean, blocked reasons | 42-50 | EvidenceUpload.tsx, useAnswers.ts | Done (simulated check; no malware scan) | validateUpload + safeFileName; content never read; the status reads "checked", never "scanned" |
| Progress "N of M answered, saved automatically" | 53, 100-101 | Questionnaire.tsx | Done | Debounced `saveDraft` stub |
| CAIQ/SIG prefill, "Prefilled from your upload, please check", blocks submit | 102-108 | Questionnaire.tsx, useAnswers.applyPrefill | Done (DEMO STUB) | Derived from file-name length like the board; 5 MB, .xlsx/.csv only; file never parsed |
| Submit rules and the three notes, reference VQ-2026-NNNNNN v1 | 53-57, 111 | vendorSubmission.readiness, services submit | Done | Not-ready click shows the note as toast, as on the board |
| Clarification round (reviewer notes, new text different from previous, new file name for "Yes", version N+1) | 73-76, 116-117 | Clarification.tsx, clarReadiness | Done | Reopened ids are demo data (G1, I3) |
| Confirmation + "Simulate clarification (demo)" + Restart demo | tpl 311-318 | EndStates.tsx | Done | |
| "What you can see" panel, 11 portal controls | tpl 321-331 | VendorPortalPage.tsx, CONTROLS | Done | |
| Idle timeout 15 min, Sign out toast "Signed out. Your answers were saved." | 99 | VendorPortalPage.tsx | Done | Timer cleared on unmount |
| Audit of views/answers/uploads | controls list | services `recordView` | Stub | In-memory event names only; no `wsLog` |

## Open questions

1. Prefill mapping: the board fills answers from the file-name length. The real CAIQ/SIG-to-question-id mapping is not defined anywhere. Demo stub only; the file is never read.
2. Idle sign-out copy: the board shows no message for an idle timeout. Used "Session ended after 15 minutes idle. Your answers were saved."
3. Header/Sign out and the idle timer apply to portal, clarify and done. The board shows them only on the portal step; leaving an authenticated screen without Sign out seemed unintended.
4. Restart demo: the board does not reset the version number; here it resets to 1.
5. Board shows the invited address (`contact@vendor.example` here) as a demo hint. It is shown only in mock mode; a real build must never ship the invited address to the client.
6. Clarification deadline (05 Nov) is before the link expiry (09 Nov); which governs a reopened round?
7. Is MFA enrolment per invite or per vendor contact (the board says "each time you return")? Is there a recovery path if the factor is lost?
8. Does Sign out void the session server-side and is the link still usable after submission (board: link "expires after submission")?
9. Question grouping: should same-domain questions get a group heading (SPEC 10.G5 "domain grouping") rather than only the per-card domain label?

## Conflicts to decide (board vs portal's vendor questionnaire; portal behaviour unchanged)

| Topic | This board | Portal / other board | Decision needed |
|---|---|---|---|
| Question set | 12 questions (G1..X1) | 6 free-text (`VENDOR_Q`, in-shell `VendorPortal.tsx`); TPRM board has 41 | Which catalogue is authoritative; shared ids between internal and external sides |
| Answer model | Choice + comment + evidence | Free text only | Adopt structured model in the in-shell version or retire it |
| Link lifetime | Copy "expires 09 Nov 2026"; controls list "14 days" | Appsec board "72-hour invite" | Single expiry window |
| Upload rule | 25 MB; pdf/docx/xlsx/png/jpg | `UPLOAD_DEFAULT` 10 MB, wider list | Confirm vendor-specific rule |
| Customer name | "ACME [CUSTOMER] Ltd" | Hard-coded "ACME Ltd" in-shell | Parameterised here ("Example Co"); in-shell still hard-coded |
| Submission lock / versions | Read-only, versioned, clarification creates N+1 | Editable until reload, no versions | Server-side immutability |
| Identity | Link + email + OTP + MFA | Role switcher "Vendor Contact", no identity | Retire the `vendor` role's in-shell module once the portal is live |

## Security notes (what the real server must enforce; the UI is not a trust boundary)

Client behaviour: email and code live only in component state, are sent in the request body, and are never logged, stored, put in a URL or passed to `wsLog` (this page imports no audit or RBAC module). Only a masked address moves between steps. Unknown/mismatched/expired give one message. Vendor text, file names and reviewer notes render as React text. Uploads pass `validateUpload` and `safeFileName`; content is never read. Idle timer and autosave timers are cleared on unmount. No tokens in the query string, nothing in localStorage/sessionStorage.

Server must enforce:
- Invite token: >=128-bit random, single-use, expiry (decide window, see conflicts), void after submission; sent in path/cookie, never logged, `Referrer-Policy: no-referrer`.
- Rate limits and attempt counters per token AND per IP/device (3 email, 5 code), persisted server-side; the client counters are demo only. Lockout must not be bypassable by reload.
- Enumeration safety: identical wording and timing for unknown token, wrong address, expired and voided link; same response shape. The invited address must never be sent to the client.
- Email OTP: 6 digits, 10 min expiry, single use, hashed at rest, new code invalidates the old one.
- MFA enrolment: TOTP enrolled before any questionnaire data is returned; its code at every return; 10 single-use recovery codes (built, GAP-055; passkeys are not offered to vendor contacts).
- Session: HttpOnly, Secure, SameSite=Strict cookie, 15 min idle and absolute timeout, server-side invalidation on Sign out, CSRF protection on every POST.
- Caching: `Cache-Control: no-store` on the page and all API responses; CSP, `X-Frame-Options`/frame-ancestors none, `noindex`.
- Object-level authorization on every request: vendor can read/write only their own questionnaire and version; reopened question ids come from the server, not the client; locked answers rejected server-side.
- Uploads: re-check extension, size and magic bytes/content type, store outside the web root, serve with `Content-Disposition: attachment`, hash on ingest. No malware scan (accepted risk, batch 4 note below).
- Submit rules (all answered, evidence for critical "Yes", no unverified prefill, clarification must differ from previous) re-evaluated server-side; immutable versions.
- Audit every view, answer, upload, submission and failed attempt with reference ids only (no email, code or comment text). Production (GAP-056, owner's decision, Low batch 3a): each opening of the questionnaire (`vendor.portal.viewed`) and each draft save that changed an answer or comment (`vendor.portal.draft_saved`, question ids only) is audited, and for member vendor contacts `vendor.questionnaire.viewed` and `vendor.questionnaire.draft_saved` (question numbers only). A wrong emailed code is counted (5 tries a code), not audited.
- Include the portal in penetration-test scope; WAF/bot protection on the entry endpoints.

**Security batch 4 (docs/rbac-gap-report.md)**: vendor contacts use an authenticator app (GAP-055, owner's decision: the same TOTP check and recovery codes as company members). After the emailed code the visitor session opens nothing: `GET vendor-portal/questionnaire`, draft, files and submit answer 403 until the second step was given in that session. `POST vendor-portal/mfa/enroll` (no app yet) returns a new key once; `POST vendor-portal/mfa/confirm` checks a code from it, keeps the key sealed with the server's secret in the company's records (kind `vendor-mfa`, one per contact address) and returns 10 recovery codes once (salted hashes kept); `POST vendor-portal/mfa/verify` takes a code newer than the last one used, or a recovery code (once). Five failures in 15 minutes, counted per contact, end the session. A successful step replaces the session cookie. Every contact without an app (all of them before this release) adds one at their next sign-in. Audited: `vendor.portal.code_verified`, `vendor.portal.mfa.enrolled`, `vendor.portal.mfa.failed`, `vendor.portal.mfa.locked`, `vendor.portal.mfa.recovery_used`, `vendor.portal.signed_in` (with the method). A contact who loses both the app and the recovery codes cannot sign in: the company sends the questionnaire to another contact (a reset by the company is not built). Also: uploaded files are **not scanned for malware**: an accepted risk (owner's decision, GAP-012 and GAP-055: no scanning now; `docs/security/CONTROLS.md` DATA-09). The compensating controls as built (`src/server/ws/files.ts` `checkFile`, `src/server/scan.ts`): an extension allow-list, 4 MB per file, content that must match the extension (magic bytes, or valid UTF-8 text), refusal of active content (macros, embedded objects, remote templates, DDE, PDF JavaScript and launch actions, attached files, CSV formulas, decompression bombs, the EICAR test file) with a `file.refused` audit entry, the stored content type taken from the allow-list (never the browser's), a private bucket reached only by the server with generated names under the company's folder, and downloads only through 60-second signed links on the storage domain, sent as attachments (never served or rendered from Selvara's own origin).

**Batch 4 follow-ups (owner-approved)**: a contact who lost both the authenticator app and the recovery codes is reset with four eyes. A company admin asks in Vendors › Vendor portal contacts (`POST ws/vendor-contacts/mfa-reset`: the address the company sent a questionnaire to, a reason of 10+ characters, the password confirmed); a different admin or owner approves in Vendor approvals (`vendor.portal.mfa-reset` through `POST ws/four-eyes/:id/approve`, password confirmed; never the requester). The approval empties the contact's `vendor-mfa` record (key and recovery codes) in the same unit of work and raises its generation: every portal session carries the generation it started with, so the signed-in session and any session still at the second step end at their next request (sessions from before carry none and end too). The contact is emailed (`vendor-mfa-reset`, no secret, no link) and adds an app at the next sign-in. Audited `vendor.portal.mfa.reset_requested|reset_approved|reset_rejected|reset_withdrawn|reset`. While the company is closing (an approved closure's export window) every portal step and route answers "This is not available." (403); a cancelled closure gives it back; since the owner's decision a plain suspension stops the portal the same way (GAP-093 fixed: only an Active company that is not closing is served, `server/closing.ts companyStopped`, the status read in the company's own context), and reactivation gives it back. The demonstration build mirrors the reset for its one contact (no password step). Tests: `followups-batch4.test.ts`, `demo-followups-batch4.test.tsx`.

**WS5, phase 1a (upload validation)**: vendor portal files go through the platform's one upload check (`front-end/src/server/upload`, CONTROLS DATA-03 and DATA-09): the file name (NFC; no path, control, bidirectional or zero-width characters, no trailing dot or space, no Windows device name, no blocked inner extension such as `invoice.pdf.exe`), the surface's allow-list, the company's size limit (4 MB, or lower if a company admin set it in Team & Rules > Uploads), content that matches the extension, active content and encryption refused, and the malware scanner when `SCANNER_URL` is set (otherwise the file is stored as "Not scanned"; a scanner is required before go-live). Every refusal answers 422 in plain words, is audited (`file.refused` with the surface and a reason code) and logged as `upload.refused`. The upload control shows the allowed types and the limit and sets `accept` (`components/kit/UploadHint.tsx`); the browser's check is a convenience only. The vendor portal now accepts documents, spreadsheets, presentations and email (pdf, doc, docx, odt, txt, xls, xlsx, ods, csv, ppt, pptx, odp, eml, msg) and **no longer accepts pictures** (png, jpg); the limit is the customer company's (4 MB at most). A refusal is recorded in the customer's audit log, attributed to the vendor contact, with the question id. The demonstration portal mirrors the same name, type and 4 MB rules (it never reads the file), replacing its earlier 25 MB pdf/docx/xlsx/png/jpg rule; its upload notes above describe the prototype. The 60-files-an-hour limit per contact now counts refused files too.

**WS2, phase 1b (view and download)**: the company's admins and owners **View** and **Download** portal evidence through the server (`GET /api/files/vendor-q/<questionnaire>/<question>/<as>`, replacing the 60-second links and `vendor.portal.file_opened`). New: the vendor contact can view and download the files now attached to their own questionnaire in the portal (`GET /api/vendor-portal/files/<question>/<as>`), only with the second step given and while the link is live, at most 120 opens an hour, audited as the contact. A replaced file is gone (it was deleted when replaced).
