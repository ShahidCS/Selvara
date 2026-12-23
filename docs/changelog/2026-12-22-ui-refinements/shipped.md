# Shipped on main: before and after

Part of the [UI refinements review archive](README.md). Every screen as it stood before round 1 of the review (22 December 2026) beside the same screen as shipped on `main`, followed by the decision boards put to the owner.

63 boards, in the order they were added to the canvas. All data shown is synthetic.

## Decision 1: My Work sub-lines (decided: all sub-lines removed)

**Decision 1: My Work sub-lines**

- Left, as shipped: a line under the title where it adds something (the framework, the request number and requester).
- Right, option: no line under any title. Rows get shorter; the request number and requester are then seen only after opening the task.
- Five tasks carry a line today: "ISO 42001", "Policy review", two access requests, and "Access, due 14d".

Labels on the board: As shipped: informative lines kept; Option: all sub-lines removed.

![My Work tasks card, with and without the lines under task titles](screenshots/shipped/ship-opt-work.png)

Comment thread on this board:

> **Owner, 23 Dec 2026 06:53 UTC:** go with Option: all sub-lines removed, one suggestion, move dates/overdue etc on top or below of open button, which feels more simple and easy for Humans to read, catch their attention. show variation mockup for it as well
>
> **Assistant, 23 Dec 2026 06:54 UTC:** Noted: all sub-lines removed. The variations you asked for are on a new board above this one, "My Work: due state beside, above or below the button". All three have no line under the title. - A: due state beside the button (today's position). - B: due state above the button. - C: due state below the button. In B and C the button column is wider so "Overdue since 22 Dec 2026" fits on one line, and titles get more room. My recommendation is B: the eye meets the date first and the button second, which matches your aim of catching attention. One caution for B and C: every row shows "No due date" in the same position, which adds repetition; if you want, I can leave that label out when a task has no date. These are mockups rendered from the shipped build with a style override; nothing is changed in the code yet. Tell me A, B or C and I will build it, with the sub-lines removed, on a fresh branch.

## Decision 2: stretched text in narrow cards (decided: keep as shipped)

**Decision 2: stretched text in narrow cards**

- Left, as shipped: the paragraph in the Status card is stretched to both edges. In a card this narrow, the first line opens wide gaps between words.
- Right, option: paragraphs in the narrow side column stay left-aligned; the wide column stays stretched.
- The control record page is the example; every record page's side column behaves the same way.

Labels on the board: As shipped: stretched; Option: left-aligned in the side column.

![Control page side column with the Status card paragraph stretched and left-aligned](screenshots/shipped/ship-opt-ctl.png)

Comment thread on this board:

> **Owner, 23 Dec 2026 06:53 UTC:** go with As shipped: stretched option
>
> **Assistant, 23 Dec 2026 06:54 UTC:** Noted: stretched text stays as shipped, in narrow cards too. No change is needed; that is what is on main today. I have marked this board as decided.

## Good Morning, Jordan: before and after

**Good Morning, Jordan**

- Next-audit card: the audit and its stages on the left, the two figures as tiles in one column on the right.
- Fieldwork tile shows the end date as the figure, with the distance under it.
- Progress steps are centred across the card.

Labels on the board: Before (22 Dec, before round 1); After (main, as shipped).

![Before and after screenshots of Good Morning, Jordan](screenshots/shipped/ship-ws-overview.jpg)

## My Work: before and after

**My Work**

- The two cards are named Tasks and Remarks; the five figures sit on one row.
- Each task row keeps its due state and button in fixed columns on the right, all buttons one width.
- Lines that repeated the chip or the due state are removed.
- Greeting sentence sits behind the info icon; Request access and Request a new vendor are icons.

Labels on the board: Before (22 Dec, before round 1); After (main, as shipped).

![Before and after screenshots of My Work](screenshots/shipped/ship-ws-work.jpg)

## Reports: before and after

**Reports**

- Trend chart takes double width.
- Page name is not repeated above the title; chart titles are not repeated under card headings.
- Description sits behind the info icon.

Labels on the board: Before (22 Dec, before round 1); After (main, as shipped).

![Before and after screenshots of Reports](screenshots/shipped/ship-ws-reports.jpg)

## Frameworks: before and after

**Frameworks**

- One line per framework; readiness is a bar plus three count columns.
- Details moved to the framework's own page.
- The module description sits behind the info icon beside the title.

Labels on the board: Before (22 Dec, before round 1); After (main, as shipped).

![Before and after screenshots of Frameworks](screenshots/shipped/ship-ws-frameworks.jpg)

## Frameworks: record page: before and after

**Frameworks: record page**

- Requirement status is a ring with a count list; a segment's share shows in the ring on hover.
- Framework details are in the Source card.
- One Export menu: Gap assessment and Requirements, each with its contents and format.
- Gap-assessment export now needs the Frameworks export permission (server check).

Labels on the board: Before (22 Dec, before round 1); After (main, as shipped).

![Before and after screenshots of Frameworks: record page](screenshots/shipped/ship-ws-frameworks-detail.jpg)

## Controls & Tests: before and after

**Controls & Tests**

- Table rows are shaded in place of ruled lines; each field has its own column.
- Low-risk actions are icons that expand on hover; decisions keep their label.
- The module description sits behind the info icon beside the title.
- One Export button replaces the separate export buttons.

Labels on the board: Before (22 Dec, before round 1); After (main, as shipped).

![Before and after screenshots of Controls & Tests](screenshots/shipped/ship-ws-controls.jpg)

## Controls & Tests: merged Export menu: before and after

**Controls & Tests: merged Export menu**

- One Export menu: each item names the file, says what it holds and shows its format.
- Before: separate buttons for the list and the Statement of Applicability.

Labels on the board: Before (22 Dec, before round 1); After (main, as shipped).

![Before and after screenshots of Controls & Tests: merged Export menu](screenshots/shipped/ship-ws-controls-export.jpg)

## Controls & Tests: tests: before and after

**Controls & Tests: tests**

- ID column (TST-01 and so on), then a Title column.
- Table rows are shaded in place of ruled lines; each field has its own column.
- Low-risk actions are icons that expand on hover; decisions keep their label.

Labels on the board: Before (22 Dec, before round 1); After (main, as shipped).

![Before and after screenshots of Controls & Tests: tests](screenshots/shipped/ship-ws-controls-tests.jpg)

## Test: record page: before and after

**Test: record page**

- Header: ID tag, then the title on up to two lines, with chips and actions on one centre line.
- Status card sits above Details; extra header actions are under the three-dot menu.
- Run now stays visible; other actions moved under the three-dot menu.

Labels on the board: Before (22 Dec, before round 1); After (main, as shipped).

![Before and after screenshots of Test: record page](screenshots/shipped/ship-ws-test-detail.jpg)

## Control: record page: before and after

**Control: record page**

- Header: ID tag, then the title on up to two lines, with chips and actions on one centre line.
- Status card sits above Details; extra header actions are under the three-dot menu.
- Paragraphs in cards are stretched to both edges.
- Requirement titles start at one position across framework groups.
- Control titles are limited to 80 characters.

Labels on the board: Before (22 Dec, before round 1); After (main, as shipped).

![Before and after screenshots of Control: record page](screenshots/shipped/ship-ws-controls-detail.jpg)

## Evidence: before and after

**Evidence**

- Table rows are shaded in place of ruled lines; each field has its own column.
- Low-risk actions are icons that expand on hover; decisions keep their label.
- The module description sits behind the info icon beside the title.

Labels on the board: Before (22 Dec, before round 1); After (main, as shipped).

![Before and after screenshots of Evidence](screenshots/shipped/ship-ws-evidence.jpg)

## Evidence: record page: before and after

**Evidence: record page**

- Header: ID tag, then the title on up to two lines, with chips and actions on one centre line.
- Status card sits above Details; extra header actions are under the three-dot menu.
- Attachments are a numbered list with icon actions.

Labels on the board: Before (22 Dec, before round 1); After (main, as shipped).

![Before and after screenshots of Evidence: record page](screenshots/shipped/ship-ws-evidence-detail.jpg)

Comment thread on this board:

> **Owner, 23 Dec 2026 07:05 UTC:** how about moving approve/reject decision buttons out of review KPI Card, show me 3 Variations for it
>
> **Assistant, 23 Dec 2026 07:06 UTC:** Three variations are on a new board at the top of this page, "Evidence record: three places for Accept and Reject", with today's layout beside them for comparison. - A, page header: Accept and Reject sit beside the other header actions, behind a divider. The Review card keeps the status and its explanation. - B, Decision card: its own card at the top of the right column, with one line saying why you may decide. - C, decision bar: a bar fixed to the bottom of the page, in view while you scroll attachments and versions. In all three, both buttons keep their labels, and the reason dialog and the server check on who may review are unchanged. Only the position moves. My recommendation is B. It separates the decision from the explanation, as you asked, and keeps it near the evidence facts a reviewer reads before deciding. A puts an approval next to Edit and Request deletion, which invites a mis-click on a consequential action. C is the most visible but covers the bottom of the page on short screens. One point to settle with your choice: other record pages carry decisions too (policy Approve and Publish, risk acceptance, access requests, deletion requests on this same page). Say whether the chosen position should apply to all of them or to evidence review only. These are mockups rendered from the shipped build; nothing is changed in the code yet.

## Policies: before and after

**Policies**

- Table rows are shaded in place of ruled lines; each field has its own column.
- Low-risk actions are icons that expand on hover; decisions keep their label.
- The module description sits behind the info icon beside the title.

Labels on the board: Before (22 Dec, before round 1); After (main, as shipped).

![Before and after screenshots of Policies](screenshots/shipped/ship-ws-policies.jpg)

## Policies: record page: before and after

**Policies: record page**

- Header: ID tag, then the title on up to two lines, with chips and actions on one centre line.
- Progress tracker spreads across the card with centred labels.
- Details run in two columns.

Labels on the board: Before (22 Dec, before round 1); After (main, as shipped).

![Before and after screenshots of Policies: record page](screenshots/shipped/ship-ws-policies-detail.jpg)

## Audits: before and after

**Audits**

- Table rows are shaded in place of ruled lines; each field has its own column.
- Low-risk actions are icons that expand on hover; decisions keep their label.
- The module description sits behind the info icon beside the title.

Labels on the board: Before (22 Dec, before round 1); After (main, as shipped).

![Before and after screenshots of Audits](screenshots/shipped/ship-ws-audits.jpg)

## Audits: record page: before and after

**Audits: record page**

- Header: ID tag, then the title on up to two lines, with chips and actions on one centre line.
- Engagement facts run in two columns across the card.

Labels on the board: Before (22 Dec, before round 1); After (main, as shipped).

![Before and after screenshots of Audits: record page](screenshots/shipped/ship-ws-audits-detail.jpg)

## Issues: before and after

**Issues**

- Table rows are shaded in place of ruled lines; each field has its own column.
- Low-risk actions are icons that expand on hover; decisions keep their label.
- The module description sits behind the info icon beside the title.

Labels on the board: Before (22 Dec, before round 1); After (main, as shipped).

![Before and after screenshots of Issues](screenshots/shipped/ship-ws-issues.jpg)

## Issues: record page: before and after

**Issues: record page**

- Header: ID tag, then the title on up to two lines, with chips and actions on one centre line.
- Status card sits above Details; extra header actions are under the three-dot menu.
- Progress tracker is centred across the card.

Labels on the board: Before (22 Dec, before round 1); After (main, as shipped).

![Before and after screenshots of Issues: record page](screenshots/shipped/ship-ws-issues-detail.jpg)

Comment thread on this board:

> **Owner, 23 Dec 2026 07:07 UTC:** remove text next to KPI card headings like Progress - Open, same for summary KPI card
>
> **Assistant, 23 Dec 2026 07:46 UTC:** Built. See "Built: Issue record: heading text removed" on the new page "Your requested changes: before vs new". - "Open" is gone from beside the Progress heading. The status is still on the tracker and in the Status row under it. - "Computed from this record" beside Summary is now behind an info icon. I kept it there instead of deleting it because it tells the reader the summary is calculated, not written by AI; the tip now says so in words: "No AI is used unless you choose Write it with AI." Say if you want it removed entirely. Two things I applied beyond this screen, for consistency: the same Summary card on the risk record page, and the version text beside Progress on the policy record page (its own board is on that page). Counts beside headings, such as "Tasks 0 of 0 done" and "Attachments 1", are kept; say if you want those gone too.

## People & Devices: before and after

**People & Devices**

- Table rows are shaded in place of ruled lines; each field has its own column.
- Low-risk actions are icons that expand on hover; decisions keep their label.
- The module description sits behind the info icon beside the title.

Labels on the board: Before (22 Dec, before round 1); After (main, as shipped).

![Before and after screenshots of People & Devices](screenshots/shipped/ship-ws-people.jpg)

## People & Devices: record page: before and after

**People & Devices: record page**

- Device posture: check, finding (centred) and result on one aligned row.
- Compliant chip sits at the far right of the card heading.
- Header items share one centre line.

Labels on the board: Before (22 Dec, before round 1); After (main, as shipped).

![Before and after screenshots of People & Devices: record page](screenshots/shipped/ship-ws-people-detail.jpg)

Comment thread on this board:

> **Owner, 23 Dec 2026 07:10 UTC:** centrally align this text in middle.
>
> **Assistant, 23 Dec 2026 07:46 UTC:** Built, on my reading of "this text": the findings in Device posture (macOS 15.1, On, In use). They were centred in their own column, which sat right of the card's centre; they now sit on the centre line of the card. See "Built: Person record: findings centred" on the new page "Your requested changes: before vs new". If you meant a different text on this page (for example the two segregation-of-duties notes under Details, or the "No linked accounts" message), tell me which and I will centre that instead.

## Access: before and after

**Access**

- Table rows are shaded in place of ruled lines; each field has its own column.
- Low-risk actions are icons that expand on hover; decisions keep their label.
- The module description sits behind the info icon beside the title.

Labels on the board: Before (22 Dec, before round 1); After (main, as shipped).

![Before and after screenshots of Access](screenshots/shipped/ship-ws-access.jpg)

## Risk Register: register, three rows selected: before and after

**Risk Register: register, three rows selected**

- Selected rows no longer shrink (root cause: a class-name collision), and a gap separates selected rows.
- Category is shown by default in place of Team.
- Table rows are shaded in place of ruled lines; each field has its own column.
- One Export menu.

Labels on the board: Before (22 Dec, before round 1); After (main, as shipped).

![Before and after screenshots of Risk Register: register, three rows selected](screenshots/shipped/ship-ws-risk-register.jpg)

## AI Governance: before and after

**AI Governance**

- Table rows are shaded in place of ruled lines; each field has its own column.
- Low-risk actions are icons that expand on hover; decisions keep their label.
- The module description sits behind the info icon beside the title.

Labels on the board: Before (22 Dec, before round 1); After (main, as shipped).

![Before and after screenshots of AI Governance](screenshots/shipped/ship-ws-ai.jpg)

## AI Governance: record page: before and after

**AI Governance: record page**

- Header: ID tag, then the title on up to two lines, with chips and actions on one centre line.
- Status card sits above Details; extra header actions are under the three-dot menu.
- Cards use the full page width.

Labels on the board: Before (22 Dec, before round 1); After (main, as shipped).

![Before and after screenshots of AI Governance: record page](screenshots/shipped/ship-ws-ai-detail.jpg)

## Third Parties: before and after

**Third Parties**

- Table rows are shaded in place of ruled lines; each field has its own column.
- Low-risk actions are icons that expand on hover; decisions keep their label.
- The module description sits behind the info icon beside the title.

Labels on the board: Before (22 Dec, before round 1); After (main, as shipped).

![Before and after screenshots of Third Parties](screenshots/shipped/ship-ws-vendors.jpg)

Comment thread on this board:

> **Owner, 23 Dec 2026 07:12 UTC:** move this text under info icon, next to reset button fir clarity. fix up and below spacing for whole line
>
> **Assistant, 23 Dec 2026 07:46 UTC:** Built. See "Built: Third Parties: reset note behind an info icon" on the new page "Your requested changes: before vs new". The sentence "No authenticator app to reset: they add one at their next sign-in" is now behind an info icon directly beside Reset authenticator, and shows on hover or keyboard focus. The row is back to one line with even space above and below. The same icon carries the other reasons the button can be unavailable (a reset already waiting for approval, or the viewer not being a company admin). Screen readers still hear the reason with the button.

## Third Parties: record page: before and after

**Third Parties: record page**

- Header: ID tag, then the title on up to two lines, with chips and actions on one centre line.
- Cards use the full page width.
- Low-risk actions are icons; Block and Reassess keep their labels.

Labels on the board: Before (22 Dec, before round 1); After (main, as shipped).

![Before and after screenshots of Third Parties: record page](screenshots/shipped/ship-ws-vendors-detail.jpg)

## Trust Center: before and after

**Trust Center**

- Rows have one height and spacing.
- View, download and make-private are icon actions.
- Table rows are shaded in place of ruled lines; each field has its own column.

Labels on the board: Before (22 Dec, before round 1); After (main, as shipped).

![Before and after screenshots of Trust Center](screenshots/shipped/ship-ws-trust.jpg)

## Trust Center: access and requests: before and after

**Trust Center: access and requests**

- Requester, company and date are separate columns.
- One row per NDA viewer; revoke stays per account, with its label.
- Table rows are shaded in place of ruled lines; each field has its own column.

Labels on the board: Before (22 Dec, before round 1); After (main, as shipped).

![Before and after screenshots of Trust Center: access and requests](screenshots/shipped/ship-ws-trust-access.jpg)

Comment thread on this board:

> **Owner, 23 Dec 2026 07:15 UTC:** How about moving block domains to a new tab under Trust Center, like there are for resources, access & Requests etc, show me variations.
>
> **Assistant, 23 Dec 2026 07:23 UTC:** Three variations are on a new board at the top of this page, "Trust Center: Blocked domains in its own tab", with today's layout beside them. - A: its own tab, Blocked domains, with a count. Each domain is a table row: who blocked it, when, and how many requests it has refused. - B: stays inside Access & requests, which gains four sub-views (Requests, Accounts & viewers, Decision history, Blocked domains). This also shortens that long tab. - C: a tab named Access rules, holding Blocked domains today with room for other rules later. My recommendation is A. Blocking a domain is a standing control, not a request waiting for a decision, so it reads better apart from the request queue, and the table gives an auditor who, when and effect in one place. Two points to know. Blocked by, Blocked on and Requests refused are illustrative in the mockup: the screen stores only the domain today, and those values would be brought in from the audit log. And a fifth tab makes the tab bar wider; it still fits at normal widths and scrolls on a narrow screen. Blocking and unblocking keep their permission checks and audit entries in all three. Mockups only; nothing is changed in the code yet.

## Questionnaires: before and after

**Questionnaires**

- Table rows are shaded in place of ruled lines; each field has its own column.
- Low-risk actions are icons that expand on hover; decisions keep their label.
- The module description sits behind the info icon beside the title.

Labels on the board: Before (22 Dec, before round 1); After (main, as shipped).

![Before and after screenshots of Questionnaires](screenshots/shipped/ship-ws-questionnaires.jpg)

Comment thread on this board:

> **Owner, 23 Dec 2026 07:16 UTC:** expand due column to fit overdue label in same line next to date. show variations for it
>
> **Assistant, 23 Dec 2026 07:23 UTC:** Three variations are on a new board at the top of this page, "Questionnaires list: Due column on one line", with today's table beside them. - A: wider Due column; date and Overdue label on one line. - B: no label; the date itself is red, with the alert icon and the word overdue. Narrowest. - C: as A, with the number of days in the label ("Overdue 44d"). In all three every row is one line high, and the Questionnaire column gives up the width. My recommendation is C: it keeps the label you asked for and adds how late the item is, which is the figure a reader looks for next. If you choose it, I suggest the same label on the questionnaire's own page so the two match. Mockups rendered from the build; nothing is changed in the code yet.

## Questionnaires: record page: before and after

**Questionnaires: record page**

- Cards use the full page width.
- Assigned to, Progress and Due sit side by side on one line.
- Questionnaire ID is a tag beside the title; the warning icon sits beside its message.

Labels on the board: Before (22 Dec, before round 1); After (main, as shipped).

![Before and after screenshots of Questionnaires: record page](screenshots/shipped/ship-ws-questionnaires-detail.jpg)

Comment thread on this board:

> **Owner, 23 Dec 2026 07:17 UTC:** fix this space issues, keep labels and other buttons inline with Questions line, show variations
>
> **Assistant, 23 Dec 2026 07:23 UTC:** Three variations are on a new board at the top of this page, "Questionnaire answers: question line alignment", with today's card beside them. The cause of the uneven space today: the label and the two round buttons are taller than the question text and are lined up on the text baseline, so they sit high and push each row apart. - A: question, label and buttons on one centre line; row spacing tightened. - B: as A, with the label directly after the question and the buttons alone on the right. - C: label and buttons centred against the question and its answer together; shortest rows. My recommendation is A. It is the direct fix for what you pointed at and keeps the labels in one column on the right, which is easy to scan for "not verified". B reads well but the labels no longer line up down the page. Mockups rendered from the build; nothing is changed in the code yet.

## Commitments: before and after

**Commitments**

- Tables are stacked one above the other at full width.
- Table rows are shaded in place of ruled lines; each field has its own column.
- Low-risk actions are icons that expand on hover; decisions keep their label.

Labels on the board: Before (22 Dec, before round 1); After (main, as shipped).

![Before and after screenshots of Commitments](screenshots/shipped/ship-ws-commitments.jpg)

## Integrations: before and after

**Integrations**

- Table rows are shaded in place of ruled lines; each field has its own column.
- Low-risk actions are icons that expand on hover; decisions keep their label.
- The module description sits behind the info icon beside the title.

Labels on the board: Before (22 Dec, before round 1); After (main, as shipped).

![Before and after screenshots of Integrations](screenshots/shipped/ship-ws-integrations.jpg)

## Developers: before and after

**Developers**

- Module renamed from "API, Webhooks & Custom Tests" to "Developers", in the menu and everywhere else.
- Table rows are shaded in place of ruled lines; each field has its own column.
- Low-risk actions are icons that expand on hover; decisions keep their label.

Labels on the board: Before (22 Dec, before round 1); After (main, as shipped).

![Before and after screenshots of Developers](screenshots/shipped/ship-ws-api.jpg)

## AI Assistant: before and after

**AI Assistant**

- Table rows are shaded in place of ruled lines; each field has its own column.
- Low-risk actions are icons that expand on hover; decisions keep their label.

Labels on the board: Before (22 Dec, before round 1); After (main, as shipped).

![Before and after screenshots of AI Assistant](screenshots/shipped/ship-ws-assistant.jpg)

## Team & Rules: before and after

**Team & Rules**

- Ownership has its own column, with a short Owner or Deputy chip.
- The toolbar row count is removed.
- Table rows are shaded in place of ruled lines; each field has its own column.
- Low-risk actions are icons that expand on hover; decisions keep their label.

Labels on the board: Before (22 Dec, before round 1); After (main, as shipped).

![Before and after screenshots of Team & Rules](screenshots/shipped/ship-ws-team.jpg)

## Billing & Invoices: before and after

**Billing & Invoices**

- The empty band above and below fact lists is removed.
- Table rows are shaded in place of ruled lines; each field has its own column.
- Low-risk actions are icons that expand on hover; decisions keep their label.

Labels on the board: Before (22 Dec, before round 1); After (main, as shipped).

![Before and after screenshots of Billing & Invoices](screenshots/shipped/ship-ws-billingws.jpg)

## Audit Logs: before and after

**Audit Logs**

- One Export menu with JSON and CSV, each saying what it is for.
- Table rows are shaded in place of ruled lines; each field has its own column.

Labels on the board: Before (22 Dec, before round 1); After (main, as shipped).

![Before and after screenshots of Audit Logs](screenshots/shipped/ship-ws-auditlog.jpg)

## Application Security Controls: before and after

**Application Security Controls**

- Table rows are shaded in place of ruled lines; each field has its own column.
- Low-risk actions are icons that expand on hover; decisions keep their label.

Labels on the board: Before (22 Dec, before round 1); After (main, as shipped).

![Before and after screenshots of Application Security Controls](screenshots/shipped/ship-ws-appsec.jpg)

## Admin Console: Customers & Usage: before and after

**Admin Console: Customers & Usage**

- Table rows are shaded in place of ruled lines; each field has its own column.
- Low-risk actions are icons that expand on hover; decisions keep their label.
- Text sizes follow the typography standard merged from main.

Labels on the board: Before (22 Dec, before round 1); After (main, as shipped).

![Before and after screenshots of Admin Console: Customers & Usage](screenshots/shipped/ship-admin-customers.jpg)

## Admin Console: Billing: before and after

**Admin Console: Billing**

- Table rows are shaded in place of ruled lines; each field has its own column.
- Low-risk actions are icons that expand on hover; decisions keep their label.
- Text sizes follow the typography standard merged from main.

Labels on the board: Before (22 Dec, before round 1); After (main, as shipped).

![Before and after screenshots of Admin Console: Billing](screenshots/shipped/ship-admin-billing.jpg)

## Admin Console: Exchange Rates & Tax: before and after

**Admin Console: Exchange Rates & Tax**

- Table rows are shaded in place of ruled lines; each field has its own column.
- Low-risk actions are icons that expand on hover; decisions keep their label.
- Text sizes follow the typography standard merged from main.

Labels on the board: Before (22 Dec, before round 1); After (main, as shipped).

![Before and after screenshots of Admin Console: Exchange Rates & Tax](screenshots/shipped/ship-admin-rates.jpg)

## Admin Console: MFA Resets: before and after

**Admin Console: MFA Resets**

- Table rows are shaded in place of ruled lines; each field has its own column.
- Low-risk actions are icons that expand on hover; decisions keep their label.
- Text sizes follow the typography standard merged from main.

Labels on the board: Before (22 Dec, before round 1); After (main, as shipped).

![Before and after screenshots of Admin Console: MFA Resets](screenshots/shipped/ship-admin-mfa.jpg)

## Admin Console: Audit Logs: before and after

**Admin Console: Audit Logs**

- Table rows are shaded in place of ruled lines; each field has its own column.
- Low-risk actions are icons that expand on hover; decisions keep their label.
- Text sizes follow the typography standard merged from main.

Labels on the board: Before (22 Dec, before round 1); After (main, as shipped).

![Before and after screenshots of Admin Console: Audit Logs](screenshots/shipped/ship-admin-adminlog.jpg)

## Admin Console: Elevated Access: before and after

**Admin Console: Elevated Access**

- Table rows are shaded in place of ruled lines; each field has its own column.
- Low-risk actions are icons that expand on hover; decisions keep their label.
- Text sizes follow the typography standard merged from main.

Labels on the board: Before (22 Dec, before round 1); After (main, as shipped).

![Before and after screenshots of Admin Console: Elevated Access](screenshots/shipped/ship-admin-elevation.jpg)

Comment thread on this board:

> **Owner, 23 Dec 2026 07:21 UTC:** show me more variations where height can be minimized for request elevation KPI Card, by placing reason, ticket reference and duration in parallel or with continue button.
>
> **Assistant, 23 Dec 2026 07:23 UTC:** Three variations are on a new board at the top of this page, "Admin Console: shorter Request elevation card", with today's card beside them. Heights are approximate. - Today: three fields stacked, then the button. About 445px. - A: Reason on the left; Ticket reference, Duration and the button in a right column. About 335px. - B: all three fields and the button on one line. About 230px, the shortest. - C: Reason across the top at two lines; Ticket reference, Duration and the button on the line under it. About 325px. My recommendation is C. B saves the most height, but it leaves a one-line box for a reason of up to 300 characters, and on a privileged-access request a cramped reason field tends to produce thin justifications in the audit log. C keeps room to write and still removes about a quarter of the height. Nothing about the control changes in any variation: the 15-character minimum reason, the ticket reference, the 60-minute limit and the hardware-key step stay as they are. Mockups only; nothing is changed in the code yet.

## Admin Console: Platform Security: before and after

**Admin Console: Platform Security**

- Table rows are shaded in place of ruled lines; each field has its own column.
- Low-risk actions are icons that expand on hover; decisions keep their label.
- Text sizes follow the typography standard merged from main.

Labels on the board: Before (22 Dec, before round 1); After (main, as shipped).

![Before and after screenshots of Admin Console: Platform Security](screenshots/shipped/ship-admin-security.jpg)

## Members: before and after

**Members**

- Ownership has its own column, with a short Owner or Deputy chip.
- The toolbar row count is removed.
- Table rows are shaded in place of ruled lines; each field has its own column.
- Low-risk actions are icons that expand on hover; decisions keep their label.

Labels on the board: Before (22 Dec, before round 1); After (main, as shipped).

![Before and after screenshots of Members](screenshots/shipped/ship-team-1.jpg)

## Review cycles & SLAs: before and after

**Review cycles & SLAs**

- Low-risk actions are icons; decisions keep their label.
- Header items share one centre line.
- Text sizes follow the typography standard merged from main.

Labels on the board: Before (22 Dec, before round 1); After (main, as shipped).

![Before and after screenshots of Review cycles & SLAs](screenshots/shipped/ship-team-2.jpg)

Comment thread on this board:

> **Owner, 23 Dec 2026 07:22 UTC:** fix spacing in this plus replace lines with what other table are using greying lines etc.
>
> **Assistant, 23 Dec 2026 07:46 UTC:** Built. See "Built: Review cycles & SLAs: shaded rows" on the new page "Your requested changes: before vs new". The lines between rows are replaced with alternate shading, as on the tables. Each label and its value now share one centre line, and the padding is even on all sides of the card. The line under the card's heading stays, as on other cards. This card is a shared component, so the two other screens that use it change the same way. The sections below it on this tab (Workspace colour, AI agent track record, Upload size limit) are unchanged; say if you want their spacing looked at too.

## Approvers & baseline: before and after

**Approvers & baseline**

- Low-risk actions are icons; decisions keep their label.
- Header items share one centre line.
- Text sizes follow the typography standard merged from main.

Labels on the board: Before (22 Dec, before round 1); After (main, as shipped).

![Before and after screenshots of Approvers & baseline](screenshots/shipped/ship-team-3.jpg)

## Permissions: before and after

**Permissions**

- Low-risk actions are icons; decisions keep their label.
- Header items share one centre line.
- Text sizes follow the typography standard merged from main.

Labels on the board: Before (22 Dec, before round 1); After (main, as shipped).

![Before and after screenshots of Permissions](screenshots/shipped/ship-team-4.jpg)

## Export permissions: before and after

**Export permissions**

- Low-risk actions are icons; decisions keep their label.
- Header items share one centre line.
- Text sizes follow the typography standard merged from main.

Labels on the board: Before (22 Dec, before round 1); After (main, as shipped).

![Before and after screenshots of Export permissions](screenshots/shipped/ship-team-5.jpg)

Comment thread on this board:

> **Owner, 23 Dec 2026 07:23 UTC:** equally distribute columns so nothing is missed, like happening here with may export column
>
> **Assistant, 23 Dec 2026 07:46 UTC:** Built. See "Built: Export permissions: full May export column" on the new page "Your requested changes: before vs new". May export now takes the spare width and shows every role in full ("Company Admin, Process Owner, External Auditor"); Module is a fixed, narrower column. This is layout only: no export permission changed. I fixed this table and Vendor rules, which you raised separately. The same cut-off can occur on other tables where a short column holds the spare width; say if you want me to check every table for it.

## Vendor rules: before and after

**Vendor rules**

- Low-risk actions are icons; decisions keep their label.
- Header items share one centre line.
- Text sizes follow the typography standard merged from main.

Labels on the board: Before (22 Dec, before round 1); After (main, as shipped).

![Before and after screenshots of Vendor rules](screenshots/shipped/ship-team-6.jpg)

Comment thread on this board:

> **Owner, 23 Dec 2026 07:24 UTC:** propery distribute to fit short text to make space for column which have more text to show like questionnaire column here.
>
> **Assistant, 23 Dec 2026 07:46 UTC:** Built. See "Built: Vendor rules: wider Questionnaire column" on the new page "Your requested changes: before vs new". Tier, Every and Default are now sized to their short values, and Questionnaire takes the rest of the width. In my check capture the two longest entries ("Short assessment (12 questions), for Medium and Low vendors") still ended a few letters short, so I narrowed the short columns once more; the board shows that final build, so confirm there that the text now reads in full.

## Policy approvals: before and after

**Policy approvals**

- Low-risk actions are icons; decisions keep their label.
- Header items share one centre line.
- Text sizes follow the typography standard merged from main.

Labels on the board: Before (22 Dec, before round 1); After (main, as shipped).

![Before and after screenshots of Policy approvals](screenshots/shipped/ship-team-7.jpg)

## Automation rules: before and after

**Automation rules**

- Low-risk actions are icons; decisions keep their label.
- Header items share one centre line.
- Text sizes follow the typography standard merged from main.

Labels on the board: Before (22 Dec, before round 1); After (main, as shipped).

![Before and after screenshots of Automation rules](screenshots/shipped/ship-team-8.jpg)

## Data retention: before and after

**Data retention**

- Low-risk actions are icons; decisions keep their label.
- Header items share one centre line.
- Text sizes follow the typography standard merged from main.

Labels on the board: Before (22 Dec, before round 1); After (main, as shipped).

![Before and after screenshots of Data retention](screenshots/shipped/ship-team-9.jpg)

Comment thread on this board:

> **Owner, 23 Dec 2026 07:25 UTC:** is it possible to change text for this to icons like change and legal hold, show variations.
>
> **Assistant, 23 Dec 2026 07:27 UTC:** Yes, it is possible. Three variations are on a new board at the top of this page, "Data retention: Change and Legal hold as icons", with today's table beside them. - A: both as icons that show their name on hover. - B: Change is an icon; Legal hold keeps its label. - C: one three-dot button per row, with both actions in its menu. One line per row. My recommendation is B. Placing a legal hold blocks deletion of those records and needs a reason, so it falls under your earlier rule that consequential actions keep a visible label; Change is routine and reads fine as a pencil. If row height matters most, C gives the shortest table while still showing both names when the menu opens. The lock icon in the mockup is illustrative; the build would use the product's icon set. Whatever the choice, both actions keep their reason dialog, approval and audit entry. Mockups only; nothing is changed in the code yet.

## Decided: My Work: due state beside, above or below the button

**My Work: where the due state sits (sub-lines removed)**

- All three have no line under the title, as you chose.
- A, beside the button: the due state sits to the left of Open (today's position).
- B, above the button: the due state reads first, then the button under it.
- C, below the button: the button first, the due state under it.
- In B and C the button column is wider so "Overdue since 22 Dec 2026" fits on one line; titles get more room and wrap less.

Labels on the board: A: beside the button; B: above the button; C: below the button.

![My Work tasks card in three variations: due state beside, above and below the Open button](screenshots/shipped/ship-opt-work2.png)

Comment thread on this board:

> **Owner, 23 Dec 2026 07:54 UTC:** go with option B
>
> **Assistant, 23 Dec 2026 08:19 UTC:** Built. See "Built: My Work: option B, due state above the button" on the page "Your requested changes: before vs new". The due state sits above each Open button in one column of fixed width, and no task carries a line under its title. A policy to acknowledge has no due state, so its button sits on the row's centre line. "No due date" is still shown on tasks without a date; say if you want that label left out.

## Decided: Evidence record: three places for Accept and Reject

**Evidence record: where Accept and Reject sit**

- Today: the two buttons sit inside the Review card, beside its explanation.
- A, page header: beside the other header actions, separated by a divider. Always visible at the top; the Review card keeps the status and the explanation.
- B, Decision card: its own card at the top of the right column, with one line saying why you may decide.
- C, decision bar: a bar fixed to the bottom of the page that stays in view while you scroll through attachments and versions.
- In all three, both buttons keep their labels, and the reason dialog and the server check on who may review are unchanged.

Labels on the board: Today: inside the Review card; A: in the page header; B: Decision card in the right column; C: decision bar fixed at the bottom.

![Evidence record page with Accept and Reject in four positions: in the Review card, in the page header, in a Decision card in the right column, and in a bar at the bottom](screenshots/shipped/ship-opt-ev.jpg)

Comment thread on this board:

> **Owner, 23 Dec 2026 07:58 UTC:** Go with option C
>
> **Assistant, 23 Dec 2026 08:19 UTC:** Built. See "Built: Evidence record: option C, decision bar" on the page "Your requested changes: before vs new". Accept and Reject are out of the Review card and in a bar that carries the record's status, ID, name and collector. The Review card keeps the status and its explanation. One difference from the mockup: the bar stays at the bottom of the window while a long page scrolls, but on a short page, like the sample record, it sits directly under the cards instead of at the very bottom of the screen. Say if you want it pinned to the bottom of the screen in every case. I applied this to evidence review only, since you did not answer on scope. Other decisions (policy approval, risk acceptance, access requests, and the deletion approval on this same page) are where they were. The reason dialog and the check on who may review are unchanged.

## Decided: Questionnaires list: Due column on one line

**Questionnaires list: the Due column**

- Today: the Overdue label wraps under the date, which makes those rows taller.
- A: wider Due column; date and Overdue label on one line.
- B: no label; the date itself is red with the alert icon and the word overdue. Narrowest of the three.
- C: as A, with the number of days overdue in the label.
- In all three the Questionnaire column gives up the width, and every row is one line high.

Labels on the board: Today; A: date and label on one line; B: red date with icon, no label; C: label with days overdue.

![Questionnaires table with four treatments of the Due column](screenshots/shipped/ship-opt-qdue.png)

Comment thread on this board:

> **Owner, 23 Dec 2026 07:55 UTC:** Go with option C, Plus equally distribute columns width
>
> **Assistant, 23 Dec 2026 08:19 UTC:** Built. See "Built: Questionnaires list: option C, days overdue on one line" on the page "Your requested changes: before vs new". The date and the label ("Overdue 44d") sit on one line, and the four columns are now spread evenly across the table, so the Questionnaire column no longer takes most of the width. The questionnaire's own page shows the same label, so the two match.

## Decided: Questionnaire answers: question line alignment

**Questionnaire answers: the question line**

- Today: the label and the two buttons sit higher than the question text, and each row has uneven space above and below.
- A: question, label and buttons on one centre line; row spacing tightened.
- B: as A, with the label directly after the question and the buttons alone on the right.
- C: label and buttons centred against the question and its answer together; shortest rows.
- Mark mandatory and Edit stay icons in all three.

Labels on the board: Today; A: one centre line; B: label after the question; C: centred against question and answer.

![Questionnaire Answers card in four layouts of the question line](screenshots/shipped/ship-opt-qans.png)

Comment thread on this board:

> **Owner, 23 Dec 2026 07:56 UTC:** Go with option C
>
> **Assistant, 23 Dec 2026 08:19 UTC:** Built. See "Built: Questionnaire answers: option C" on the page "Your requested changes: before vs new". Each row now has the question and its answer on the left, with the label and the two buttons on the right, centred against both lines. Spacing is even above and below every row. On a phone the label and buttons move under the answer.

## Decided: Trust Center: Blocked domains in its own tab

**Trust Center: where Blocked domains lives**

- Today: a small section at the bottom right of Access & requests, beside Decision history (dashed outline).
- A: its own tab, Blocked domains, with a count. A table gives each domain a row: who blocked it, when, and how many requests it has refused.
- B: stays inside Access & requests, which gains four sub-views: Requests, Accounts & viewers, Decision history, Blocked domains. This also shortens that long tab.
- C: a tab named Access rules that holds Blocked domains today and has room for other rules later. Domains stay as removable labels.
- Blocked by, Blocked on and Requests refused are illustrative: today the screen stores only the domain. The values exist in the audit log and would need to be brought in.
- Blocking and unblocking keep their current permission checks and audit entries in all three.

Labels on the board: Today: inside Access & requests; A: its own tab, as a table; B: a sub-view inside Access & requests; C: an Access rules tab.

![Trust Center admin page in four arrangements of the Blocked domains section](screenshots/shipped/ship-opt-trust.jpg)

Comment thread on this board:

> **Owner, 23 Dec 2026 07:59 UTC:** go with option C
>
> **Assistant, 23 Dec 2026 08:19 UTC:** Built. See "Built: Trust Center: option C, Access rules tab" on the page "Your requested changes: before vs new". There is a new Access rules tab, with a count of blocked domains, between Access & requests and Activity & history. It holds Blocked domains with the same unblock and Block a domain actions as before. On Access & requests, Decision history now uses the full width. One thing I left out on purpose: the mockup showed an "NDA and approval" paragraph under Blocked domains. I had written that text only to illustrate that the tab has room for more rules, and it stated terms (such as access ending after 90 days) that are not rules in the product. The built tab has Blocked domains and one line explaining what blocking does. Tell me which other rules you want listed there, if any. Blocking and unblocking keep their permission checks and audit entries.

## Decided: Admin Console: shorter Request elevation card

**Request elevation: a shorter card**

- Today: three fields stacked, then the button. About 445px tall.
- A: Reason on the left; Ticket reference, Duration and the button in a right column. About 335px.
- B: all three fields and the button on one line. About 230px, the shortest; the Reason box is one line high, which is tight for 300 characters.
- C: Reason across the top at two lines; Ticket reference, Duration and the button on the line under it. About 325px.
- Nothing about the control changes: the reason (15 characters minimum), the ticket reference, the 60-minute limit and the hardware-key step stay as they are.

Labels on the board: Today; A: two columns; B: one line; C: two lines.

![Request elevation card in four layouts](screenshots/shipped/ship-opt-el.png)

Comment thread on this board:

> **Owner, 23 Dec 2026 07:57 UTC:** Go with option C
>
> **Assistant, 23 Dec 2026 08:19 UTC:** Built. See "Built: Request elevation: option C" on the page "Your requested changes: before vs new". Reason runs across the top at two lines; Ticket reference, Duration and Continue to hardware key sit on one line under it. The control itself is unchanged: the 15-character minimum reason, the ticket reference format, the 60-minute limit and the hardware-key step. I changed only the screen's layout file, not the elevation rules file, which is on the protected list.

## Decided: Data retention: Change and Legal hold as icons

**Data retention: Change and Legal hold as icons**

- Today: two text buttons stacked in each row, which makes rows tall and squeezes the Basis column.
- A: both as icons that show their name on hover. Most compact with both actions visible.
- B: Change is an icon; Legal hold keeps its label, because placing a hold blocks deletion and follows your rule that consequential actions keep a label.
- C: one three-dot button per row; both actions in its menu. One line per row, the shortest table.
- The icons shown are illustrative; the build would use the product's icon set.

Labels on the board: Today: two text buttons; A: both as icons; B: Change as an icon, Legal hold keeps its label; C: both under a three-dot menu.

![Data retention table with four treatments of the Change and Legal hold actions](screenshots/shipped/ship-opt-ret.png)

Comment thread on this board:

> **Owner, 23 Dec 2026 07:59 UTC:** Go with option C
>
> **Assistant, 23 Dec 2026 08:19 UTC:** Built. See "Built: Data retention: option C, row menu" on the page "Your requested changes: before vs new" (the capture shows the first row's menu open). Each row has one three-dot button. Its menu holds Change retention and Place legal hold, or Release legal hold when a hold is in place. When only one action is available on a row, it shows as a single labelled button instead of a menu. Rows are shorter and the Basis column has more room. Reasons, the second admin's approval for shortening a period or releasing a hold, and the audit entries are unchanged. I updated the one browser test that clicked the old buttons so it opens the menu first.
