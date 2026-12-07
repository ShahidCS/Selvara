# Audit Logs (Admin Console) (Phase 4)

> The table below is the port of the prototype into the **demonstration build** (Phase 4): "Done" means done there. What production (`NEXT_PUBLIC_API_MODE=http`) has is under [Production (API mode)](#production-api-mode) at the end: since Low batch 3b (GAP-083), the whole platform log, the RoPA register and the evidence package, from the server.

| Source feature | Source lines | React file | Status | Notes |
|---|---|---|---|---|
| Tabs log / chain / ropa / exp (`ALOG.view`) | 4116-4118 | `AdminLogModule.tsx` | Done | `useModState("adminlog.view")` |
| Filters: search (actor/action/object/IP/role), tenant (All / Platform / each customer), lawful basis | 4119-4122, 4132-4139 | `AdminLogModule.tsx`, `features/adminlog/services/adminlog.ts` `alogRows` | Done | State `adminlog.q/tenant/basis`; search capped at 100 chars; stale tenant/basis values fall back to All |
| Chain status in header | 4143 | `AdminLogModule.tsx` | Done | |
| Log table (11 columns, categories as tag chips, synthetic IPs, hash), newest first | 4149-4163 | `AdminLogModule.tsx` | Done | No edit/delete/row actions |
| Empty state "No matching events" | 4148 | `AdminLogModule.tsx` | Done | |
| Chain integrity view, Verify (adminLog `adminlog.chain.verified`) | 4166-4179 | `adminlog/AdminViews.tsx`, `features/adminlog/services/adminlog.ts` `verify` | Done | Per-link chip also checks predecessor link; FNV-1a demo disclaimer added |
| RoPA register view + JSON/CSV export (adminLog `ropa.exported`) | 4181-4189 | `auditlog/RopaRegister.tsx` (shared), `lib/ropa.ts`, `features/adminlog/services/adminlog.ts` `exportRopa` | Done | |
| Evidence export view, register, empty state | 4191-4198 | `adminlog/AdminViews.tsx` | Done | "SHA-256" copy replaced by "hash (demo)" |
| `evidencePackage` (EXP-nnn, manifest, adminLog `evidence.package.generated`) | 4199-4204 | `features/adminlog/services/adminlog.ts` `generatePackage` | Done | Manifest `sha256` key -> `hash` + `algorithm` |
| `alogExport` JSON/CSV of the filtered rows (oldest first), adminLog `adminlog.exported` | 4205-4211 | `features/adminlog/services/adminlog.ts` `exportLog` | Done | `csvCell` on every cell; includes `hash`, `prev`, `before`, `after`; logs total entry count `cn` (source) |
| "Reset demo data" button -> confirm modal | 4125 | `AdminLogModule.tsx` + `team/ResetDemo.tsx` `openConfirmReset` | Done | Only in log/chain views, as in the source |
| `ropaFor`, `ropaById`, `tenantName`, `blobDownload` | 1089-1105, 4140, 4212 | `lib/ropa.ts`, `features/adminlog/services/adminlog.ts`, `lib/format.ts` | Done | |

## Open questions
1. Export uses the current filters but logs `ADMIN_AUDIT.length` (all entries) as the exported count (source).
2. `adminLog` fills `ip` with a random documentation-range address (198.51.100.x) for every entry, and the actor/role from the client persona; both would come from the request on a server.
3. Verify chain writes a log entry each time (source), so verification changes the head it reports.
4. Filtered exports are possible; for audit use a full unfiltered export may be preferable.
5. Source label "SHA-256" for the FNV-1a digest was corrected in copy; confirm wording.
6. Table is not paginated (source).

## Security notes
* Append-only viewer: no UI or service path edits or deletes rows. Entries are created only by `adminLog` from decisions/exports.
* The chain is a tamper-evidence demonstration (32-bit FNV-1a); anyone who can write memory/storage can recompute it. The integrity tab says so. Production: server-side append-only storage, HMAC/signature per entry (key held outside the app), anchored heads, WORM retention (PA-15: 7 years), and verification by a separate service.
* UI-only enforcement: the role gate (`canAdminLog`, Platform Super Admin and Support) is re-checked in the service layer but must be enforced by the API; the server must set actor, role, IP and timestamp itself, authorise and rate-limit exports, and keep an audit entry for every export/verify.
* Log fields (actor, object, before/after) are attacker-influenced strings: rendered only as React text (ASVS 7.3.1, no log injection); exports use `csvCell` + `safeFileName`.
* IPs shown are synthetic documentation-range values; real IPs/device data are personal data (RoPA PA-01/PA-15): retention and access to the real log need DPO sign-off. The RoPA register is a synthetic sample.

## Changes vs prototype (owner decision, docs/security/SOD_MATRIX.md section 2)
* Stays read-only for everyone: no edit or delete path exists. Browsing, filtering, chain verify and exports do not need elevation (reads).
* Every export (log JSON/CSV, RoPA, evidence package) and chain verification writes an audit entry; the log export entry now records the filter used and the number of rows exported (`adminlog.exported`).
* "Reset demo data" (reload with seeded data, drops the in-memory log) is a mutation in `/admin/*`: disabled "Elevate to make changes" unless elevated. Demo-only control; it must not exist in production.
* New entries written by the other admin modules now include the elevation ticket, actor, initiator/approver and reasons (see customers, billing, rates).

## Open questions (added)
7. Should the Evidence package generation (creates a register entry) need elevation? Treated as an audited read/export (no elevation). Answered by the owner on 2026-12-05: asking needs no elevation, but a different elevated super admin must approve every export before the requester downloads it once.

## Security notes (added)
* Actor, role, IP, time and ticket must be set server-side; the elevation ticket here is client state.

> Wave F update: the log is a data table with a summary strip; tenant and lawful-basis filters and search moved into the table, and the JSON and CSV exports cover the whole log.

**Owner decision 2026-12-05**: every export (the log, the RoPA register, an evidence package) is now a request a different elevated super admin approves, and the requester downloads it once within 24 hours (see Export requests below; the demonstration build does the same). The direct export routes named in the batch notes below were replaced by `admin/audit/export-requests`.

**Security batch 1 (docs/rbac-gap-report.md)**: production exports the platform log through the server (`POST /api/admin/audit/export`, a range of whole UTC days): every entry of the range, paged (not only the newest 300 the screen lists), at most 50,000; the server records `adminlog.exported` with the range and the row count before it answers. The table's own 'Export selected' is removed in production (GAP-082).

**Security batch 3 (docs/rbac-gap-report.md)**: the platform chain's head (GAP-069, migration 0020). The list's verification now also compares the newest entry with the head. The export response carries `chainHead`, written as the CSV's last line (`# chain head`); "Check an export" (`POST admin/audit/verify` with `expectedHead`, platform staff, no elevation) says whether the chain still contains it and is recorded as `adminlog.chain.verified`.

**Signed audit checkpoint (CONTROLS LOG-05, migration 0023)**: the daily purge job signs every chain's head with an Ed25519 key kept in the hosting environment and stores the checkpoint at `platform/audit-checkpoints/<day>.json` (never overwritten) and by email; `platform.audit.checkpoint` records it. "Checkpoints" (`GET admin/audit/checkpoints`, `GET admin/audit/checkpoints/<day>`, download recorded as `adminlog.checkpoint.downloaded`) and "Verify a checkpoint" (`POST admin/audit/checkpoints/verify`: the signature first, then every head through `platform_audit_checkpoint_check`; recorded as `adminlog.checkpoint.verified`), platform staff, no elevation. The demonstration build shows that checkpoints need the production build.

## Production (API mode)

Low batch 3b (GAP-083, docs/rbac-gap-report.md; CONTROLS LOG-13). Platform Super Admins and Platform Support, no elevation; company roles are refused (403). Production files: `ApiAdminLog.tsx`, `ApiAdminViews.tsx`; server `src/server/admin.ts`, `src/server/adminlog.ts`.

| Feature | Production | Server | Notes |
|---|---|---|---|
| Platform log | Done | `GET /api/admin/audit` (`from`, `to`, `before`, `action`) | 300 entries a page, newest first; "Load older entries"; an optional range of whole UTC days. Search and the Action filter apply to the entries loaded. An unknown, repeated or malformed filter is refused. Viewing is not audited |
| Chain status | Done | the first page of `GET /api/admin/audit` | "Chain verified" or "Chain broken at entry N" chip; "Check an export", "Checkpoints" and "Verify a checkpoint" (LOG-05). No separate chain-integrity tab |
| Export requests (owner decision 2026-12-05) | Done | `POST /api/admin/audit/export-requests` (ask), `GET /api/admin/audit/export-requests` (list), `POST /api/admin/audit/export-requests/<id>/download`, `POST /api/admin/audit/export-requests/<id>/withdraw` | Every export below is first a request (what, the days or the format, a reason of 10+ characters; no elevation), approved under Requests by a different elevated super admin within 24 hours (`platform-audit-export`). Only the requester downloads it, once, within 24 hours of the approval, from the Export requests tab. Recorded: `approval.platform-audit-export.*` and `platform.export.downloaded`; each file's own entry below is written when it is made |
| Export (CSV, a range of days) | Done | an export request (`what: "log"`) | GAP-082: every entry of the range, at most 50,000, recorded as `adminlog.exported` at the download; the last line is the chain head (GAP-069) |
| RoPA register | Done | `GET /api/admin/audit/ropa`; an export request (`what: "ropa"`, JSON or CSV) | Read-only: kept with the code (`src/data/platform.json`, `ROPA`), changed only by a reviewed release; a draft for the data protection officer's review. JSON and CSV exports are recorded as `ropa.exported` at the download; the CSV cells go through `csvCell` |
| Evidence package | Done | an export request (`what: "package"`) | A range of whole UTC days (at most 50,000 entries, oldest first), the RoPA register, the SHA-256 of each, the chain's verification and head, as one JSON file. Recorded at the download as `evidence.package.generated` with the reference (`PEXP-<UTC minute>-<6 hex>`), the range, the count and both digests. Neither stored nor signed; the packages list is those entries (`GET /api/admin/audit?action=evidence.package.generated`, newest 300) |
| Tenant and lawful-basis filters, RoPA activity per entry | Demonstration only | none | Platform entries carry no tenant, lawful basis or data categories in production |
| Reset demo data | Demonstration only | none | |

