# Policies module checklist

> **Wave B update.** The policy drawer is now a page: `/ws/policies/:id` (record), `/ws/policies/new` and `/ws/policies/:id/edit` (form pages). Wherever this checklist says "drawer", read "the policy page". The short decision dialogs (approve with a reason, submit for named approver, reassign owner, map control, emergency publish) are unchanged dialogs and no longer reopen anything: the page re-renders from the data store. Leaving a form with typed work asks first. See `docs/architecture/DESIGN_SYSTEM.md`, record and form pages.


Source: `Assurance-GRC-Portal.html` lines 2252-2284. React: `src/features/policies/PoliciesModule.tsx`, `policies/PolicyLayers.tsx` (decision dialogs); `PolicyDetail.tsx`, `PolicyFormPage.tsx` (pages), `src/features/policies/services/policies.ts`.
No seed data extraction was needed (`DATA.policies` already exists).

| source feature | source lines | React file/component | status | notes |
|---|---|---|---|---|
| polInit defaults (history, reviewers, mappedControls, acceptance) | 2253 | `features/policies/services/policies.polInit`, on render and drawer open | done | random acceptance count is demo-only |
| Register table (ID, Policy, Version, Owner, Next review, Status, chevron), clickable rows | 2256 | `PoliciesModule` | done | rows keyboard-operable |
| "New policy" page action | 2257 | `PoliciesModule` | done | |
| Drawer "Policy <id>" header, name, status chip, meta grid | 2259-2262 | `PoliciesModule` route `/ws/policies/:id`, `PolicyDetail` | done | |
| Workflow buttons by status (Draft: Submit for review; In review: Approve & publish + Return to draft; else New revision) + Edit | 2260, 2263 | `PolicyDetail` | done | no role gate in source |
| Approvers & reviewers table + "Add approval step" | 2264 | `PolicyDetail` | done | |
| Acceptance ring, `done / required accepted`, "Remind outstanding", or "Acceptance tracking begins once the policy is published." | 2265 | `PolicyDetail` | done | |
| Mapped controls tags / "None mapped" + "Map control" | 2266 | `PolicyDetail` | done | |
| Version history (newest first) | 2267 | `PolicyDetail` | done | |
| Add approval step modal, "Reviewer name is required.", default role "Reviewer", log `policy.reviewer.added`, reopens drawer | 2268-2269 | `AddReviewerForm` | done | |
| Remind outstanding: log `policy.acceptance.reminded`, toast `Reminder sent to N people` | 2270 | `PolicyDetail.remind` | done | drawer stays open |
| Map control modal (all `DATA.controls` ids), dedupe, log `policy.control.mapped`, reopens drawer | 2271-2272 | `MapControlForm` | done | |
| Transition: Active bumps to next whole version "N.0"; others log from → to; log `policy.status.changed`; toast `<name> published|<status lowercased>`; closes drawer | 2273-2276 | `svc.transitionPolicy`, `DrawerBody.transition` | done | |
| New revision: Draft, ver +0.1 + " draft", log `policy.revision.started`, toast "New revision started" | 2277 | `svc.startRevision` | done | |
| New/edit policy form (name*, owner, next review) | 2278-2284 | `PolicyForm` | done | default owner "J. Avery" (anonymised) |
| Create: id `P-(20+n)` padded, status Draft, ver "0.1 draft", log `policy.created`, toast "Policy created" | 2282 | `svc.createPolicy` | done | |
| Edit: log `policy.updated`, toast "Changes saved" | 2284 | `svc.updatePolicy` | done | |
| Validation "Policy name is required." | 2282, 2284 | `PolicyForm` | done | |

## Open questions
1. Approve & publish, Return to draft, New revision, Edit, Map control, Add step: none are role-gated in the source (anyone can approve). Ported as-is.
2. The approver who submits can also approve their own policy; "approval steps" are only a list and are never enforced or recorded as approvals.
3. `New revision` on a version string that does not parse (e.g. "Not started") yields `NaN draft`; the version arithmetic (`parseFloat`) also turns "2.0 draft" into "3.0" on publish. Ported as-is.
4. Edit does not default blank owner/review (create defaults to "Unassigned"/"Not started").
5. Policy id `P-(20+count)` can collide after future deletes (no delete exists today); service bumps until unique.
6. Mapping a control when `DATA.controls` is empty would have pushed `undefined` in the source; now it closes the modal without mapping.
7. After a status transition or new revision the source closes the drawer (does not reopen it). Ported as-is; add-step and map-control reopen it.
8. "Remind outstanding" sends nothing (toast only) and the acceptance numbers are random demo values.

## Security notes
Enforced by the UI (must also be enforced by the API):
* Policy names, owners, reviewers, history and mapped control ids render as React text only; the source built HTML strings with ids interpolated in inline handlers (all removed).
* `clampText` + `maxLength` on name (160), owner (80), next review (40), reviewer (80), role (60). Mapped control must be one of the ids in `DATA.controls` (enum check). Missing policy ids render "Policy not found.".
* Every `wsLog` from the source is kept (`policy.created|updated|status.changed|revision.started|reviewer.added|control.mapped|acceptance.reminded`), actor from `getMe()`, history "by" from `getMe().name`.
* Service errors show a generic toast.

Must be enforced by the real API:
* Separation of duties and RBAC for submit / approve & publish / return to draft / edit / map. The prototype has no gate and lets the author approve their own policy; the API must restrict approval to named approvers and record immutable approval evidence.
* Server-owned version numbering, timestamps and acceptance counts; "Remind" must be rate-limited server-side and send to real recipients only.
* Version history must be append-only and tamper-evident; published versions should be immutable (a revision creates a new draft).
* Policy text/titles must continue to be rendered as text; if rich-text policy bodies are added, sanitise server-side and render through a vetted sanitiser.

---
## Hardening update (docs/security/SOD_MATRIX.md sections 3 and 5)
Files: `features/policies/services/policies.ts` (rules + audit), `policies/PolicyLayers.tsx`, `PoliciesModule.tsx`, shared `src/lib/grcSod.ts` (new, add-only helpers), approvals engine `src/lib/approvals.ts`.

### What changed vs the prototype
| Prototype | Now |
|---|---|
| Statuses Draft / In review / Active; any user could submit, approve or edit | Draft -> In review (NAMED approver) -> Approved (immutable, effective date) -> Published (`status` "Active") -> Review due (derived from next-review date, never stored) |
| "Approvers & reviewers" list, never enforced; "Add approval step" | Removed. One named approver per version, chosen from workspace people with role admin/owner who are not the author or any editor |
| Anyone could edit | Only the policy owner (creator) edits content; admin may reassign ownership to an admin/owner successor with a reason (logged); admin cannot reassign to self |
| Approve & publish in one click by anyone (incl. the submitter) | Approve and Publish are two audited steps by the named approver; `assertNotSelf`-style check against author and all editors (`whyCannotApprove`/`whyCannotPublish`); UI buttons disabled with the reason |
| `parseFloat` version arithmetic ("NaN draft") | Explicit minor bump after the highest number ever used (4.2 -> 4.3, new policy 0.1, first approval 1.0). Old versions become Superseded and stay in the version history |
| Editing a published policy changed it in place | Editing an Active policy creates a NEW draft version (with a mandatory change reason); the published version stays untouched and visible until the new one is approved and published |
| Employees saw the same buttons | Members/auditors read-only; Members can acknowledge the published version; policy form has no owner field |
| none | Change log (date, version, who, what, why) and version history (author/last editor, approver, effective date, why) |
| none | Emergency change (admin only, justification >= 20 chars): publishes immediately, creates exception `PX-n` + an approvals-engine request (`policy.emergency`) that a different admin/owner (not the publisher, not an author) must approve within 5 business days; banner in the drawer and chip in the register ("approval pending" / "OVERDUE"); approve or reject, audited. A rejection, or no decision by the end of the 5th business day (the request expires then), takes the emergency version out of force for good: the latest earlier version that was properly approved is live again or, with none, it returns to draft (GAP-017). The person who published it and the policy owner are told of the approval, the rejection or the lapse, never the person who decided |
| none | An emergency change and its version are tied by the exception's id (`lib/policyEmergency.ts`), and a new draft, like an emergency change that returns to draft, takes the number after the highest one ever used. An emergency version in force without an approval: a warning on the policy and a My Work task for every Company Admin, who puts the last approved version back in force or starts a normal approval of the text, with a reason (`approved.restored`, `approval.started`). The person who published the emergency change never approves that draft; its owner has a task to submit it; the admins' task comes back when it returns to draft without an approval or no longer has the text in force |
| none | While an emergency change of a policy waits for its retrospective approval, **Emergency publish** is refused for that policy, for every admin (`emergencyWaitingBlock`); the button and a line under it name the waiting change, its deadline, who decides it and what to do if its text is wrong |
| none | After an emergency change was rejected or ran out, **Emergency publish** is refused for that policy until a version has been approved by its named approver and published (`emergencyRepeatBlock`); the button and a line under it say why |
| none | Written text is needed to submit, approve or publish a version, as an emergency change too (`lib/policyText.ts`); a link alone is not enough. A draft is saved without it; the form says so |
Every transition calls `wsLog` with policy id and version: `policy.created|draft.created|draft.saved|submitted|approver.named|returned|approved|published|emergency.published|exception.approved|rejected|owner.reassigned|control.mapped|acceptance.reminded|acknowledged`. Services throw `SodError`; the UI shows its message as a toast (any other error shows the generic message).

### Conflicts resolved by owner decision (SOD_MATRIX replaces prototype)
* Prototype: submitter may approve own policy. Decision: never. Prototype "Edit" for all: creator only. Prototype "N.0 on publish": minor bump. Board spec says owner = approver is not forbidden; the matrix forbids author/last editor as approver, so owner = approver is refused.
* Board statuses (Awaiting approval, Annual review) are not adopted; "Review due" is a derived chip within 30 days of the next review date.

### Security notes
Enforced in the service layer (mock) and mirrored in the UI; the real API must enforce again:
* Role gates (`admin`/`owner` write, employee/auditor read), creator-only edit, named-approver-only approve/publish/request-changes, author/last-editor exclusion, effective-date gate on publish, admin-only emergency publish and reassignment, retrospective approval by a different person.
* Approved/published versions are never mutated: edits go to a new draft version. In the demo this is a service rule; the API must store versions append-only and hash them.
* Approver/successor eligibility is derived from the persona role table; the API must use real user ids and role membership, not display names. Name matching uses `samePerson` (lib/grcSod.ts), stricter than `isSamePerson` because seed names ("J. Avery") and personas ("Jordan A.") differ.
* Policy text is plain text rendered as React text (clamped to 8000 chars). No HTML. Acknowledgement is bound to the exact version (`lib/me.ackOf`).
* The 5 business day deadline is calculated client-side (weekends only, no holiday calendar); the server must own the clock and the reminders/escalation.
* Approval of a normal version is stored on the version record (named approver + reason + date), not in the approvals queue; only the emergency exception uses the engine (decided to avoid creating engine records during render of migrated seed data).

### Open questions
1. Seed "In review" policies have no named approver (owner is a non-manager persona, e.g. P. Nair); an admin must reassign ownership to progress them. Acceptable?
2. Persona "Jordan A." (admin) is the seed's "J. Avery"; matched by `samePerson`. Fix the persona name in `roles.json` or keep the alias rule?
3. Acceptance counts remain random demo values (the Policies drawer ring); the Me workspace holds real per-user acknowledgements.
4. Remarks/collaborators/policy library from `docs/architecture/SPEC_BOARDS.md` section 2 are not part of this change.

> Phase 5 update: the named approver can delegate the slot for up to 14 days to another admin or owner (see `docs/security/SOD_MATRIX.md` section 9). A delegate may approve, publish or return the version to draft for them, never as the author or a last editor; the version history shows "<delegate> for <named approver> (delegation)".

**Segregation-of-duties fixes (docs/rbac-gap-report.md)**: the policy owner never approves or publishes their own policy, checked again at approve and publish; offboarding that hands a policy to the named approver of its version in review (or approved), or reassigning an approved version to its approver, returns that version to draft (GAP-016). Emergency changes: see the row above (GAP-017); the demonstration now records the published 1.0 for an emergency change on a 0.x draft, as production does.

**Security batch 2 (docs/rbac-gap-report.md)**: while an audit engagement's populations are frozen and the engagement is not complete, the policies it shares with its auditor cannot be changed or deleted (GAP-025). The refusal names the engagement and is recorded as `audit.populations.change_refused`; completing the engagement releases the lock. See the audits checklist for what stays allowed.

**Phase 3a (WS3, owner decisions D6, D8, D10)**: No floating selection bar and no 'Export selected' (it replaces the batch 1 'Export selected' recording above). The table's one Export is in its toolbar for the roles in the company's export permission for this module (Team & Rules › Export permissions; default Company Admin, Owner and External Auditor where the role opens the module): the server builds the file from the list it would show the person, with the table's filters, formula-safe cells and the name `company-dataset-UTC time.csv`, and records `data.exported`. The demonstration build runs the same rules over the rows in the tab.

**WS6: read before acknowledging or deciding (SOD_MATRIX section 5.1, CONTROLS ACC-35; drafts for compliance review)**

| Requirement | Where | Status | Notes |
|---|---|---|---|
| "Read & acknowledge" opens an in-app viewer: the approved version, its number, owner and approval date | `components/kit/PolicyViewer.tsx` (`openPolicyReader`), `services/policyReading.ts` (`readPolicy`); server `POST ws/me/policies/:id/view` | Done | Also from My tasks and the policy's own page; "Read" after acknowledging |
| Acknowledge disabled until the text is scrolled to its end; enabled once shown when the text is short | `PolicyViewer.tsx` (`lib/policyReading.ts` `scrolledToEnd`; a latched check on scroll and resize) | Done | The text box is focusable (End, Page Down); the disabled buttons are described by the gate text (`aria-live="polite"`). A usability aid: the server's served record is the control |
| Remarks visible to the owner | server `POST ws/me/policies/:id/remarks`; owner card "Remarks and concerns" on `PolicyDetail.tsx` | Done | Writer and current owner only (anyone else: 404) |
| "Raise a concern" (text required) notifies the owner and sets "Concern raised"; the owner responds; the thread is kept with the version | server `POST ws/me/policies/:id/concerns`, `POST ws/me/feedback/:id`; `PolicyViewer.tsx` (`openFeedbackReply`) | Done | At least 10 characters; the text never goes to the audit log |
| Staff can't reject a published policy | `lib/policyReading.ts` `policyRejectBlock` (`STAFF_REJECT`), server `reject` | Done | |
| Recorded: user, policy id, exact version bound to a content hash, server time | server `policyReading.ts` `recordAck` (kind `policy-ack`) | Done | Once per person, version and hash |
| A new published version resets acknowledgements; old ones kept | server `ackOf` keyed by version and hash | Done | |
| Approver: the same viewer with a diff against the previous version | `PolicyViewer.tsx` (`openPolicyViewer`), `lib/textDiff.ts`; server `review` | Done | Switch "Mark the changes against v..."; added and removed lines labelled for screen readers |
| After scroll to end: Approve; Reject (reason ≥ 15); Request changes (comment); Save and decide later (private draft) | `PolicyViewer.tsx`; server `approve`, `reject`, `return`, `defer` | Done | Request changes needs at least 10 characters |
| Self-approval, second-approver and emergency rules preserved (D14) | unchanged `policyApproveBlock`, `policyPublishBlock`, `viaDelegate`, emergency exception path | Done | No second approver added |
| A decision is bound to the version hash; a content change invalidates it | server `publish` (`approvedHash`), `assertRead` on each decision | Done | 409 and back to In review |
| The API refuses an acknowledgement or decision unless the version was served to that user | server `assertRead` (403 not served, 409 stale) | Done | Unit `ws6-read-before-ack.test.ts`; e2e `api/ws6-policy-reading.api.spec.ts` |
| The retrospective approval or rejection of an emergency change is taken in the viewer, on the emergency version served to that user (owner decision) | server `POST ws/policies/:id/exceptions/:exId/review` and `assertRead` in `POST ws/policies/:id/exceptions/:exId`; `services/policies.ts` `openException`, `decideException`; `PolicyViewer.tsx` (the exception mode); `PolicyDetail.tsx` | Done | The changes are marked against the version it replaced; reason of at least 10 characters (unchanged); `decidedHash` on `policy.exception.*`. Unit `ws6-read-before-ack.test.ts`, `ws6-demo.test.ts`; e2e `policy-reading.spec.ts` |

Open questions (WS6):
1. Resolved (owner decision): the retrospective approval or rejection of an emergency change is gated by the served record like every other decision (row above).
2. Reject returns the version to Draft (no new status "Rejected"); the change log and the audit say "Rejected".
3. In the demonstration, served records, remarks and concerns and decision drafts live in browser memory and compare people by name.

**Low batch 5b (GAP-018)**: in production the acknowledgement count (`done / required`) and **Remind outstanding** cover only the members whose role acknowledges: admin, owner, analyst and employee (the roles that open My Account, where acknowledging is done). External auditors, vendor contacts and viewers are neither counted nor reminded, so the count can reach 100%. The demonstration's numbers are still invented (item 8 above).

**Low batch 6b (GAP-020, owner decision)**: an Approved version waits for its named approver (or their live delegate) to publish it. If that person left, lost the admin or owner role or cannot act, a **Company Admin** opens **Change approver** on the policy page, picks another admin or owner and gives a reason of at least 10 characters. The new approver is never the admin changing it, an author or last editor, the policy owner or the submitter, nor the current approver; the server refuses those. The approval stays as it was given (who approved, when, and the content hash it approved), and only who publishes changes. The change log reads "Approver changed", the company audit log records `policy.approver.changed` with the reason, and the new approver (and the earlier one, while still a member) is told in the app. While a version is in review, its owner still names the approver as before. The demonstration build applies the same rules.

**Owner decision 2026-12-06, item 7: policy approvals go through the approvals queue (SOD_MATRIX section 5, CONTROLS ACC-37; drafts for compliance review)**: **Submit for review** opens one approval request for the version, addressed to the named approver, with the queue's standard expiry (24 hours). It is the approver's item in **My Work** (due the day it expires; **Open review** opens the policy), and the policy page shows it under **Approval request** with the time to decide by. The approver reads the version in the viewer and decides as before; the decision also runs the queue's checks (open, not expired, not the requester, the owner, the submitter or an author or editor) and the version keeps the outcome. Withdrawing, naming another approver (or the same one again), an emergency change and offboarding that makes the approver the owner close the open request with the reason; a request for changes or a rejection closes it as rejected. A request not decided in time expires: the version returns to draft, the change log reads "Review request expired" and the owner is told. A version in review from before this change has no request: it is decided on its record and does not expire. Publication and **Change approver** on an approved version (GAP-020) are unchanged. The demonstration build applies the same rules.

**Owner decisions 2026-12-06, evening (A and F; SOD_MATRIX sections 2 and 5, CONTROLS ACC-37; drafts for compliance review)**

| Requirement | Where | Status | Notes |
|---|---|---|---|
| The approval window is a company setting, 24 hours by default, whole hours from 24 to 336 | server `server/ws/policyWindow.ts` (`GET`/`POST /api/ws/policy-settings`, kind `company-settings`, id `policy-approval-window`); demonstration `services/policyWindow.ts`; rules and texts `lib/rulesWs.ts` (`POLICY_WINDOW_*`) | Done | Set in Team & Rules › Policy approvals (see the team checklist). No migration |
| A request uses the window in force when it opens; an open request keeps its expiry | server `policies.ts` `openReview` (`ttlMs`, payload `windowH`); demonstration `services/policies.ts` `openReview` | Done | A lapse and its refusal name the request's own window (`requestWindowH`, `policyReviewExpired(h)`): "not decided within 72 hours" |
| The policy page says when a pending approval lapses | `PolicyDetail.tsx` (Approval request row: "lapses <time> (N hours to decide; ...)") | Done | |
| Status names follow the spec boards: Draft, In review, Awaiting approval, Approved, Review due, Overdue | `lib/policyStatus.ts` (shared); `PoliciesModule.tsx` (tabs in lifecycle order, KPI tiles Approved, Awaiting approval, Review due, Overdue), `PolicyStatusChip.tsx` (an icon and a label per status), `PolicyDetail.tsx`; exports `lib/exportDatasets.ts`; My Work `lib/me.ts`; the tour (`data/tours/ws-assurance.ts`, version 2) | Done | Awaiting approval: the working version has an open `policy.approve` request; In review: one without (from before the queue). Approved: in force, or approved and not yet published with nothing in force (the register adds "vX approved, not yet published"). Review due (within 30 days) and Overdue are derived for a policy in force, never stored |
| A stored "Active" reads as Approved; new writes say Approved | server `GET ws/data/policies`, the v1 API (`apikeys.ts`) and My Work's data (`policyBaseStatus`); demonstration `polInit`; `data/seed.json` | Done | No SQL migration: a record written before keeps "Active" until its next change and is read as Approved |

Open questions (A and F): (1) The Overview has no Policies card yet (SPEC_BOARDS gap 1.G6), so there was nothing to rename there. (2) A request to lengthen the window lasts 72 hours, like the other Team & Rules requests. (3) In the demonstration the window lives in the browser tab, like the other demonstration settings, and "another company admin" is looked up in the synthetic people list.

**Emergency changes and the next version (owner decisions of 2026-12-30; draft for compliance review)**

| Rule | Where | State | Notes |
|---|---|---|---|
| An emergency change nobody could decide now is accepted, and the admin is told | `lib/policyEmergency.ts` `emergencyNobodyText` (shared); server `policies.ts` `emergencyFacts` and the emergency action; demonstration `lib/policyApprovals.ts` `emergencyNotesOf` | Done | In the dialog before publishing, in the confirmation, and on the policy's card while it waits. The audit entry says it too |
| Who published or wrote an undecided emergency change does not approve the next version, unless nobody else could | `nextApprovalOf` (shared); server `nextRule`, `nextBlock`; demonstration `nextReason`, `nextSole` | Done | Checked when the approver is named, renamed or changed, and at the approval. The submit dialog names who is not offered and why; the approval window says when somebody may only because nobody else could |
