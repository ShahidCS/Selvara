# Controls module checklist

> **Wave B update.** The control and test drawers are now pages: `/ws/controls/:id` and `/ws/controls/test/:id`. Add custom control, Build custom test and Request exception are form pages (`/ws/controls/new`, `/ws/controls/test/new`, `/ws/controls/:id/exception`). Wherever this checklist says "drawer", read "the page". Attestation, mapping, status change and the approve or reject of an exception remain dialogs. Leaving a form with typed work asks first.

Source: `Assurance-GRC-Portal.html` lines 1599-1702. React: `src/features/controls/ControlsModule.tsx`, `controls/{useControlDrawer,useTestDrawer,createModals,modalForm}.tsx`, `src/features/controls/services/controls.ts`.

| source feature | source lines | React file/component | status | notes |
|---|---|---|---|---|
| Module state CTRL (q, status, fw, page, per=10, view) | 1600 | ControlsModule `useModState("controls.*")` | done | persists across navigation; page clamped to last page |
| Seg tabs Controls / Tests / Matrix | 1602 | ControlsModule `seg` | done | role=tablist/tab, aria-selected |
| Per-view page actions | 1603-1605 | ControlsModule `acts` | done | |
| Frameworks button -> `/ws/frameworks` | 1603 | `useGo` | done | |
| Controls view: search (resets page) | 1611 | ControlsModule | done | added `aria-label` |
| Framework select (All frameworks / FW_ID) | 1612 | ControlsModule | done | |
| Status filter chips (All/Pass/Needs evidence/Fail, icons) | 1657-1658 | ControlsModule | done | aria-pressed |
| Count tag (`n control(s)` + ` mapped to <fw>`) | 1667 | ControlsModule | done | |
| Filtering (status, fw map, text over id/title/owner/domain) | 1659 | ControlsModule | done | |
| Empty state + Clear filters (q, status, fw) | 1668 | `Empty` | done | page not reset, clamp handles it as in source |
| Controls table, clickable rows | 1669-1670 | ControlsModule | done | rows keyboard accessible (Enter/Space) |
| fwChips (6 + "+N" tag with title) | 1661-1664 | `FwChips` | done | |
| Pager (Showing x to y of n, Prev/Next, disabled) | 1671 | ControlsModule | done | |
| Tests view: table, count tag `n tests` | 1630-1631 | ControlsModule | done | |
| Result chip mapping (Pass/Fail/else Needs evidence) | 1631 | `testChip` | done | |
| Sync all tests | 1641 | `svc.syncAllTests` | done | wsLog tests.synced + toast |
| Build custom test modal + validation "Test name is required." | 1642-1648 | `createModals.openCreateTest`, `svc.createTest` | done | every control that is not archived is offered, as ID and title; TESTSEQ starts at 6 (module counter in service); defaults "Custom"/"Custom condition"/"Needs data"/"On demand"/"Not yet run" |
| Matrix view table (5 frameworks, "—" for none) | 1651-1652 | ControlsModule | done | |
| Export matrix CSV | 1653-1656 | `svc.exportMatrix` | done | filename kept; cells via `csvCell` |
| Export Control list CSV | 1618-1620 | `svc.exportControlList` | done | `control-list.csv` (was "Export SoA", BP-006: the Statement of Applicability is a report); cells via `csvCell` |
| Add custom control modal + validation "Control title is required." | 1621-1629 | `createModals.openCreateControl`, `svc.createControl` | done | id prefix from capital letters of domain (max 3) + count+1; status "Needs evidence", custom:true; owner fallback "Unassigned" |
| Control drawer (status, Custom tag, meta, attestation, mappings, linked tests, rationale) | 1673-1685 | `useControlDrawer.openControlDrawer` | done | exposed as `useControlDrawer()` |
| Linked test row -> closes drawer, sets view to tests, opens test drawer | 1682 | same | done | view set via `setModState("controls.view","tests")` |
| Record attestation modal + "A statement is required." | 1686-1693 | `AttestBody`, `svc.attestControl` | done | reopens control drawer afterwards |
| Add mapping modal + "Requirement code is required." | 1694-1698 | `MappingBody`, `svc.addMapping` | done | |
| Create Tasklane ticket (random SEC-xxxx, demo toast) | 1699 | `ctrlJira`, `svc.createTicket` | done | |
| Export workpaper txt | 1700-1702 | `ctrlWorkpaper`, `svc.exportWorkpaper` | done | |
| Request evidence button (toast, close) | 1684 | drawer footer | done | |
| Test drawer (logic, items, supported controls, meta) | 1632-1638 | `openTestDrawer`, `useTestDrawer()` | done | |
| Test: Run now | 1639 | drawer footer, `svc.runTest` | done | |
| Test: Deactivate | 1640 | drawer footer, `svc.deactivateTest` | done | |
| Audit log entries (control.*, test.*, tests.synced, controls.*.exported) | various | `wsLog` calls | done | |

## Open questions

1. Default owner in "Add custom control" is the synthetic `J. Avery` (the source default was a real person's name).
2. Source CSV exports quoted only cells containing `",\n` and had no formula guard; the port uses `csvCell` (guide rule 7), so every data cell is quoted and `=+-@` prefixes get an apostrophe. Header row is unquoted as in source.
3. The linked-test row in the control drawer sets `CTRL.view='tests'` without re-rendering in source; in React the Controls module switches to the Tests view whenever it is next shown (same persisted-state semantics). If opened from Frameworks, the next visit to Controls lands on Tests.
4. The test drawer for a test with no `items` renders an empty table (no empty-state copy in source).
5. Tests created with result "Needs data" display as "Needs evidence" (source mapping), kept as is.
6. Control/test drawers are snapshots taken at open (as in source); they do not live-update while open.

---
## Hardening update (docs/security/SOD_MATRIX.md section 3, Control)
Files: `features/controls/services/controls.ts`, `controls/useControlDrawer.tsx`, `controls/exceptionModals.tsx` (new), `controls/createModals.tsx`, `ControlsModule.tsx`, `src/lib/grcSod.ts`, approvals engine.

### What changed vs the prototype
* Attestation: only the control owner (admin/owner role AND named as the control owner); the "Attested by" name is set from the sign-in, not typed. Others see the button disabled with the reason.
* Manual status: new "Change status" (owner, reason >= 10 chars) only for controls WITHOUT linked automated tests. For tested controls manual override is blocked ("status follows tests"); Run now / Sync all recompute the status from the tests (any Fail -> Fail, all Pass -> Pass, else Needs evidence) and log `control.status.followed-tests`.
* Exceptions / waivers: request (admin/owner) with reason, compensating-control note (>= 20 chars) and expiry (future, <= 12 months); approver via the approvals engine must be admin/owner and not the requester and not the control owner; shown in the drawer with Pending / Approved / Overdue(expired) / Rejected; expiry is audited when the drawer is opened (`control.exception.expired`).
* Create control/test, add mapping, deactivate test: admin/owner; run/sync tests: admin/owner/analyst; Tasklane ticket: admin/owner/analyst. Auditors and employees are read-only; buttons disabled with the reason. Default owner of a new control is the signed-in person.
* New wsLog events: `control.attested`, `control.status.changed`, `control.exception.requested|approved|rejected|expired`.

### Conflicts resolved by owner decision
Prototype let anyone attest and had no status control or exceptions; replaced by the matrix row "Control: attest / change status / accept exception by control owner; exception approver != requester, with expiry and compensating-control note".

### Security notes
* UI gating is not a control. The API must verify control ownership by user id, derive test-driven status server-side, and treat exception approval/expiry as server-owned records (expiry job).
* An approved exception does not change the control status in the demo; it is a separate record shown beside it.

### Open questions
1. Seed controls owned by "J. Avery" are attestable only by the admin persona "Jordan A." (alias match). Admin2 / owner cannot attest them. Intended?
2. Applying `followTests` on Run/Sync may flip seed controls whose status disagrees with their tests; accepted as the intended "status follows tests".

**Segregation-of-duties fixes (docs/rbac-gap-report.md)**: production refuses reassigning a control to oneself (another admin or owner assigns it), and a manual test result is recorded, and the test deactivated, by someone who owns none of the controls the test covers (GAP-005). A manual Pass needs at least one evidence item linked to the control and accepted by someone other than the control owner; without it the owner sets Needs evidence or Fail, and the status dialog says why (GAP-091). Evidence names the controls it supports (Evidence › Edit, "Controls it supports"); changing the links sends accepted evidence back to review. The Pass entry in the audit log names the evidence and who accepted it.

**Security batch 2 (docs/rbac-gap-report.md)**: while an audit engagement's populations are frozen and the engagement is not complete, the controls it shares with its auditor cannot be changed or deleted (GAP-025). The refusal names the engagement and is recorded as `audit.populations.change_refused`; completing the engagement releases the lock. See the audits checklist for what stays allowed.

**Phase 3a (WS3, owner decisions D6, D8, D10)**: No floating selection bar and no 'Export selected' (it replaces the batch 1 'Export selected' recording above). The table's one Export is in its toolbar for the roles in the company's export permission for this module (Team & Rules › Export permissions; default Company Admin, Owner and External Auditor where the role opens the module): the server builds the file from the list it would show the person, with the table's filters, formula-safe cells and the name `company-dataset-UTC time.csv`, and records `data.exported`. The demonstration build runs the same rules over the rows in the tab. Bulk: select controls to **Assign owner** (each through the owner route: never yourself; frozen populations refused; outcome per control). The Control list, matrix and workpaper exports use the same Controls export permission. 'Request evidence' as a bulk action comes with WS4.

**Phase 4 (WS4)**: **Request evidence** on a control opens the evidence request form (the person, the due date, the instructions, optional expected file types) instead of sending the owner a notice; the request page opens afterwards. It is for Company Admins and Owners (analysts no longer request evidence). The Controls table's bulk actions add **Request evidence**: one request per selected control, each checked on its own (the same rules as one, an open request to the same person for the same control is refused), with the outcome for each control.

**Phase 4c (WS4)**: an **External Auditor** sees **Request evidence** on a control shared with their live engagement (the server refuses any other control with "not found"); the request page then opens under Evidence. Their screens offer no bulk actions, but the server applies the same rule to each control of `controls.request-evidence`. The bulk outcome lists a control whose person already has an open request as **skipped**, with a link to that request.

**Phase 4c follow-up (WS4)**: when an External Auditor requests evidence for a control someone already asked the same person about, they join that request (the bulk outcome says "joined ER-n" for that control) instead of a second request. Company admins and owners are still refused with the link to the open request.

**Phase 3c-1**: the Tests table (test, name, source, supported controls, cadence, result recorded, last evaluated, result; never the test's evidence items, which name employees' accounts) and the cross-framework matrix (control, title, domain, status, requirements by framework; the catalogues chosen as columns are part of the view) have the toolbar Export, under the Controls export permission. The server builds the file from the module's own list for that person (an External Auditor: only within a live engagement, and only what it shares), with the table's tab, search and filters, formula-safe cells, credential-named columns and secret-looking values kept out, and records `data.exported`. Default permission: Company Admin and Owner where the role opens the module (Team & Rules › Export permissions). No step-up by default; a company admin may add one at once (Team & Rules › Export permissions › Step-up before export).

**Phase 3c-1c**: an export whose cells hold a value that looks like a secret is refused with how many values and where (column and record id, never the values) and goes to a company admin's review (Team & Rules › Export permissions › Flagged exports: allow once, refuse, block the person or the company); a credential-named column is still left empty. A list longer than the store's 5,000 records warns that the file stopped there.

**Low batch 5b (GAP-006)**: **Run now** and **Sync all** re-evaluate the controls from the results as recorded. They stamp only when a test was last evaluated (`evaluated`), never when its result was recorded (`last`), so an old result never looks new; Sync all still skips integration tests, and an integration's test is recorded only by its sync. The test's page shows **Result recorded** and **Last evaluated**; the Tests list column and the export say **Result recorded** (the export adds **Last evaluated**). `test.run` names the result and when it was recorded. The demonstration does the same.

**A Pass falls with what it rests on (BP-004, BP-007)**: a manual Pass more than 14 days past its next-due day becomes Needs data in the daily job, and its controls follow (`test.result.lapsed`; a Fail stays a Fail; the test page shows "Pass counts until"). When accepted evidence is edited, versioned, gains or loses a file, loses a control link, expires or is deleted, test Passes that name it need data again and a control set to Pass by hand on it alone moves to Needs evidence. While an engagement holds the control frozen its Pass stays, the page says "Held during an audit" with the reason (never to the auditor), and it is decided when the engagement is complete. The demonstration applies the evidence rule to controls without tests; it has no daily job.

**Follow-up fixes of 2026-12-25 (BP-014, BP-015)**: **Archive** shows what is linked and needs a reason (10+ characters); the control leaves lists, counts, coverage, reports and reminders, and stays readable under **Archived**. A test that covers only archived controls takes no run, result, sign-off or frequency change. **Restore** is decided by a second admin or owner within 14 days, and Delete is refused meanwhile. Only a control added by hand that nothing ever used can be deleted. A control's owner gets one grouped notice when their controls start to fail; while the owner is not an active member the Company Admins get it instead, and after an integration sync the person it ran as is told too. The old and new owner are told when it changes hands.

**Who hears of a Pass (owner decisions of 2026-12-29)**: when evidence expires, is changed or is deleted and controls leave Pass, each owner gets one notice that names them; the Company Admins get it when the owner is not active. An owner whose role does not open Controls gets no link and is told whom to ask. A Pass that needs sign-off is a decision in My Work for everyone who may give it, and the Tests list shows **Awaiting sign-off**. It keeps waiting, with a reminder once a week, and the due and overdue notices say that it waits. The tester is told when it is confirmed or returned.

**The last check of a control (owner decision of 2026-12-29)**: when a control's last check is unlinked, disconnected with its integration or deactivated, a Pass falls to Needs evidence, unless other accepted, unexpired evidence from someone other than its owner supports it. A control an engagement holds frozen keeps its status until that engagement completes. The owner is told; the Unlink and Deactivate dialogs say it beforehand. A control restored from the archive whose Pass nothing supports any more falls in the same way, and the restore notice says so. A Fail stays a Fail.

**Exceptions that end by time** are recorded as System in the audit log, whoever opens the page.

**A failing control**: the Status card says why the control fails (a failing test, or marked by hand), lists the open issues linked to it, or says that there is none. Whoever may write issues opens one from there; it takes the name of the control and is linked to it.
