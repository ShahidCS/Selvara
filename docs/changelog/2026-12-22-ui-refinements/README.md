# UI refinements review, 22 to 23 December 2026

The design review behind the interface refinements recorded in [`CHANGELOG.md`](../../../CHANGELOG.md) (owner decisions of 22 and 23 December 2026): the screens the owner was shown, the options put forward, the comments made and the decision taken on each.

## Provenance

- **Source:** a private design canvas titled "Selvara UI refinements: prototype screens", created on 22 December 2026 and last changed on 23 December 2026 at 08:19 UTC. It was never shared.
- **Archived:** 23 December 2026, so that the canvas could be deleted. This folder is the record from that point.
- **Data:** every screen comes from the demonstration build or a coded prototype. All names, companies and figures are synthetic.

## Contents

| Page of the canvas | Boards |
|---|---|
| [Your requested changes: before vs new](requested.md) | 15 |
| [Shipped on main: before and after](shipped.md) | 63 |
| [Built screens, final (all modules)](built.md) | 58 |
| [Round 2 review: before vs proposed](compare.md) | 9 |
| [Prototypes](prototypes.md) | 7 |

- `screenshots/`: the 152 images the boards showed, one folder per page, byte for byte as stored on the canvas, plus `screenshots/prototypes/` with a rendering of each coded board.
- `prototypes/`: the nine coded boards as standalone pages. Markup and styles are unchanged; only the canvas runtime wrapper is removed. They load the Geist typeface from Google Fonts and fall back to the system font offline.
- `SHA256SUMS`: a SHA-256 digest of every image and prototype page. Each canvas image was checked against the digest and size the canvas recorded for it before it was written here. Verify from this folder with `sha256sum -c SHA256SUMS`.

## What is not here

- 166 earlier uploads (about 40 MB) that no board referenced when the canvas was archived. They were superseded captures, replaced as screens were rebuilt, and were not visible on the canvas.
- The canvas layout (board positions) and the interactive canvas itself.
- Names of the people who commented. Comments are attributed by role: **Owner** is the product owner who ran the review, **Assistant** is the design assistant's reply on the same thread.

## Comment and decision log

40 comment threads, 80 comments, oldest first. The owner's comment is quoted as written. The reply on each thread, which states what was done, is on the board's page (follow the link). The comment text was transcribed from the canvas and spot-checked, not compared byte for byte.

| When | Board | Owner comment |
|---|---|---|
| 22 Dec 2026 18:14 UTC | [Policy page: before and proposed](compare.md#policy-page-before-and-proposed) | progress bar is removed, it should be kept |
| 22 Dec 2026 18:55 UTC | [My Work](built.md#my-work) | fix misaligned buttons under tasks KPI Card. All buttons should be aligned and fixed on right, remove duplicated text under titles if they don't carry any value. |
| 22 Dec 2026 18:57 UTC | [Framework: record page](built.md#framework-record-page) | under requirement status, remove percentage from right and show on circle when mouse is hover over any part, like green part shows percentage of met requirements, similar for others |
| 22 Dec 2026 18:58 UTC | [Controls & Tests: merged Export menu](built.md#controls--tests-merged-export-menu) | make it better, instead of saying this list, it can be list of controls etc. share variations for this |
| 22 Dec 2026 18:59 UTC | [Controls & Tests: tests](built.md#controls--tests-tests) | add column for IDs like TST-01 etc and then title column |
| 22 Dec 2026 19:00 UTC | [Test: record page](built.md#test-record-page) | align everything in line like TST 01 tag then title then run now button and so on, everything should be in perfect alignment. do same across the whole product. |
| 22 Dec 2026 19:01 UTC | [Control: record page](built.md#control-record-page) | justify this text properly, all across. |
| 22 Dec 2026 19:03 UTC | [Audit: record page](built.md#audit-record-page) | better use space, make this split into 2 parts, each carry equal parameter or more if uneven number of parameter for better look |
| 22 Dec 2026 19:03 UTC | [Issue: record page](built.md#issue-record-page) | centrally align progress bar with KPI Cards width all across |
| 22 Dec 2026 19:05 UTC | [Questionnaire: record page](built.md#questionnaire-record-page) | fix text alignment issues, expand the table to full width. |
| 22 Dec 2026 19:06 UTC | [Billing & Invoices](built.md#billing--invoices) | remove extra spacing. |
| 22 Dec 2026 19:30 UTC | [Export menu wording: variation C chosen and built](built.md#export-menu-wording-variation-c-chosen-and-built) | Go with variation C |
| 22 Dec 2026 19:32 UTC | [Overview](built.md#overview) | Move fieldwork ended and requests answered in single column up and down. show variation of it |
| 22 Dec 2026 19:33 UTC | [My Work](built.md#my-work) | make this buttons width a bit smaller like others, keeping it ideal. |
| 22 Dec 2026 19:33 UTC | [Reports](built.md#reports) | its having repeated text |
| 22 Dec 2026 19:34 UTC | [Framework: record page](built.md#framework-record-page) | make this a bit more bigger by reducing space between parameters and their values like not met and 18 |
| 22 Dec 2026 19:42 UTC | [Person: record page](built.md#person-record-page) | move compliant and pass labels to right most, specs and on/in use in middle of KPI cards for better alignement |
| 22 Dec 2026 19:44 UTC | [Questionnaire: record page](built.md#questionnaire-record-page) | bring these three in parallel, Assigned to, then progress, and lastly due date in same line |
| 22 Dec 2026 19:47 UTC | [Overview next-audit card: variations (for your choice)](built.md#overview-next-audit-card-variations-for-your-choice) | go with option B, but refine fieldwork as it's confusing and doesn't clearly state whole thing with days and date |
| 23 Dec 2026 06:53 UTC | [Decision 1: My Work sub-lines (decided: all sub-lines removed)](shipped.md#decision-1-my-work-sub-lines-decided-all-sub-lines-removed) | go with Option: all sub-lines removed, one suggestion, move dates/overdue etc on top or below of open button, which feels more simple and easy for Humans to read, catch their attention. show variation mockup for it as well |
| 23 Dec 2026 06:53 UTC | [Decision 2: stretched text in narrow cards (decided: keep as shipped)](shipped.md#decision-2-stretched-text-in-narrow-cards-decided-keep-as-shipped) | go with As shipped: stretched option |
| 23 Dec 2026 07:05 UTC | [Evidence: record page: before and after](shipped.md#evidence-record-page-before-and-after) | how about moving approve/reject decision buttons out of review KPI Card, show me 3 Variations for it |
| 23 Dec 2026 07:07 UTC | [Issues: record page: before and after](shipped.md#issues-record-page-before-and-after) | remove text next to KPI card headings like Progress - Open, same for summary KPI card |
| 23 Dec 2026 07:10 UTC | [People & Devices: record page: before and after](shipped.md#people--devices-record-page-before-and-after) | centrally align this text in middle. |
| 23 Dec 2026 07:12 UTC | [Third Parties: before and after](shipped.md#third-parties-before-and-after) | move this text under info icon, next to reset button fir clarity. fix up and below spacing for whole line |
| 23 Dec 2026 07:15 UTC | [Trust Center: access and requests: before and after](shipped.md#trust-center-access-and-requests-before-and-after) | How about moving block domains to a new tab under Trust Center, like there are for resources, access & Requests etc, show me variations. |
| 23 Dec 2026 07:16 UTC | [Questionnaires: before and after](shipped.md#questionnaires-before-and-after) | expand due column to fit overdue label in same line next to date. show variations for it |
| 23 Dec 2026 07:17 UTC | [Questionnaires: record page: before and after](shipped.md#questionnaires-record-page-before-and-after) | fix this space issues, keep labels and other buttons inline with Questions line, show variations |
| 23 Dec 2026 07:21 UTC | [Admin Console: Elevated Access: before and after](shipped.md#admin-console-elevated-access-before-and-after) | show me more variations where height can be minimized for request elevation KPI Card, by placing reason, ticket reference and duration in parallel or with continue button. |
| 23 Dec 2026 07:22 UTC | [Review cycles & SLAs: before and after](shipped.md#review-cycles--slas-before-and-after) | fix spacing in this plus replace lines with what other table are using greying lines etc. |
| 23 Dec 2026 07:23 UTC | [Export permissions: before and after](shipped.md#export-permissions-before-and-after) | equally distribute columns so nothing is missed, like happening here with may export column |
| 23 Dec 2026 07:24 UTC | [Vendor rules: before and after](shipped.md#vendor-rules-before-and-after) | propery distribute to fit short text to make space for column which have more text to show like questionnaire column here. |
| 23 Dec 2026 07:25 UTC | [Data retention: before and after](shipped.md#data-retention-before-and-after) | is it possible to change text for this to icons like change and legal hold, show variations. |
| 23 Dec 2026 07:54 UTC | [Decided: My Work: due state beside, above or below the button](shipped.md#decided-my-work-due-state-beside-above-or-below-the-button) | go with option B |
| 23 Dec 2026 07:55 UTC | [Decided: Questionnaires list: Due column on one line](shipped.md#decided-questionnaires-list-due-column-on-one-line) | Go with option C, Plus equally distribute columns width |
| 23 Dec 2026 07:56 UTC | [Decided: Questionnaire answers: question line alignment](shipped.md#decided-questionnaire-answers-question-line-alignment) | Go with option C |
| 23 Dec 2026 07:57 UTC | [Decided: Admin Console: shorter Request elevation card](shipped.md#decided-admin-console-shorter-request-elevation-card) | Go with option C |
| 23 Dec 2026 07:58 UTC | [Decided: Evidence record: three places for Accept and Reject](shipped.md#decided-evidence-record-three-places-for-accept-and-reject) | Go with option C |
| 23 Dec 2026 07:59 UTC | [Decided: Trust Center: Blocked domains in its own tab](shipped.md#decided-trust-center-blocked-domains-in-its-own-tab) | go with option C |
| 23 Dec 2026 07:59 UTC | [Decided: Data retention: Change and Legal hold as icons](shipped.md#decided-data-retention-change-and-legal-hold-as-icons) | Go with option C |
