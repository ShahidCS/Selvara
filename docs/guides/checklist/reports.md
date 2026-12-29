# Reports module checklist

> **Wave C update.** The page starts with a KPI strip, and the readiness trend is the shared line chart (caption, summary and data table).

Source: lines 3496-3525 (`REPORT_FREQ`, `SCHED_PACKS`, `REND.reports`, generate/schedule functions). React: `ReportsModule.tsx`, `reports/ReportLayers.tsx`, `src/features/reports/services/reports.ts`. State: `src/lib/trustData.ts` (`SCHED_PACKS`, `REPORT_FREQ`). `DATA.reports` already existed.

| source feature | source lines | React file | status | notes |
|---|---|---|---|---|
| Readiness trend (6 fixed points + current compliance) with month labels and "% now" tag | 3503, 3506 | `ReportsModule` | done | `metrics().compliance`, `TrendChart` |
| Scheduled packs table (freq + detail, recipients, next, remove x) | 3507 | `ReportsModule` | done | |
| Stored reports table + "Generate now" | 3509 | `ReportsModule` | done | |
| Page action "New schedule", "Add" and "Schedule" buttons | 3507-3510 | `ReportsModule` | done | |
| Generate: plain-text draft download `<slug>.txt`, log `report.generated`, toast "Generated <name> (demo)" | 3511 | `svc.generateReport`, `ReportsModule.generate` | done | text only (no HTML), file name via `safeFileName`; toast changes if download blocked |
| Schedule modal: pack select, frequency (default Monthly), "Send on" , Custom field only for Custom, recipients, draft notice | 3512-3518 | `ScheduleForm` | done | |
| Save schedule: upsert by name, detail = custom or day, recipients default "—", next "Scheduled" ("—" for On demand), log `report.scheduled`, toast | 3519-3523 | `svc.saveSchedule` | done | |
| Remove schedule: log `report.unscheduled`, toast | 3524 | `svc.removeSchedule` | done | |

## Open questions
1. The "Send on" field is hidden when frequency is "On demand", but `REPORT_FREQ` has no "On demand" option, so that branch (and `next:"—"`) is unreachable from the UI. Ported as-is.
2. Seed `SCHED_PACKS` names ("Board security pack", ...) do not match `DATA.reports` names, so scheduling a stored report adds a new row rather than updating a seeded one; "Audit evidence pack" (frequency "On demand") cannot be recreated.
3. Recipients are free text (names, groups, emails) with no validation; "Next" never shows a real date.
4. "Generate now" produces a placeholder text file, not the real report. Board pack (Overview) is the only generated HTML document (`features/overview/lib/boardPack.ts`, esc()).
5. The trend baseline numbers are hard-coded.

## Security notes
* Reports and distribution are UI-only gated (no role gate in source). The API must generate reports with the caller's permissions, restrict who may schedule distribution, and validate/limit external recipients (data-leak risk when emailing packs).
* Generated file is plain text containing only the report name and a timestamp; no user HTML is embedded. Any future HTML report must escape all values with `esc()` and open via blob URL as the board pack does.
* Download file name is sanitised; recipients/detail are clamped and render as React text.

## Hardening (docs/security/SOD_MATRIX.md, owner decision 2026-11)
Services throw `SodError`; `wsLog` kept; external distribution uses `lib/approvals.ts` (`ApprovalsPanel` "External distribution awaiting a different admin").

**What changed vs the prototype**
| Area | Prototype | Now |
|---|---|---|
| Schedule / remove / generate | ungated | admin/owner (`assertRole`), buttons disabled with the reason for others |
| External distribution | saved at once | recipients are external unless a known internal group (Board, Exec team, Risk Committee, ...) or an address on the workspace's own email domain (deny by default); an external schedule is a request that a DIFFERENT admin approves (owner/admin initiate, approver role admin); nothing is saved or distributed until then; internal-only schedules save at once; the row shows "External, approved by <name>" |
| "On demand" frequency (OQ 1, unreachable) | branch existed but `REPORT_FREQ` lacked it | "On demand" appended to `REPORT_FREQ` in `lib/trustData.ts` (minimal fix); "Send on" is hidden and detail empty for it, next = "—" |

**Resolved open questions (owner decision):** OQ 1. Still open: OQ 2-5.

**Open question added:** the internal-group list and the "own email domain" test are a heuristic for free-text recipients (see `externalRecipients` in `features/reports/services/reports.ts`); the real API must validate recipient addresses against the tenant's directory and block external ones without approval.

**Security notes (additions):** changing an existing external schedule creates a new pending request; the previous approved schedule stays active until the new one is approved (the pending one is not applied in place).

**Segregation-of-duties fixes (docs/rbac-gap-report.md)**: the company's own email domains come from members with internal roles only (Company Admin, Owner, Risk Analyst, Member); a recipient at an External Auditor's or Vendor Contact's domain is external and needs a different admin's approval, in production and the demonstration (GAP-003). Still open: one admin can change an auditor or vendor contact to Member, which makes their domain internal (GAP-092, Low); verified company domains would close it.

**Low batch 7b (GAP-092, owner decision: a verified-domains request needs a second admin)**: the company's own email domains are now only the verified ones on Reports (Company email domains): a Company Admin asks to verify a domain and a different Company Admin approves it in the approvals panel (four-eyes `report.domain`, 24 h, never a public mail provider, at most 20). A member's address no longer makes a domain internal (before, an outside address given an internal role did). Removing a domain is immediate, with a reason. A schedule sent inside the company is re-checked against the domains as they are now: one whose recipients are no longer all inside shows Held and is never sent until scheduled again (with a different admin's approval). With no verified domain every address is external (deny by default). Audited: `report.domain.requested`, `approval.report.domain.*`, `report.domain.verified`, `report.domain.removed`. The domains Team & Rules accepts requests to join from (EDGE-20) are a separate list and unchanged.

**ISO 27001 Statement of Applicability (BP-006, production)**: the report has one line per requirement of the framework: applicable or not, the justification (the recorded reason with who and when, or "No exclusion recorded"), linked controls, status and control owner, and a flag where there is neither a control nor an exclusion. Its header gives the framework, edition, date and counts, and says that it is a draft pending review. The Controls module's own export is the Control list.

**Report packs and the export permission (owner decision of 2026-12-29)**: a pack follows the export permission of the data it holds (SOD_MATRIX section 18). On Reports, a pack the person may not export has Generate now and Schedule disabled, with the reason under its name; the Access recertification pack asks for a fresh confirmation (Access is on the step-up list by default); a value that looks like a secret refuses the pack for a company admin's review. A schedule is held, with the reason, once the person who set it up may no longer export its data. The board pack on Overview names risks, issues and audits only for the areas the person may export; the others are totals with the reason.
