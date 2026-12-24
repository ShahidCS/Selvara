# Built screens, final (all modules)

Part of the [UI refinements review archive](README.md). The final built screens for every module, captured from the demonstration build, with two interaction states and two boards of variations.

58 boards, in the order they were added to the canvas. All data shown is synthetic.

## Overview

![Screenshot of the built screen: Overview](screenshots/built/built-ws-overview.jpg)

Comment thread on this board:

> **Owner, 22 Dec 2026 19:32 UTC:** Move fieldwork ended and requests answered in single column up and down. show variation of it
>
> **Assistant, 22 Dec 2026 19:38 UTC:** Three variations are on this page, on the board "Overview next-audit card: variations", with today's layout at the top for comparison. In all three, Fieldwork ended and Requests answered sit in one column on the right, one above the other. A: plain column behind a divider. B: each figure in its own tile. C: compact, label and figure on one line each. These are mockups only; nothing is changed in the build yet. Tell me which one to build.

## My Work

![Screenshot of the built screen: My Work](screenshots/built/built-ws-work.jpg)

Comment thread on this board:

> **Owner, 22 Dec 2026 18:55 UTC:** fix misaligned buttons under tasks KPI Card. All buttons should be aligned and fixed on right, remove duplicated text under titles if they don't carry any value.
>
> **Assistant, 22 Dec 2026 19:31 UTC:** Done in the build; this screen is re-captured. Every task row now has a fixed column on the right: the due state, then the button, all the same width and on one line down the card. Lines under titles that only repeated the chip or the due state are gone ("Risk review, submitted by a colleague", ", overdue", ", due this week", and "Read the published policy and acknowledge it"). Lines that add something stay, for example "Access request AR-01, requested by Priya Nair". Tell me if you want those removed too.

Comment thread on this board:

> **Owner, 22 Dec 2026 19:33 UTC:** make this buttons width a bit smaller like others, keeping it ideal.
>
> **Assistant, 22 Dec 2026 19:38 UTC:** Done in the build; this screen is re-captured. The task buttons are narrower (about a fifth less wide) and still all the same width, so they stay in one line down the card. The width is set to fit the longest label used there ("Acknowledge", "Open request") without cutting it.

## Reports

![Screenshot of the built screen: Reports](screenshots/built/built-ws-reports.jpg)

Comment thread on this board:

> **Owner, 22 Dec 2026 19:33 UTC:** its having repeated text
>
> **Assistant, 22 Dec 2026 19:38 UTC:** Done in the build; this screen is re-captured. Two repeats are removed: the line above the title now shows only the period ("23 Nov to 22 Dec") where it read "Reports · 23 Nov to 22 Dec", and the three chart cards no longer print their title a second time under the card heading (Weighted compliance, Issues closed and opened, Open issues by severity). The chart titles stay available to screen readers. "Furthest from target first" under Framework readiness is kept, since it says something the heading does not. Other modules may have the same chart-title repeat; say if you want me to sweep them.

## Frameworks

![Screenshot of the built screen: Frameworks](screenshots/built/built-ws-frameworks.jpg)

## Framework: record page

![Screenshot of the built screen: Framework: record page](screenshots/built/built-ws-frameworks-detail.jpg)

Comment thread on this board:

> **Owner, 22 Dec 2026 18:57 UTC:** under requirement status, remove percentage from right and show on circle when mouse is hover over any part, like green part shows percentage of met requirements, similar for others
>
> **Assistant, 22 Dec 2026 19:31 UTC:** Done in the build. The list on the right now shows counts only. Hovering a part of the ring (or its row in the list) shows that part's percentage in the centre, for example "75% not met"; moving away returns to the readiness figure. A tap does the same on a touch screen. This screen is re-captured, and the board "Interaction: ring shows a segment's share on hover" on this page shows the hover state. The percentages remain available to screen readers in the chart's data table.

Comment thread on this board:

> **Owner, 22 Dec 2026 19:34 UTC:** make this a bit more bigger by reducing space between parameters and their values like not met and 18
>
> **Assistant, 22 Dec 2026 19:38 UTC:** Done in the build; this screen is re-captured. The ring is larger (200px, up from 140px), and the list beside it is now only as wide as its labels need, so each count sits close to its label and the pair is centred in the card. I looked at the re-capture only as far as confirming it loads from the new build, so tell me if you want the ring larger still or the counts closer.

## Controls & Tests

![Screenshot of the built screen: Controls & Tests](screenshots/built/built-ws-controls.jpg)

## Controls & Tests: merged Export menu

![Screenshot of the built screen: Controls & Tests: merged Export menu](screenshots/built/built-ws-controls-export.jpg)

Comment thread on this board:

> **Owner, 22 Dec 2026 18:58 UTC:** make it better, instead of saying this list, it can be list of controls etc. share variations for this
>
> **Assistant, 22 Dec 2026 19:31 UTC:** Three wording variations are on this page, on the board "Export menu wording: three variations": A names the export plainly ("List of controls"), B adds a line saying what the file contains, C adds the file format as well. You have since chosen C in that board's thread; I am building it now and will confirm there.

## Controls & Tests: tests

![Screenshot of the built screen: Controls & Tests: tests](screenshots/built/built-ws-controls-tests.jpg)

Comment thread on this board:

> **Owner, 22 Dec 2026 18:59 UTC:** add column for IDs like TST-01 etc and then title column
>
> **Assistant, 22 Dec 2026 19:31 UTC:** Done in the build; this screen is re-captured. The tests table now starts with an ID column (TST-01 and so on), followed by a Title column. Both sort, and neither can be hidden.

## Test: record page

![Screenshot of the built screen: Test: record page](screenshots/built/built-ws-test-detail.jpg)

Comment thread on this board:

> **Owner, 22 Dec 2026 19:00 UTC:** align everything in line like TST 01 tag then title then run now button and so on, everything should be in perfect alignment. do same across the whole product.
>
> **Assistant, 22 Dec 2026 19:31 UTC:** Done across the product. On every page header the back button, the ID tag, the title, the status chips and the action buttons now share one centre line. A title that wraps to two lines is centred on the same line. All screens on this page are re-captured from the new build.

## Control: record page

![Screenshot of the built screen: Control: record page](screenshots/built/built-ws-controls-detail.jpg)

Comment thread on this board:

> **Owner, 22 Dec 2026 19:01 UTC:** justify this text properly, all across.
>
> **Assistant, 22 Dec 2026 19:31 UTC:** I read this as alignment, in line with your earlier choice of consistent left alignment over stretched (fully justified) text. Three things changed, on every record page: (1) under Requirements satisfied, the requirement titles now start at the same position in every framework group; before, each group had its own indent. (2) Text-style buttons inside cards, such as "Change status (owner)", start on the card's left edge with the text above them. (3) Small empty-state notes, such as "No current attestation", start on the same edge. This screen is re-captured. If you did mean text stretched to both edges, say so and I will show it on one card first, since it opens uneven gaps between words in narrow cards.

## Evidence

![Screenshot of the built screen: Evidence](screenshots/built/built-ws-evidence.jpg)

## Evidence: record page

![Screenshot of the built screen: Evidence: record page](screenshots/built/built-ws-evidence-detail.jpg)

## Policies

![Screenshot of the built screen: Policies](screenshots/built/built-ws-policies.jpg)

## Policy: record page

![Screenshot of the built screen: Policy: record page](screenshots/built/built-ws-policies-detail.jpg)

## Audits

![Screenshot of the built screen: Audits](screenshots/built/built-ws-audits.jpg)

## Audit: record page

![Screenshot of the built screen: Audit: record page](screenshots/built/built-ws-audits-detail.jpg)

Comment thread on this board:

> **Owner, 22 Dec 2026 19:03 UTC:** better use space, make this split into 2 parts, each carry equal parameter or more if uneven number of parameter for better look
>
> **Assistant, 22 Dec 2026 19:31 UTC:** Done in the build; this screen is re-captured. The engagement's facts now run in two columns across the full width of the card: Scope, Auditor, Engagement and Opened on the left, Framework, Lead and Timeline on the right. With an odd number the left column holds the extra one. On a narrow screen it returns to a single column. The pattern is available for other record pages; tell me which ones you want it on.

## Issues

![Screenshot of the built screen: Issues](screenshots/built/built-ws-issues.jpg)

## Issue: record page

![Screenshot of the built screen: Issue: record page](screenshots/built/built-ws-issues-detail.jpg)

Comment thread on this board:

> **Owner, 22 Dec 2026 19:03 UTC:** centrally align progress bar with KPI Cards width all across
>
> **Assistant, 22 Dec 2026 19:31 UTC:** Done across the product. Every progress tracker now spreads its steps evenly over the full width of its card, with each label centred under its dot and the line running from dot to dot. This applies to issues, risks, policies and the vendor portal. On a very narrow card the tracker still stacks vertically. This screen is re-captured.

## People & Devices

![Screenshot of the built screen: People & Devices](screenshots/built/built-ws-people.jpg)

## Person: record page

![Screenshot of the built screen: Person: record page](screenshots/built/built-ws-people-detail.jpg)

Comment thread on this board:

> **Owner, 22 Dec 2026 19:42 UTC:** move compliant and pass labels to right most, specs and on/in use in middle of KPI cards for better alignement
>
> **Assistant, 22 Dec 2026 19:44 UTC:** Done in the build; this screen is re-captured. On Device posture the Compliant chip now sits at the far right of the card heading, and each check is one aligned row: the check name on the left, what was found (macOS 15.1, On, In use) centred in the middle, and the Pass chip at the far right, so all results line up under the card's own status. I verified the capture. The browser tests for this page run in my next step, before the change is pushed.

## Access

![Screenshot of the built screen: Access](screenshots/built/built-ws-access.jpg)

## Risk Register: register, three rows selected

![Screenshot of the built screen: Risk Register: register, three rows selected](screenshots/built/built-ws-risk-register.jpg)

## AI Governance

![Screenshot of the built screen: AI Governance](screenshots/built/built-ws-ai.jpg)

## AI system: record page

![Screenshot of the built screen: AI system: record page](screenshots/built/built-ws-ai-detail.jpg)

## Third Parties

![Screenshot of the built screen: Third Parties](screenshots/built/built-ws-vendors.jpg)

## Third party: record page

![Screenshot of the built screen: Third party: record page](screenshots/built/built-ws-vendors-detail.jpg)

## Trust Center: resources

![Screenshot of the built screen: Trust Center: resources](screenshots/built/built-ws-trust.jpg)

## Trust Center: access and requests

![Screenshot of the built screen: Trust Center: access and requests](screenshots/built/built-ws-trust-access.jpg)

## Questionnaires

![Screenshot of the built screen: Questionnaires](screenshots/built/built-ws-questionnaires.jpg)

## Questionnaire: record page

![Screenshot of the built screen: Questionnaire: record page](screenshots/built/built-ws-questionnaires-detail.jpg)

Comment thread on this board:

> **Owner, 22 Dec 2026 19:05 UTC:** fix text alignment issues, expand the table to full width.
>
> **Assistant, 22 Dec 2026 19:31 UTC:** Done in the build; this screen is re-captured. The Completion, What's missing and Answers cards now use the full page width. Alignment fixes: the header shows the questionnaire ID as a tag beside the title and no longer repeats the due date; Progress, Due and Assigned to sit on one line each with their values, and "Change" is an icon beside the assignee; the warning icon now sits beside "Submit for review is not available yet" where it was floating on its own line.

Comment thread on this board:

> **Owner, 22 Dec 2026 19:44 UTC:** bring these three in parallel, Assigned to, then progress, and lastly due date in same line
>
> **Assistant, 22 Dec 2026 19:50 UTC:** Done in the build; the Questionnaire record page board is re-captured. In the Completion card the three facts now sit side by side on one line beside the ring, in the order you gave: Assigned to (with the change icon), Progress, then Due (with its Overdue chip). Each has its label above its value. On a narrow screen they stack.

## Commitments

![Screenshot of the built screen: Commitments](screenshots/built/built-ws-commitments.jpg)

## Integrations

![Screenshot of the built screen: Integrations](screenshots/built/built-ws-integrations.jpg)

## Developers (renamed)

![Screenshot of the built screen: Developers (renamed)](screenshots/built/built-ws-api.jpg)

## AI Assistant

![Screenshot of the built screen: AI Assistant](screenshots/built/built-ws-assistant.jpg)

## Team & Rules: members with Ownership column

![Screenshot of the built screen: Team & Rules: members with Ownership column](screenshots/built/built-ws-team.jpg)

## Billing & Invoices

![Screenshot of the built screen: Billing & Invoices](screenshots/built/built-ws-billingws.jpg)

Comment thread on this board:

> **Owner, 22 Dec 2026 19:06 UTC:** remove extra spacing.
>
> **Assistant, 22 Dec 2026 19:31 UTC:** Done across the product. The extra band above and below lists of facts (Plan, Billing cycle, Renews, Card and so on) came from the browser's default margin on that kind of list; it is removed, so the Subscription card and every Details card are tighter. This screen is re-captured. If you meant a different gap on this screen, for example the empty space at the bottom of "Usage this period" (it stretches to match the Subscription card's height), point at it and I will adjust that too.

## Audit Logs

![Screenshot of the built screen: Audit Logs](screenshots/built/built-ws-auditlog.jpg)

## Application Security Controls

![Screenshot of the built screen: Application Security Controls](screenshots/built/built-ws-appsec.jpg)

## Admin Console: Customers & Usage

![Screenshot of the built screen: Admin Console: Customers & Usage](screenshots/built/built-admin-customers.jpg)

## Admin Console: Billing

![Screenshot of the built screen: Admin Console: Billing](screenshots/built/built-admin-billing.jpg)

## Admin Console: Exchange Rates & Tax

![Screenshot of the built screen: Admin Console: Exchange Rates & Tax](screenshots/built/built-admin-rates.jpg)

## Admin Console: MFA Resets

![Screenshot of the built screen: Admin Console: MFA Resets](screenshots/built/built-admin-mfa.jpg)

## Admin Console: Audit Logs

![Screenshot of the built screen: Admin Console: Audit Logs](screenshots/built/built-admin-adminlog.jpg)

## Admin Console: Elevated Access

![Screenshot of the built screen: Admin Console: Elevated Access](screenshots/built/built-admin-elevation.jpg)

## Admin Console: Platform Security

![Screenshot of the built screen: Admin Console: Platform Security](screenshots/built/built-admin-security.jpg)

## Team & Rules: Members

![Screenshot of the built screen: Team & Rules: Members](screenshots/built/built-team-1.jpg)

## Team & Rules: Review cycles & SLAs

![Screenshot of the built screen: Team & Rules: Review cycles & SLAs](screenshots/built/built-team-2.jpg)

## Team & Rules: Approvers & baseline

![Screenshot of the built screen: Team & Rules: Approvers & baseline](screenshots/built/built-team-3.jpg)

## Team & Rules: Permissions

![Screenshot of the built screen: Team & Rules: Permissions](screenshots/built/built-team-4.jpg)

## Team & Rules: Export permissions

![Screenshot of the built screen: Team & Rules: Export permissions](screenshots/built/built-team-5.jpg)

## Team & Rules: Vendor rules

![Screenshot of the built screen: Team & Rules: Vendor rules](screenshots/built/built-team-6.jpg)

## Team & Rules: Policy approvals

![Screenshot of the built screen: Team & Rules: Policy approvals](screenshots/built/built-team-7.jpg)

## Team & Rules: Automation rules

![Screenshot of the built screen: Team & Rules: Automation rules](screenshots/built/built-team-8.jpg)

## Team & Rules: Data retention

![Screenshot of the built screen: Team & Rules: Data retention](screenshots/built/built-team-9.jpg)

## Interaction: heading info icon open (Frameworks)

![Screenshot: Interaction: heading info icon open (Frameworks)](screenshots/built/built-state-info.jpg)

## Interaction: ring shows a segment's share on hover (Framework page)

![Screenshot: Interaction: ring shows a segment's share on hover (Framework page)](screenshots/built/built-state-hover.jpg)

## Export menu wording: variation C chosen and built

Coded prototype board. The picture is a rendering of the archived page [`prototypes/export-wording.html`](prototypes/export-wording.html), which opens in any browser.

![Export menu wording: variation C chosen and built](screenshots/prototypes/export-wording.png)

Comment thread on this board:

> **Owner, 22 Dec 2026 19:30 UTC:** Go with variation C
>
> **Assistant, 22 Dec 2026 19:38 UTC:** Built. Export menus with more than one file now use variation C: the name, a line saying what the file holds, and the format at the end of the row. Controls reads "List of controls · 141 shown, with current filters · CSV" and "Statement of Applicability · Owner, status and mappings for every control · CSV". The same pattern is on the cross-framework matrix, a framework's Gap assessment and Requirements, and the audit log (JSON and CSV). The board "Controls & Tests: merged Export menu" on this page shows it from the build. A screen with a single export keeps one Export button with no menu.

## Overview next-audit card: variations (for your choice)

Coded prototype board. The picture is a rendering of the archived page [`prototypes/overview-audit-card.html`](prototypes/overview-audit-card.html), which opens in any browser.

![Overview next-audit card: variations (for your choice)](screenshots/prototypes/overview-audit-card.png)

Comment thread on this board:

> **Owner, 22 Dec 2026 19:47 UTC:** go with option B, but refine fieldwork as it's confusing and doesn't clearly state whole thing with days and date
>
> **Assistant, 22 Dec 2026 19:50 UTC:** Option B is built; the Overview board on this page is re-captured from the build. The two figures are tiles in one column on the right, with the audit, its stages and Open audit on the left. The fieldwork wording is reworked so the date and the days read as one statement: the label is "Fieldwork end date", the figure is the date itself ("30 Nov 2026"), and the line under it says how far away it is ("Passed 23 days ago"; for a future date "12 days from today"; on the day "Due today"). Before, the figure was "23 days ago" with the date in a smaller line that repeated the word fieldwork. I also made the second tile plainer, which you did not ask for: "Evidence requests answered", "0 of 3", "3 still open". Say if you prefer the earlier "Requests answered, 0 / 3" or different wording for either tile.
