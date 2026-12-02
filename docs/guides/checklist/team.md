# Team & Rules (Phase 3; was "Team & Settings")

> **Wave E update.** Members are a data table (the row opens the person page) and inviting is a page (`/ws/team/invite`). The role-change and approver dialogs and the privileged-role approval are unchanged.

| Source feature | Source lines | React file | Status | Notes |
|---|---|---|---|---|
| Seeds (`TEAM_SETTINGS`, `USER_ROLES`) | 3673, 1012 | `src/data/teamSeed.json`, `src/data/userRoles.json`, `services/team.ts` | Done | Approver "S. [name]" anonymised to "J. Avery" |
| Views members / settings / gates / perms | 3672-3679 | `TeamModule.tsx` | Done | `useModState("team.view")`; unknown -> members |
| Members table (first 8 people, MFA chip, Open -> person drawer) | 3681 | `TeamModule.tsx`, `people/PersonDrawer.tsx` | Done | Reuses `openPersonDrawer` |
| Invite member modal, "Enter a valid email address.", wsLog `member.invited`, toast | 3676, 3694-3695 | `team/TeamForms.tsx` (`InviteForm`) | Done | No member is created (source) |
| Review cycles & SLAs: two selects (toast on change), two text inputs (apply on change), Save settings (wsLog `team.settings.saved`) | 3682-3688 | `team/SettingsTab.tsx` | Done | Inputs commit on blur/Enter (native `change`); `maxLength` 40 |
| Approvers table + Remove, Add approver modal ("Name is required."), wsLog `procurement.approver.added` | 3689, 3696-3697 | `TeamModule.tsx`, `TeamForms.tsx` (`ApproverForm`) | Done | |
| Security baseline list | 3690 | `TeamModule.tsx` | Done | |
| Permissions matrix (roles x spaces, All chip / "n modules" / "—", Platform tenant) | 3691-3692 | `TeamModule.tsx` | Done | Added `scope="col"` |
| "Reset demo data" confirm modal + `resetDemo` | 4269-4270, 757 | `team/ResetDemo.tsx` (`openConfirmReset`) | Done | Exported for the Audit Logs module (Phase 4); the source shows the button only there (line 4175). Not wired into Team. Uses `resetPersisted()` then full reload at `/ws/overview` |

## Open questions
1. The source has no role gate inside Team; `teamCanManage` (= module access, deny by default) was added and makes settings read-only / hides Invite, Add approver, Remove, Save for others. Currently identical in effect.
2. Removing an approver had no wsLog in the source; `procurement.approver.removed` was added (audit gap).
3. SLA fields are free text with no validation (e.g. empty is accepted); only length-capped.
4. Remove approver has no confirmation; baseline list is read-only.
5. Invitation logs the invitee's email (PII) in the audit log, as in the source.
6. Members tab always lists the first 8 people, labelled "Active" regardless of status.
7. `resetDemo` does not reset the in-memory audit log other than by reloading the page; role/theme/collapsed are the only persisted prefs.

## Security notes
UI gate only: the API must authorize settings changes, approver changes and invitations (tenant admin), generate single-use expiring invitation tokens, validate the invited role server-side (never trust the client-chosen role) and write audit entries. The permission matrix is informational (the source labels it "server-side permission model" but it is enforced by the client route guard only). Reset uses a constant in-app path and clears only the UI-preference key; no user value is reflected into the URL.

---
## Hardening vs prototype (SOD_MATRIX) - supersedes the Open questions above where they conflict
**What changed**
- `teamCanManage` = admin/admin2 only; every mutation asserts `admin` in `services/team.ts`.
- **Invite**: role validated against `USER_ROLES` (no silent fallback). A privileged role (admin, owner, super*) goes through the approvals engine (`team-invite`, approver `admin`, a different admin) before the invitation is issued. Invitation links expire after `SOD.INVITE_TTL_H` (72 h): expiry shown in a new Invitations table, expiry audited (`member.invitation.expired`), revoke action audited. Duplicate pending invites refused.
- **Roles**: new "Role" action per member (`changeMemberRole`). Nobody changes their own role (button disabled with reason); granting or taking away a privileged role (admin, owner) needs a second admin (`team-role`, forbid subject and requester; the server's `roleChange` in `src/server/core.ts` applies the same rule), so one admin cannot demote another alone; the last remaining Company Admin cannot be demoted (also enforced on offboarding in People). Members table now shows a Workspace role column (`lib/teamRoles.ts`).
- **Approvers / SLAs / review cycles**: admin required and audited with before/after in the service (`team.setting.changed`, `procurement.approver.added|removed`); the last approver cannot be removed. Single approval is enough. `team/SettingsTab.tsx` was not modified by this work (the password-policy section belongs to another change).
- MFA reset of a member goes through the person drawer (same four-eyes flow as People).

**Security notes (additions)**: invitation tokens must be single-use, hashed at rest and expire server-side; this demo creates no token. Role changes and the last-admin rule must be enforced atomically by the API.

**Company time zone (WS7)**: Team & Rules has a Time zone setting (production: its own tab; the demonstration: Settings). A company admin sets the company's default IANA zone or clears it; the server refuses other roles (403) and unknown names (400) and audits `team.time_zone.changed` with before and after; every member receives it with the session. Each person may choose their own on Your account (`PUT /api/me/time-zone`, audited `account.time_zone.changed`).

**Conflicts resolved by owner decision**: old Open question 2 (no wsLog on approver removal) done; the "no role gate" note replaced by admin-only.

**Open questions**: (1) Seed people have job titles only; workspace roles are a demo mapping (U-01, U-05 Company Admin, U-02 Owner). The signed-in personas (Jordan A., Casey Morgan) are not rows in the workforce list, so the self-role rule is exercised by logic, not by demo data. (2) No UI to remove a member from Team (offboarding is in People). (3) Baseline list has no editor; if added it must follow the same admin + audit rule.

**Security batch 1 (docs/rbac-gap-report.md)**: 'Export selected' in a register table records the export before the file is built: production through `POST /api/ws/exports` (the server checks the row count against the records the person may see and words the entry itself; a refusal stops the download), the demonstration in its own log. The member and invitation tables log `team.members.exported` and `team.invitations.exported`, for company admins only, like the lists (GAP-066).

**Phase 3a (WS3, owner decisions D6, D8, D10)**: No floating selection bar and no 'Export selected' (it replaces the batch 1 'Export selected' recording above). The table's one Export is in its toolbar for the roles in the company's export permission for this module (Team & Rules › Export permissions; default Company Admin, Owner and External Auditor where the role opens the module): the server builds the file from the list it would show the person, with the table's filters, formula-safe cells and the name `company-dataset-UTC time.csv`, and records `data.exported`. The demonstration build runs the same rules over the rows in the tab. Members and invitations are personal data: Export asks for a code from the authenticator app or a passkey. New tab **Export permissions**: narrowing applies at once; widening is a request another company admin approves (the requester may only withdraw it).

**Phase 3c-1 (owner decision D1 of phase 3)**: Export permissions has a second part, **Step-up before export**: which exports ask for a code from the authenticator app or a passkey. Default: personal data (access, people and devices, team members and invitations, the audit log and its evidence package, RoPA) and, from 3c-1b, the workspace's configuration. Adding an export applies at once (`export.stepup.tightened`, before and after); taking one off is a request (`export.stepup.relax`) a different company admin approves (`export.stepup.relaxed`); the requester may only withdraw it; one waiting request at a time; a reason of at least 10 characters. The requests list shows widenings and step-up requests together. The server decides every export from the setting (an unknown export, or a missing or malformed setting, keeps the default).

**Phase 3c-1b**: the Requests tab (four-eyes requests) has the toolbar Export under its own export permission, Four-eyes requests (request, kind, title, requested by, status, requested, expires, decided by; names only, never the reasons). Company admins only (no other role opens the module); the server builds the file from the module's own list, asks for a fresh code from the authenticator app or a passkey first (on by default; Team & Rules › Export permissions › Step-up before export), keeps credential-named columns and secret-looking values out, and records `data.exported` (category Security). Default step-up list now also holds Integrations, API keys, Webhooks, Assistant agents, Invoices and Four-eyes requests.
