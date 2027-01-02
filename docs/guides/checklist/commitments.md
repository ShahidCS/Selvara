# Commitments module checklist

> **The incident clock moved to the Incidents module** ([incidents](incidents.md)). This page has no clock, banner, incident tile or history any more; it links to Incidents for people who open that module. Wherever the text below speaks of an incident, it describes v0.9.0 and earlier. The routes `POST ws/incidents` and `POST ws/incidents/close` are gone.

Source: lines 3479-3495 (`INCIDENT`, `STANDARD_TERMS`, `REND.commitments`, incident and contract functions). React: `CommitmentsModule.tsx`, `commitments/CommitmentLayers.tsx`, `src/features/commitments/services/commitments.ts`. State: `src/lib/trustData.ts` (`INCIDENT`, `STANDARD_TERMS`, seeded from `src/data/trustSeed.json`). `DATA.commitments` already existed.

| source feature | source lines | React file | status | notes |
|---|---|---|---|---|
| Incident banner (started time, 48h notice text, Close incident) | 3482 | `IncidentsModule` | moved | the 48 hours are the first notification rule there (`START_RULE`) |
| Commitments table + "Run contract analysis" | 3484 | `CommitmentsModule` | done | |
| Standard terms table | 3485 | `CommitmentsModule` | done | |
| Page action Import contract | 3487 | `CommitmentsModule` | done | Start incident moved: Report an incident in My Work, New incident in Incidents |
| Start incident modal (summary), danger button, log `incident.started`, toast | 3489-3490 | `ReportIncidentPage` | moved | logs `incident.reported` |
| Close incident: log `incident.closed`, toast | 3491 | `ReviewTab` | moved | needs a second person |
| Contract analysis modal (4 findings, draft disclaimer), log `contract.analysis.run` | 3492 | `openAnalysis` | done | static synthetic result |
| Import contract modal, "Contract name is required.", default detail "Imported contract", status Review, log `contract.imported` | 3493-3494 | `ImportContractForm` | done | |

## Open questions
1. Source also called `adminLog("incident.started", summary, {categories:["Incident"], basis:"Legal obligation"})` (platform admin chain). No `adminLog` exists yet in `src/lib` (AdminLog module is another phase); only a comment marks the spot in `CommitmentLayers.tsx`. Wire it when that module lands.
2. Incident state is a single global flag (not per tenant), starting/closing are not role-gated, and the clock is only a start timestamp (no countdown or notification).
3. Source logs the raw (untrimmed) summary or "incident drill"; ported with clamp(200).
4. Analysis findings are fixed text containing "Globex"/"one MSA", not computed from DATA.commitments.

## Security notes
* Starting/closing an incident and importing contracts are UI-only gated. The API must restrict them, use server time for the breach clock, and write the incident to an immutable log (legal obligation).
* Contract data is confidential: tenant isolation and authorization on the API; no contract files are uploaded or parsed in the prototype.
* Analysis output is advisory ("Legal review required"); it is not a legal determination. All text renders as React text; inputs clamped.

## Hardening (docs/security/SOD_MATRIX.md, owner decision 2026-11)
**What changed vs the prototype:** starting the incident clock, closing the incident and importing a contract need admin/owner (`assertRole` -> `SodError`; buttons disabled with the reason "Only admin or owner can start or close an incident."). Start and close both write the company's audit log (`incident.started`, `incident.closed`). In production the server writes them only to the company's own log, never to the platform's log (GAP-059); only the demonstration also adds them to its admin log (`adminLog`, same categories and basis). The actor is recorded (`INCIDENT.startedBy` shown in the banner, `closedBy`); starting while active and closing when none is active are refused. OQ 1 (adminLog) and the "not role-gated" part of OQ 2 are resolved.

**Security notes (additions):** the incident is a single global flag (no per tenant); the real API must use server time for the clock, tie it to the tenant and write the immutable legal-obligation log entry itself.

> Wave F update: a summary strip (commitments, standard terms, incident mode) sits above the tables.

**Phase 3c-1**: the Commitments table has the toolbar Export (id, commitment, detail, status, reviewed by). The server builds the file from the module's own list for that person (an External Auditor: only within a live engagement, and only what it shares), with the table's tab, search and filters, formula-safe cells, credential-named columns and secret-looking values kept out, and records `data.exported`. Default permission: Company Admin and Owner where the role opens the module (Team & Rules › Export permissions). No step-up by default; a company admin may add one at once (Team & Rules › Export permissions › Step-up before export).

**Phase 3c-1c**: an export whose cells hold a value that looks like a secret is refused with how many values and where (column and record id, never the values) and goes to a company admin's review (Team & Rules › Export permissions › Flagged exports: allow once, refuse, block the person or the company); a credential-named column is still left empty. A list longer than the store's 5,000 records warns that the file stopped there.
