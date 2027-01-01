# Workspace Audit logs (Phase 4)

> **Wave E update.** The log is a data table with category tabs and search (the category chips are replaced by the tabs). The chain view, RoPA register and evidence package are unchanged.

| Source feature | Source lines | React file | Status | Notes |
|---|---|---|---|---|
| Tabs log / chain / ropa / exp (shared with sidebar sub-nav) | 3733-3739 | `AuditLogModule.tsx` | Done | `useModState("auditlog.view")`; unknown value -> log |
| Chain status line in header | 3739 | `AuditLogModule.tsx` | Done | `role="status"` |
| Category filter chips with counts (`AUDF`) | 3744 | `AuditLogModule.tsx` | Done | `useModState("auditlog.filter")`, validated against the category list |
| Log table (#, time, category chip, actor, action, target, RoPA tag -> RoPA tab, hash), newest first | 3745-3746 | `AuditLogModule.tsx` | Done | RoPA tag is `role=button` + keyboard; all values React text. No empty state in the source for a filter with 0 rows (ported as-is) |
| JSON/CSV export (`wsLogExport`), wsLog `auditlog.exported`, toast | 3760-3763 | `features/auditlog/services/auditlog.ts` `exportLog` | Done | CSV through `csvCell` (source had a looser escape, no formula guard); includes hash and prev |
| Chain integrity view (banner, explainer, summary, link table, Verify) | 3748-3758 | `auditlog/ChainView.tsx` | Done | Link chip also checks the predecessor link (source checked own hash only). Demo disclaimer added; "Algorithm" row now says FNV-1a (source said "SHA-256 (demo)") |
| `wsVerify` (wsLog `auditlog.chain.verified`, toast, "FAILED" copy) | 3759 | `features/auditlog/services/auditlog.ts` `verifyChain` | Done | Verification itself appends a log entry (source behaviour) |
| RoPA register view + JSON/CSV export | 3727-3731, 4186-4189 | `auditlog/RopaRegister.tsx`, `lib/ropa.ts`, `features/auditlog/services/auditlog.ts` `exportRopa` | Done | `ropaFor`/`ropaById` ported to `src/lib/ropa.ts` |
| Evidence export view, exports register, empty state "No packages yet" | 3765-3768 | `auditlog/EvidenceView.tsx` | Done | Copy now says "hash manifest"/"Package hash (demo)" instead of SHA-256 (value is FNV-1a) |
| `wsEvidencePackage` (WEXP-nnn, manifest download, wsLog `evidence.package.generated`) | 3769-3774 | `features/auditlog/services/auditlog.ts` `generatePackage` | Done | Manifest key `sha256` renamed `hash` + `algorithm` field |
| Helpers `wsChainBody`, `wsHashStr`, `verifyWsChain` | 1049-1050 | `lib/audit.ts` (existing; ADD: `wsChainBody` export) | Done | |

## Open questions
1. `ropaExport` (RoPA tab buttons) logs through `adminLog` (the platform chain) even when raised from the workspace module (source). Ported as-is; a workspace action therefore writes into the platform log with the persona as actor. Should it be `wsLog("ropa.exported", ..., "RoPA")`?
2. Source label "SHA-256" for a 32-bit FNV-1a digest was corrected in copy (deliberate deviation for honesty); confirm wording with the owner.
3. Exports register (`WS_EXPORTS`) is in-memory only; lost on reload while the log entry remains (source).
4. Log table has no pagination/virtualisation (source); large logs will be slow.
5. Verify chain and every export append an entry, so merely viewing the integrity tab and clicking Verify changes the head (source).
6. Chain link check strengthened (predecessor hash must match). Source only recomputed the entry's own hash.

## Security notes
* UI-only enforcement: module access is the only gate (workspace admins). The service layer re-checks `canAuditLog` (deny by default) on every mutation, but a real API MUST authorise server-side.
* Append-only: there is no edit/delete code path in UI or service. A real system needs server-side append-only storage with HMAC/signed seals; the FNV-1a chain is a demo (said plainly in the integrity tab) and cannot resist an attacker who can recompute hashes.
* Actor comes from `getMe()` (client persona): the server must derive actor and time from the session.
* Log text is React text only (ASVS 7.3.1); exports go through `csvCell` and `safeFileName`; CSV/JSON include `hash` and `prev`.
* Evidence package digest is not a signature; auditors need a server-signed manifest. Rate-limit exports. RoPA/retention ownership (GDPR Art. 30): the DPO owns the register; the sample is synthetic and the event-to-activity mapping (`ropaFor`) is a heuristic.

**Security batch 3 (docs/rbac-gap-report.md)**: the chain's head (GAP-069, migration 0020). Verify compares the newest entry with the head in `audit_chain` (`company_audit_check`), so removing the newest entries, or one between two others, is reported. The JSON export is `{ chainHead, entries }`, the CSV ends with a `# chain head` line, the evidence package has `manifest.chainHead`, and the engagement report a chain head line. Chain integrity has "Check an exported head": entry number and hash, sent as `expectedHead` to `POST ws/auditlog/verify`, which says whether the log still contains it (`auditlog.chain.verified` records the result). The demonstration build does the same with its FNV-1a chain (8-character hashes). A signed checkpoint outside the database is an owner follow-up (CONTROLS LOG-05).

**Signed audit checkpoint (CONTROLS LOG-05, migration 0023)**: Chain integrity has "Check a signed checkpoint" (company admins, `POST ws/auditlog/checkpoint`): the server verifies the checkpoint's signature, then only the company's own line through `company_audit_check`; other companies' lines are never checked or returned; `auditlog.checkpoint.verified` records the result. The demonstration build says that checkpoints need the production server and its key instead of imitating one.

**Structured entries and record Activity (WS7, CONTROLS LOG-08 to LOG-10, migrations 0024 and 0025)**: entries written from 0024 are chain version 3: the hash also covers the record the entry is about, the delegator (`on_behalf_of`) and the field changes (`changes`, under the salted personal-data hash so an erasure can rewrite it). Version 1 and 2 entries verify as before. Every record page has an Activity tab served by `GET ws/activity/<kind>/<id>` to those who see the whole record (404 for another company or outside an auditor's scope; never a member id); entries from before 0024 are found by their text and marked as older entries. Records carry server-set created and modified stamps (`_stamps`), never taken from the browser.

**Phase 3a (WS3, owner decisions D6, D8, D10)**: The audit log's own export (JSON, CSV) and the evidence package keep their chain heads and their 10-an-hour limit, and now also need the audit log's export permission and a fresh code from the authenticator app or a passkey. The RoPA register's Export JSON and Export CSV are built by the server (dataset `ropa`, same permission and step-up), recorded as `data.exported`; the browser-built RoPA file and `ropa.exported` are gone.

**Phase 3c-1c**: the audit log's own exports (CSV, JSON and the evidence package) are integrity records and are not checked for secret-looking values or flagged (table exports are: Team & Rules › Export permissions › Flagged exports); they keep their permission and step-up.

**Low batch 9b (GAP-071)**: an engagement's External Auditor reads part of this log through Audits, not this module: the period a Company Admin shares with their engagement, while their access is live (CONTROLS LOG-11). They read the outcome of a control exception, never who decided it or why; the evidence package leaves the same out and says so in its note. The retention policy's "restricted to admins and auditors" now means exactly that. Platform staff still read the newest 200 entries only in a support session on the company's grant.

**Low batch 9d (GAP-072, CONTROLS GOV-08, SOD_MATRIX section 21)**: in production the RoPA register tab is the company's own register (`features/auditlog/ApiRopaRegister.tsx`, server `server/ws/ropa.ts`, rules `lib/ropaRegister.ts`), no longer the reference list. Company Admins add an activity (blank, or a copy of one of the reference activities PA-01 to PA-15), edit its draft and submit it with a change note; a different Company Admin approves it under RoPA approvals (shown on the RoPA view, and on any Audit Logs view while a request waits, with what the version changes), never the submitter or anyone who edited the draft. Approved versions are kept (Version history), each is due for review 12 months after approval, retiring is approved the same way, and every change is in this log (category RoPA). The RoPA export lists the versions in force. The log's "RoPA activity (suggested)" column names the company's own activity adopted from the reference activity the entry's kind points to (still the `ropaFor` heuristic), or nothing. The demonstration build still shows the reference template, now labelled as one.

**Low batch 8 (GAP-070, migration 0031; CONTROLS LOG-07)**: an account erasure redacts only the entries the person acted in and, otherwise, entries that name them as a whole word in the companies they belonged to (any status) or were invited to and in the platform log (`audit_redact_person`). A letter, digit or underscore, or a ".", "+" or "-" joined to one, counts as part of the word, so "Ivo Bellamy" is not "Ivo Bell" and a longer address is not theirs. Each log with redacted entries gets `privacy.audit.redacted` (actor Platform) listing the entry numbers, so the redaction itself can be checked against the chain.

**Follow-up fixes of 2026-12-25 (BP-019, BP-021)**: a RoPA activity first asks for the company's role: controller, joint controller or processor. A processor names the controllers it works for and the categories of processing, and gives no lawful basis or data subjects. An activity approved earlier shows **Role not set** until its next version. The register is filtered and exported by role. When an owner is offboarded, a draft with the new owner is prepared, which a Company Admin submits and a second one approves.

**Internal Auditor**: a member whose Internal Auditor duty is in force opens the audit log read only (Settings › Audit Logs, or its address): the entries and the chain view, with the reason of a suspension withheld. Verify chain, exports, evidence packages, checkpoints and the RoPA register are not offered, and the server refuses them (SOD_MATRIX section 25).

**Chain panel**: neutral ("Not verified yet") until a check has run. After one it says how many entries the check read and how many were added since; an entry past the last one read shows "Not checked yet", never as verified.

**Internal Auditor, Activity**: a member whose duty is in force also opens the Activity of the records their modules show them, read only, with the reasons of suspensions withheld (CONTROLS LOG-10).

**Hourly limit (production)**: a company makes at most 10 exports or evidence packages in a clock hour. Past it the export is refused before the person confirms who they are, the message names the time (UTC) the next hour starts, and the refusal is recorded (`auditlog.export.refused`).
