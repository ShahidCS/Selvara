# Design system

The visual language of the portal. It follows the Flow-System-Design blueprint (calm, number-led, one brand colour, AI on its own surface) as measured tokens and patterns. Names, imagery and map tiles from the reference site are not used. Values live in `front-end/src/styles/portal.css`; this file explains the rules.

## Layers of tokens

1. **Raw ramps and blueprint names** (`--c-brand-500`, `--bg-canvas`, `--text-secondary`, ...). The blueprint values, unchanged.
2. **Legacy names** (`--bg`, `--surface`, `--ink`, `--muted`, `--accent`, `--bad-ink`, ...). Aliases of layer 1. Existing components and inline styles reference these, so a restyle by token needs no module edit. Only 25 distinct legacy names are used in feature code.
3. **Brand channel**: `--c-brand-*` only. A tenant re-skin overrides those six variables. Nothing else hard-codes violet.

Tailwind 4 utilities for the same tokens are declared in `front-end/src/styles/globals.css` (`@theme`): `bg-brand-500`, `text-danger-700`, `bg-subtle`, `rounded-xl`, `shadow-card`, `font-mono`.

## Rules

- **Colour is meaning, not direction.** Lime is the best state, success green is verified or closed, amber is due soon or review needed, red is overdue, failed or critical, violet is AI-assisted or in review, grey is neutral. A rising overdue count is red even though it goes up.
- **Status never rests on colour alone.** Every status carries an icon and a text label.
- **Lavender is AI.** Anything machine-authored sits on `--c-brand-50` with a `--c-brand-100` hairline.
- **Flat sections, floating overlays.** Cards have a hairline and no shadow. Shadows are for menus, drawers, modals and toasts. The `--glass-*` tokens remain so older rules resolve, but they are opaque.
- **Pills for controls, large radii for containers.** Controls and labels use `--radius-full`; fields `--radius-md` (10px); cards `--radius-lg` (16px); popovers and the command palette `--radius-panel` (20px); modals `--radius-xl` (24px).
- **A pill only on one line.** `--radius-control` and `--radius-chip` (both `--radius-full`) are for one-line buttons, chips, badges, toggles and segmented controls. Anything that holds a list or can wrap uses a fixed radius: menus and listboxes `--radius-menu` (10px), their option rows `--radius-option` (the menu radius less its padding, so the corners nest), and text boxes such as `.note` `--radius-box` (10px). A pill on a list box with `overflow` set turns it into an oval and clips its first and last rows (the listbox fault fixed in 2026-11). `e2e/ui-regressions.spec.ts` checks this. The segmented control (`.seg`) may wrap, so its radius is half the height of one row rather than `--radius-full`: one row is exactly a pill, two rows a rounded box.
- **Numbers lead.** A KPI label (12px, uppercase, +0.6px) above a light tabular figure. Uppercase is kept for this one tier only (D3): breadcrumbs, page eyebrows, card kickers, section titles, menu headings and sidebar groups are sentence case, and no text is below 12px. Use `.eyebrow` (not `.overline`: Tailwind owns that name and draws a line over the text), `.tabular`, and `.mono` for timestamps, hashes and audit entries.
- **Weights 300 to 600 only.** Sizes, line heights and weights come from the type roles in [TYPOGRAPHY.md](TYPOGRAPHY.md).
- **Type sizes in rem, so text follows the browser's text-size setting (EDGE-13).** 1rem is 16px at the default setting, so the sizes in this document read as px (13px is `.8125rem`). `font-size` and `line-height` in the stylesheets, the type token `--fs-help` and React style objects use rem: a number in a style object is px (write `fontSize: ".75rem"`, not `fontSize: 12`). Controls that hold text take rem heights too, so they grow with it: buttons, fields, chips, badges, pagination, sort buttons, the approvals pill, the account button and the top bar (`--topbar-h`). Icons, icon-only buttons, avatars, borders, spacing and breakpoints stay in px. `tests/unit/typeScale.test.ts` refuses px type; `e2e/edge-layout.spec.ts` sets the browser's text size to 200%. Exceptions: e-mail templates (`server/mail.ts`, rem is unreliable in e-mail clients) and the board pack (`overview/lib/boardPack.ts`, laid out for print).
- **Large text keeps every word (EDGE-13).** When the browser's text size is above its default, the shell sets `<html data-text="large">` (`hooks/useLargeText.ts`: 1rem above 16px; page zoom does not count) and the stylesheet's large-text section applies. One-line labels wrap instead of ending in "…": KPI labels and captions, sidebar and sub-navigation, coverage rows, breadcrumbs and phone tabs. A KPI's change chip moves under its label and the phone KPI strip is one column. The top bar shows the current page only (none when narrow, since the page heading names it) and the account button shows the avatar only. Counts sit beside their icon (`.nbadge`, `.tabbar-b`), avatars grow with their initials, and the phone tab bar offers two places plus More. At the default size and with page zoom the one-line design is unchanged. Tables keep ellipses: their columns can be resized and the full text shows on hover.

## Deviations from the blueprint (deliberate)

| Item | Blueprint | Here | Why |
|---|---|---|---|
| Dark theme | none | derived from the inverse tokens (`#111113` canvas, `#1e1e22` surface, `#9b7bff` accent text) | the portal ships light, dark and auto |
| `--faint` (legacy "tertiary") | `#909097` | `#686970` | `#909097` is 2.8:1 on the canvas and carries real text in this product. The raw value stays as `--text-tertiary`, decorative only |
| `--muted` | tertiary-ish | `--text-secondary` `#55565c` | essential metadata must pass AA |
| Warning text | `#a86200` on `#fff6e5` (4.43:1) | `--c-warning-800` `#8a5000` (6.06:1) | blueprint section 9 asks for the darker shade at small sizes |
| Focus ring | `0 0 0 3px #2e5cff3d` | solid 2px `#2e5cff` outline (dark: `#8aa4ff`), halo available via `.focus-ring` | the 24% halo alone fails the 3:1 non-text contrast rule |
| Duration | 150 to 260ms | `--dur` 150ms | matches the blueprint |
| QR code (`components/kit/QrCode.tsx`) | tokens | fixed `#000000` modules on a `#ffffff` quiet zone in both themes | authenticator apps need dark modules on a light background to scan; an inverted QR code fails in many apps |

Contrast of every legacy text and surface pair was computed for both themes: all text pairs are at least 4.5:1, the primary button is white on `#6c3bff` at 5.66:1.

## Naming

No word names two things. Before, "Workspace" was the company area (breadcrumb root and space switch), a sidebar group and a page ("My Workspace" beside "My Work").

- **The company area is named after the company.** The breadcrumb root shows the signed-in company's name (production: the session's company; demo: the persona's seeded company, otherwise "Your company"). The space switch reads **Company | Admin Console**, and the sidebar nav is labelled the same way.
- **The sidebar group is "Settings"** (Integrations, API, AI Assistant, Team & Rules, Billing & Invoices, Audit Logs, Security Controls).
- **"Team & Rules"**, not "Team & Settings": the module holds members, roles and the company's rules (review cycles, approvers, automation, retention), and "Settings" is now the group.
- **One personal page, "My Work".** "My Workspace" was merged into it: the greeting and counts at the top, then the tabs Tasks (default) and Policies (WS1: Account security and Delegation moved to Settings › Your account, and their old `?tab=` links open the section there). The tab is remembered in module state (`work.tab`) and `?tab=policies` selects one; the old `/ws/me` address opens the Policies tab.

## Typography

Geist (upright and italic) and Geist Mono, release 1.10.0, SIL Open Font License 1.1, self-hosted from `front-end/public/fonts/` (the licence text is `OFL-Geist.txt` beside them). Bold and headings render at 600, never the browser's 700. The CSP allows `font-src 'self'`, so no header change and no dependency. Arabic falls back to the system Arabic face (the blueprint names Noto Sans Arabic; it is not bundled).

The type scale, its 21 roles (`.t-<role>` classes and `--type-<role>-*` tokens), usage rules, font controls and governance are in the typography standard, [TYPOGRAPHY.md](TYPOGRAPHY.md) (SEL-TYP-001). Roles are generated from `front-end/src/styles/typography.tokens.json`; `tests/unit/typography.test.ts` keeps new code on the scale.

## Status of the upgrade

| Phase | Scope | State |
|---|---|---|
| 1 | Tokens, fonts, radii, elevation, dark theme, contrast, focus | this change |
| 2 | Shell: 72px rail, notifications slide-over, toast with Undo, shortcuts, profile menu links, search landmark | this change (see below) |
| 3 | Shared kit: data table, KPI strip and card, AI panel, stepper, timeline, charts, switch, segmented control, skeleton | this change (see below) |
| 4 | Module migration in waves; modal create and edit flows become pages | in progress: wave A done (registers) |
| 5 | Governance features (inline decisions, delegation, notification matrix, autonomy, rules, retention, presence) | built (drafts for compliance review: SOD_MATRIX §8–§15) |
| 6 | RTL, density, print, tenant theming, automated accessibility tests | density, print, tenant theming and axe tests done; RTL and Arabic excluded for now |

Decisions taken: all 33 modules stay in the rail with the existing fold and unfold behaviour; the Admin Console and vendor portal take tokens and templates only; create and edit modals become full pages; the reference colour codes are kept as specified.

## Shell (phase 2)

- **Rail**: the existing premium sidebar is kept as it is (module groups that fold and unfold, sub-navigation, collapsed flyouts, Company and Admin Console switch). Collapsed width is 72px and nav tiles use the 16px radius.
- **Notifications**: the bell opens a slide-over dialog (`role="dialog"`, focus trap, Escape) with All, Approvals and Alerts tabs, grouped items, and Mark all read. Items are derived from the same data the modules show (failing controls, controls needing evidence, overdue issues, vendor reviews, MFA reset requests, past-due invoices) and only for modules the role can open. An item opens the record to review. **Decisions from the panel (phase 5)**: only approvals decided through the shared four-eyes path carry Approve and Reject (see "Governance (phase 5)" below); everything else opens its record.
- **Toast**: `toast(msg, ok, { action: { label, run } })` adds an action such as Undo. It stays 7 seconds, holds while hovered or focused, and is a `role="status"` live region. Use Undo only for reversible in-app state.
- **Shortcuts**: Ctrl or ⌘ plus K (jump to a module), J (AI Assistant), B (collapse sidebar), / (shortcut list). The profile menu shows who is signed in and offers My work, **Your account** (WS1; formerly "Sign-in & security"; it opens Settings › Your account › Profile), Keyboard shortcuts and Sign out (the role switcher was replaced by sign-in, see `docs/security/SOD_MATRIX.md` section 12). Your account is in sections (see "Your account and delegation banners (WS1)" below); the demonstration's sign-in preview gallery is its Sign-in previews section. The Ask AI button and Ctrl+J are shown only to roles that can open the assistant.
- **Deferred**: the context-aware AI slide-over (the assistant lives in a feature, which shared shell code may not import; it is built with the assistant module in phase 4), presence and approval delegation (phase 5), language and RTL (phase 6).

## Shared kit (phase 3)

All of it is exported from `@/components/ui`. Pure logic is in `src/lib/dataTable.ts` and `src/lib/charts.ts` and is unit tested; markup contracts are tested by rendering to a string (`tests/unit/kit.test.tsx`).

| Component | Use it for | Accessibility contract |
|---|---|---|
| `DataTable` | Every register: status tabs with counts, filter chips, sortable headers, one toolbar Export (WS3: the server builds the file from what the table's filter shows), row select only where the table has a real bulk action, pagination, columns menu, row menu | `table` with a name; `th scope="col"` and `aria-sort`; tabs are a `tablist`; filter chips are `aria-haspopup="listbox"` and open a `listbox`; row and select-all checkboxes are labelled; the selected rows' bar is a `role="toolbar"` in the table's own flow under its toolbar; Export is named "Export <table>"; pagination is a labelled `nav` with `aria-current="page"`; rows open on click and on Enter |
| `KpiStrip`, `KpiTile`, `KpiCard`, `DeltaPill` | Metric tiles and drill-down cards. The pill colour follows desirability, not direction | group with a name; the pill carries icon and words |
| `AIPanel` | Anything a model wrote | says "AI-assisted" and "Review before you rely on this" in text |
| `Stepper`, `Timeline` | Remediation stages, audit trail | ordered lists; `aria-current="step"`; Done, Current, Overdue and Projected in words; `time` elements in the mono face |
| `Switch`, `Segmented` | A setting that is on or off; choosing one value | `role="switch"` with the state written; `radiogroup` with roving tabindex and arrow keys (use `tablist` when the control switches panels) |
| `Select` (WS8) | Every native single-choice field outside dialogs (forms, settings, filters, the pager's "Rows per page"); dialogs use `SelectList` | a real `<select>`, named by its `<label htmlFor>` or `aria-label`; the chevron is decorative (`aria-hidden`); the browser's keyboard and the phone's own picker are kept |
| `Skeleton` | Loading placeholders | `aria-busy` live region with a name |
| `LineChart`, `BarChart`, `HBarList`, `DonutChart` | Charts | each is a `figure` with a caption, an `img` summary, a visually hidden data table, focusable marks with a tooltip, and legends that carry label, count and share |

Table state (tab, filters, sort, page, columns, selection) is kept per table id while the app is open, like the module tabs.

**Proven on a real module:** the Issues register uses `DataTable` and `KpiStrip`. The charts, AIPanel, Stepper, Timeline, Switch and Segmented are built and tested here and move into modules in the phase 4 waves.

**Names to avoid:** Tailwind ships utilities called `ring` and `overline`, which collided with our classes before. The label class is `.eyebrow` and the donut class is `.donut`. A guard test checks each.

## Module migration (phase 4)

| Wave | Modules | State |
|---|---|---|
| A | Registers: controls (list and tests), policies, vendors, people, access (grants and requests), audits, commitments | done |
| B | Detail views and create pages (modals become pages); evidence (list plus preview becomes table plus detail) | done: Policies, Issues, Controls, Vendors, People, Audits, Evidence |
| C | Dashboards and charts: overview, reports, risk dashboard, frameworks | done |
| D | Assistant, AI governance, questionnaires | done |
| E | Settings group: team, integrations, api, billing, audit log, security | done (Security Controls is a read-only specification page and stays as it is) |
| F | Admin Console and vendor portal (tokens and templates only) | not started |

**Wave A conventions.** A register is a `DataTable` with `searchText`, status `tabs` where the module has a lifecycle, and `filters` for the fields people narrow by; the row opens the record (`onOpen`). Action buttons that already exist (Approve, Deny, Reset MFA) stay inside the row as a column with `hideHeader`, keep their segregation-of-duties reasons, and never open the row. A filter on a field with several values per row uses `test` (frameworks a control maps to) and `labels` for display text. A card that toggles a filter is a `KpiCard` with `pressed`. Tables that are not registers (the vendor request queue, the standard terms list, review checklists) keep the plain `Table`.

**Layout rule found in wave A.** Cards in a page column shrink when the page is full, which squashed a table card to its header. The rule is now enforced in `portal.css`: every direct child of `.page` and of a `.scroll` column keeps its height (`flex-shrink: 0`) and `.page` scrolls (`overflow-y: auto`) when its content is taller than the window. Regions built to fill the rest of the page still shrink and scroll inside: a `.scroll` region, `.rec-scroll`, `.empty`, and `.panels` or `.split` grids (with a 320px floor). The main register card keeps `flex: 1 1 auto` inline; nothing else needs `flex: 0 0 auto` any more.

## Record and form pages (wave B)

A record is a page with its own address, so it can be linked, bookmarked and reached with the browser Back button. Pilot: Policies. Then Issues and Controls.

| Address | Page |
|---|---|
| `/ws/policies` | the register |
| `/ws/policies/:id` | the record: back link, title and status, then a two-column layout (progress stepper, details, workflow actions, version history; acceptance, mapped controls, change log timeline) |
| `/ws/policies/new` | create form page |
| `/ws/policies/:id/edit` | edit form page, prefilled |

- **Routing:** `parseRoute` returns `sub` (the third segment) beside `param`. A module reads the route with `useRoute()` and renders the register, a record or a form. The breadcrumb shows the record (`<company name> > Policies > P-001 > Edit`), and an unknown record says so with a link back.
- **Form pages:** `FormSection` (numbered, labelled), `FormActions` (Cancel and the primary action, pinned under the form) and `FormMessage` (errors are announced). Same fields, validation and service calls as the dialog they replace. The page explains why when the role cannot create or edit, and the service still decides.
- **Unsaved work:** `useUnsavedGuard(dirty, L)` asks before leaving a dirty form by the back link, the sidebar or the browser Back button ("Stay on this page" or "Discard changes"), and the browser asks before the tab closes. Call `allowLeave()` just before navigating after a successful save. It intercepts navigation without throwing, so nothing reaches the console.
- **What stays a dialog:** short decisions that need a reason or a choice and nothing else (approve, reject, request changes, withdraw, emergency publish, submit for review with a named approver, reassign owner, map a control). They close and confirm; the page behind them re-renders from the data store.
- **Page header:** `Page` takes `back={{ href, label }}`, a link above the title.

**Issues and Controls** follow the same pattern:

| Address | Page |
|---|---|
| `/ws/issues/:id`, `/ws/issues/new`, `/ws/issues/:id/edit` | issue record, create, edit |
| `/ws/controls/:id`, `/ws/controls/new` | control record, add custom control |
| `/ws/controls/:id/exception` | request an exception or waiver (form page) |
| `/ws/controls/test/:id`, `/ws/controls/test/new` | test record, build custom test |

A module with two kinds of record uses the second segment as the kind (`test`), then the id as `sub`; the breadcrumb labels it "Tests". Other features open a control with `useOpenControl()` from `@/features/controls`, which navigates to its page. Notifications deep-link to the record (`/ws/controls/:id`, `/ws/issues/:id`).

**Vendors, People and Audits**:

| Address | Page |
|---|---|
| `/ws/vendors/:id`, `/ws/vendors/new` | vendor record, add vendor |
| `/ws/vendors/:id/reassess`, `/ws/vendors/:id/waiver` | record a reassessment, request a certificate waiver (form pages) |
| `/ws/people/:id`, `/ws/people/new` | person record, add contractor |
| `/ws/audits/:id`, `/ws/audits/new` | audit record (tabs: overview, requests, information requests, control testing, findings), new audit |

A record that was a tabbed drawer (vendor) becomes sections in the two-column layout; an audit, which already was a page with six table-heavy tabs, keeps its tabs under the standard page header. Other features open a person with `useOpenPerson()` from `@/features/people`.

**Evidence** (the list-plus-preview split screen becomes a register and a page):

| Address | Page |
|---|---|
| `/ws/evidence` | register: KPI strip, review tabs, type and collector filters |
| `/ws/evidence/:id`, `/ws/evidence/new`, `/ws/evidence/:id/edit` | record, add, edit |

Held back, still plain tables by design: review checklists, the vendor request queue and the standard terms list (not registers).

## Dashboards (wave C)

A dashboard page is a `KpiStrip` of the headline figures (the delta pill follows desirability, not direction), then charts from the shared kit: `LineChart` for a trend, `HBarList` for a ranked comparison, `DonutChart` for a mix. Every chart says its numbers in text (caption, summary, hidden data table, legend with counts) and colour is by tone, so no meaning rests on colour alone. Do not add a target line, a threshold or a delta unless the product defines one: the overview's demo deltas are the only invented figures, and they are unchanged.

Frameworks follows the register and record pattern: `/ws/frameworks` (table), `/ws/frameworks/:id` (page), `/ws/frameworks/new` (page). The risk heat map, the distribution tables and the breakdown bars are interactive filters into the register, so they stay as they are.

## AI surfaces (wave D)

Anything a model wrote is an `AIPanel`: the assistant's answers and its introduction. The panel says "AI-assisted" and "Review before you rely on this" in text, and its actions (Copy, Mark reviewed) are for a person to take afterwards. A person's own message is not an AI surface.

| Address | Page |
|---|---|
| `/ws/assistant`, `/ws/assistant/new` | views chosen in the sidebar (Ask, Custom agents, Run log, MCP access); create agent |
| `/ws/ai`, `/ws/ai/:id`, `/ws/ai/:id/edit`, `/ws/ai/new[/:shadowId]` | inventory, system (tabs kept), edit, register |
| `/ws/questionnaires`, `/ws/questionnaires/:id`, `/ws/questionnaires/import`, `/ws/questionnaires/answer` | in flight and answer library, questionnaire, import, add answer |

A questionnaire is addressed by its `Q-` id (assigned when first listed, stable for the session), not by its position in the list. The context-aware AI slide-over from the shell phase is still not built (it needs the assistant to be reachable from shared shell code, which the feature boundary forbids).

## Settings group (wave E)

| Address | Page |
|---|---|
| `/ws/integrations`, `/ws/integrations/:name` | connector register, connector |
| `/ws/api`, `/ws/api/new-key`, `/ws/api/new-webhook`, `/ws/api/new-test` | tabs of tables, three form pages |
| `/ws/team`, `/ws/team/invite` | members and settings tabs, invite |
| `/ws/billingws`, `/ws/billingws/plan`, `/ws/billingws/payment` | overview with invoices, plan, payment method |
| `/ws/auditlog` | table with category tabs, chain, RoPA and evidence views |

A secret is never kept on a page. A new API key is shown once in a dialog that opens after the form page has navigated back to the list (the shell closes dialogs on a route change), and a payment page keeps display values only.

## Admin Console and vendor portal (wave F)

Tokens and templates only. The Admin Console and the vendor portal take the same tokens as the workspace and no hex literal remains in either. Registers use `DataTable` (rates, admin log); summary strips use `KpiStrip` (rates, admin log, commitments). The vendor portal is a standalone, unbranded page: its security panel uses `--bg-inverse` and `--text-inverse`, its logo tile uses `--accent` with `--text-inverse`, and a `Stepper` shows the five stages. Not changed on purpose: elevation gates and second-admin approvals, the hash chain, what the portal stores or logs, and the vendor-facing wording.

## Display preferences and print (phase 6, step 1)

- **Density**: `appStore.density` is `comfortable` (default) or `compact`, saved with the theme and set on `<html data-density>`. Compact only changes the three spacing variables above; text size, control height and focus rings do not change. New dense components should read `--cell-y`, `--head-y` or `--tile-y` rather than a fixed padding.
- **Print**: the stylesheet is in `portal.css` (`@media print`). `AppShell` forces the light theme on `beforeprint`, so a dark-theme user does not print white on black. Anything that should not print takes the `no-print` class. DataTable prints its current page (the page size is the user's).

## Workspace colour and accessibility tests (phase 6, step 2)

- **Workspace colour**: a workspace chooses one preset (`src/lib/brand.ts`: violet default, blue, teal, green, slate). The values live in `portal.css` as `[data-brand="<id>"]` rules that override only the six `--c-brand-*` variables, plus the dark-theme accent set (the dark theme defines its own accent). `<html data-brand>` is set by the shell for workspace routes only. A tenant cannot enter a free colour: the choice is a closed list so a poor contrast pair cannot be chosen. To add a preset, add its three CSS rules and its id; `tests/unit/brand.test.ts` then fails until every text pair is at least 4.5:1 in both themes. Status colours (ok, warn, bad) never change with the brand.
- **Using the brand**: take colour from `--accent`, `--accent-weak`, `--accent-ink`, `--btn-primary*`. Never put a text colour that assumes the violet on an accent tint (the heat map once did); use `--ink` on tints.
- **Accessibility tests**: `e2e/a11y.spec.ts` (axe, WCAG 2.2 AA) runs in the end-to-end job. A new route is covered automatically if it is in the navigation; add record and form pages to its `EXTRA` list. Wait for an open animation to finish before scanning a dialog, or axe measures a half-faded colour. Automated rules catch a part of the problems: keyboard walk-through and screen-reader checks stay manual.
- **Excluded for now**: right-to-left and Arabic (needs a routing decision, which touches a protected file, and reviewed translations).

## Governance (phase 5)

- **Decisions from the bell (step 1)**: a pending workspace approval that the signed-in person may decide shows Approve and Reject in the notifications panel; a reason (at least 10 characters) is required and the decision is the module's own function, `decide` (`services/sodApprovals`), with the engine's `whyCannotApprove` deciding whether the item is offered at all. Nobody sees their own request, a request about themselves, an expired one, or one for a role they do not hold. Offered kinds: `ai.`, `vendor.`, `api.`, `assistant.`, `report.`, `trust.`, `q.` (`src/lib/inboxApprovals.ts`). Not offered, because their modules add rules the generic path does not know (for example the access second approver must differ from the first, risk needs board evidence, MFA and platform approvals need elevation and a named approver): they open their record. To offer a new kind inline, its module must decide it only through `decide`, with no extra pre-checks; add its prefix to `HOMES` and a test.
- **Refusal before recording**: `approvalKit.decideApproval` now refuses an approval whose change has no registered handler before it records anything, so an approval can never be stored as approved without being applied.
- **Delegation (step 2)**: Your account › Out of office & delegation (WS1; formerly My Work's Delegation tab) has a "Delegate your approvals" card for admins and owners (delegate, 1 to 14 days, reason; end at any time; what has been delegated to you). It changes who counts as the named approver for policies and member MFA resets, within the rules in `docs/security/SOD_MATRIX.md` section 9. To make another named-approver check delegation-aware, replace the "is the signed-in person this name" test with `actsAs(name, approval?)` from `@/lib/delegation`, record `onBehalfOf(...)` in the audit entry, and add a test.
- **Notification matrix (step 3)**: the bell has a Settings view with one group per kind of notice and a switch each for the bell and the email digest (`Switch` inside a `fieldset`). Approvals waiting for you are locked on in the bell. Rules and the draft status: `docs/security/SOD_MATRIX.md` section 10.
- **Autonomy ladder (step 4)**: the Assistant agents table shows each agent's rung with Raise autonomy (a dialog with the track record, the blocking reason when there is one, and a reason field) or Lower to suggests only (immediate). The create form shows the starting rung read-only. The Run log offers Reject applied change on changes an acting agent applied. Team & Rules has an "AI agent track record" segmented control (3, 2, Off). Acting agents show their certification (a warning chip with an icon for "Recertify by" and "Recertification due", muted text for "Certified until") and a Recertify action that opens an attestation dialog. Rules and the draft status: `docs/security/SOD_MATRIX.md` section 11.

## Kit additions from the design review (November 2026)

Tokens (`portal.css`, both themes unless noted):

| Token | Use |
|---|---|
| `--bg-inverse`, `--bg-inverse-2`, `--text-inverse`, `--text-inverse-muted`, `--border-inverse` | Inverse surfaces (chart tooltip, toast, vendor portal security panel). The dark theme now flips them to a light surface, so they no longer vanish into the dark canvas. |
| `--ring-inverse`, `--ok-ink-inverse`, `--bad-ink-inverse` | Focus ring, success tick and error icon on an inverse surface. |
| `--high-ink` | The High risk band in charts (between warning and danger), so a chart can match the heat map. Chart `Tone` has `high`. Also the Non-compliant compliance band (see Compliance status bands). |
| `--brand-mark` | The second square of the Selvara mark (`BrandMark`). Platform identity, not a status colour; a tenant preset does not change it. |

Native controls take `color-scheme` from the theme and `accent-color: var(--accent)`.

Components and props:

- **Toast:** `toast(msg, tone?, opts)` with `tone` `"ok"` (default, success tick), `"bad"` (alert icon, a hidden "Error:") or `"info"` (no icon). Every toast stays 7 seconds and holds while hovered or focused (C2). On a small screen (up to 760px wide or 500px high) it sits above the action row of an open dialog or drawer, so it never covers an action. `true` and `false` still work. The tone is never guessed from the text: pass `false` on every failure.
- **KPI strip:** columns follow the tile count (one row when the tiles fit, then balanced rows, by the strip's own width), so no row ends with an orphan tile. `DeltaPill` and `KpiTile.delta` take an optional `icon`; by default a trend arrow appears only for a signed change ("+3 pts", "-2"), otherwise the tone's state icon (good is a check). A fact that is not a change (a date, a count) goes in `caption`, not in a pill. `KpiCard` shows the filter icon when it toggles a filter (`pressed`) and an alert or clock icon before a bad or watch sub-text.
- **Stepper:** `futureLabel` (default "Projected"; a wizard passes "Next"); pass `current={steps.length}` when everything is done. On a narrow container it becomes a vertical list.
- **DataTable:** `DTColumn.nowrap` keeps IDs and short statuses on one line (set it on every ID column); `rowLabel` names rows in "Select …" and "Actions for …" when the key is not human (a user id); "Clear filters" appears only for a search or filter chip; the pager hides when there are no rows; the count says "1 row".
- **Popovers:** focus moves to the first item and back to the trigger; arrow keys, Home and End move between items; Tab closes; a popover near the bottom of the window opens upwards.
- **Dialogs and drawers:** one frame after opening, focus moves to the `[data-focus]` field (or the first focusable element), unless focus is already inside: a field someone has already clicked or typed into keeps it. Tab is trapped inside, and focus returns to the trigger on close.
- **Page:** `status` renders a status chip beside the title (record pages). `Ring` takes a `label` (for example "74/100"). `FormMessage` errors carry an alert icon.
- **Icons:** `dot` is a solid circle, `alert` the circled exclamation, `excl` the bare mark for a dot that is already a circle, `blank` an empty slot for an unchecked menu option, plus `copy`, `print` and `unlock`.
- **Tables:** the right-edge scroll shadow on `.tbl-wrap` and `.tabs` shows only while there is more to scroll. `.tbl td.num` cells never wrap.
- **Shell:** the route guard says "Your role does not open <module>." before it moves a person to their start page; the mobile drawer traps focus and has a close button; the vendor portal security panel is folded into "How this portal protects you".


## App frame, lists and AI mark (reference review, November 2026)

Decided by the owner from the FleetFlow reference comparison ([ui-review/REFERENCE-fleetflow.md](ui-review/REFERENCE-fleetflow.md)).
- **Frame:** the sidebar sits on the canvas (`--bg`), and `#topbar` with `main#content` form one rounded panel (`--radius-xl`), inset 8px. Phones keep the full-bleed layout.
- **Header row:**
  - the breadcrumb is sentence case (C1 / D3);
  - page titles use the light display weight;
  - `Page` takes an optional `eyebrow` (the Overview's date line);
  - global actions are search, Ask AI, the bell, the approvals pill (`lib/approvalsWaiting.ts`: the server's My Work figure in production, the demo review list otherwise), Help and the account menu.
  - The theme switch is in the account menu.
- **Cards:** keep the white surface with a soft border, `--radius-panel` and no shadow. `.panel-soft` is the grey summary panel for focus, AI and calendar content.
- **People and vendors (`components/ui/People.tsx`):**
  - `Avatar` and `Person` show generated initials and never photos. The initials are drawn by CSS from `data-i`, so a cell's text stays the name.
  - `VendorTile` shows an uploaded logo or a letter tile.
  - The six tones are token colours with white text.
- **Severity:** `SeverityBars` shows the word plus 1 to 4 bars. It is used in lists (issues, findings, the risk register's scores); records and cards keep chips.
- **Tables:**
  - `DTColumn.sub` adds a muted second line;
  - `DTFilter.more` puts a filter under "+ Add filter" until it is added or set ("Clear filters" puts it away again);
  - the "Sorted by" button opens a sort menu. The column-header sort still works.
- **AI mark:** `AiMark` (`.ai-mark`, a dark dot with an `--c-ai-400` ring) is the one sign of AI content or an AI action.

### Records, forms and the Overview (part 2)
- **Back:** a record or form page shows a round back button (`.back-round`) beside the title, labelled "Back to <list>". The breadcrumb still links the list.
- **Decide button:** an approve or decide action uses `.btn-decide` (the inverse button), so the decision stands apart from secondary actions.
- **History:** `components/kit/RecordHistory.tsx` lists audit-log entries for one record id, newest first, on issue and control pages. In production it shows only to roles that can read the audit log.
- **Documents:** `DocGrid` and `DocCard` (`components/ui/Docs.tsx`) show attachments as cards with a type badge taken from the file extension, used on the evidence record.
- **Forms:**
  - sections sit on `--surface-2` with numbered headings;
  - `FormActions` renders its buttons in the page header through `PageActsSlot` (one copy; the header button submits the form);
  - `.form-with-summary` adds a summary aside that follows the fields, with an advisory note (`.advisory`) that informs but never blocks saving. The issue form uses it.
- **Overview:**
  - `FocusCard` shows the single most urgent item: an audit within 60 days, else the oldest overdue High or Critical issue, else the next audit. It includes its stage track and one decide button.
  - `ComplianceCalendar` shows the next six months of audits, policy reviews and vendor reassessments. Overdue markers sit at today in red with "overdue" in their name. Only modules the role can open are shown.

### AI features and agents (part 3)
- **Facts first:**
  - `lib/insights.ts` computes the posture brief, the suggested next steps and record summaries by fixed rules. The UI says "Computed from …".
  - AI is only asked for wording: `components/kit/AiWording.tsx` ("Write with AI") and `AskPanel.tsx` ("Ask about this report") post to the Assistant (`/ws/assistant/ask`) and show the answer in `AIPanel` as a draft.
  - The demonstration words the facts with a template and says so in the panel's meta line.
  - Both components render nothing for roles that cannot open the AI Assistant.
- **Record summary:** `components/kit/ExplainCard.tsx` ("What happened / Why it matters / Suggested next step") is on issue and risk records.
- **Prefill:**
  - `components/kit/PrefillBanner.tsx` with `usePrefilled()`. Filled fields get `.field.prefilled` (accent-weak fill and accent border) and a "From document" tag in the label until edited, so the state is never shown by tint alone.
  - `lib/docText.ts` reads PDF, .docx and text in the browser, within its size limits; `lib/prefill.ts` holds the field rules shared with the server.
- **Agents:**
  - `features/assistant/AgentsOverview.tsx` provides the summary band (`KpiStrip`), the "Runs on its own" and "Asks you first" lists, and agent cards with an `AutonomyMeter` (bars plus the rung's name).
  - Cards and table share the same actions; the view choice is a `Segmented` control.
- **Kit:** `HBarList` takes `wrap` to put long labels above their bars.

### Settings, Help centre and logos (part 4)
- **Settings (R37):**
  - `components/shell/SettingsMenu.tsx` wraps every module of the nav's Settings group in `.settings-layout`: a menu (`nav aria-label="Settings"`) on the left and the page on the right.
  - The modules keep their own routes. The sidebar shows the group as one "Settings" entry that opens the first page the role can open.
  - Below 900px of content width the menu becomes a scrolling row.
- **Key–value cards (R38):** `KvCard` (`components/ui/KvCard.tsx`) shows label and value rows with an Edit button in the header. The caller swaps the card for the fields.
- **Help centre (R4):**
  - `/help` is outside the role-gated spaces, like `/auth`: the route space is `auth` and the module is `help`.
  - Guides live in `data/helpArticles.ts`. `searchArticles` needs every word for the search box and accepts any strong match for suggestions.
  - Questions are in `services/help.ts`. A thread uses `.help-thread`, and support replies are tinted accent-weak with "Selvara support" in the byline.
- **Vendor logos (R14):** `VendorTile` shows `logo` when set. `lib/logoImage.ts` redraws uploads to a 128px PNG and checks the data URL, the same way in the browser and on the server.

### Reports, charts and the phone tab bar (part 5)
- **Period (R34):** `lib/period.ts` holds one choice (7 days, 30 days or the quarter to date) shared by Reports and the Overview's trend, remembered in this browser only. Use `Segmented` labelled "Period" in the page header; put the range in the eyebrow ("Reports · 25 Oct to 23 Nov").
  - History is never invented in production: a chart that needs stored history shows today's figure and says the trend appears once daily figures are recorded. The demonstration's history comes from `demoSeries` and `demoIssueFlow`, which are fixed and end at today's real figure.
- **Charts (R35):**
  - `LineChart` takes a `target` (dashed line and label).
  - `HBarList` takes a `target`: a marker on every track, a key under the chart, and a summary saying how many rows reach it. Show at most eight rows and say how many more there are.
  - `PairBarChart` draws two series per period (for example closed and opened). The last group is "now" at full strength; earlier groups are lighter. Counts use whole-number ticks.
  - The visually hidden data table sits inside a hidden `div`, because a table ignores a 1px width and would widen the page on a phone.
- **Phone tab bar (R5):** `components/shell/TabBar.tsx`, shown only below 760px as a third grid row under the content. Up to four places the role can open, then More, which opens the sidebar drawer. Counts sit on the icon and the link's name says what they count ("Issues, 6 open"). Toasts move up above the bar.

## Layout follows the space it has

The sidebar takes about 280px when open, so the content of a 1024px window is narrower than a 768px phone layout expects. Page layout therefore responds to the **content's own width**, not only to the window:
- `main#content` and `#topbar` are size containers (`container: content` and `container: topbar`). Under 760px of content, `.panels`, `.split`, `.grid2`, `.rgrid2/3` and `.fwsplit` stack to one column and the page scrolls (the phone rules); under 900px, `.rgrid3` goes to two columns. The top bar folds the search to its icon under 640px and drops the name in the account button and the company crumb under 560px.
- Grid children get `min-width:0`, so a wide table scrolls inside its card instead of widening the page.
- Card heads (`.c-head`), segmented controls (`.seg`) and KPI figures wrap rather than overflow. A long KPI figure (more than 6 characters, such as `$16,750.00`) shrinks with its tile; short ones keep the full size.
- Anything drawn at a fixed position next to an element (tour, popover, rail flyout) follows the element with `useAnchorWatch`, never a one-off measurement.

### Owner layout review (November 2026)
Rules that changed after the owner's screen-by-screen review (before/after evidence in the PR):
- **Cards keep the height of their content.** `.panels` no longer stretches to the bottom of the window, and module cards no longer carry `flex: 1 1 auto`; a long register grows and the page scrolls. Cards side by side in one row share the tallest card's height. Only the chat assistant keeps a full-height panel.
- ~~Running text is justified, with hyphenation~~ (reversed on 2026-11-26, see "Fix once, apply everywhere" below: all text is left-aligned and never hyphenated). Form text runs the full card width; the class `.fields-cap` keeps only inputs, selects and button rows at a readable width (640px).
- **Paragraphs in cards are stretched to both edges** (owner decision, 2026-12-22; rule A1b in `portal.css`). This applies to running paragraphs only, without hyphenation; labels, list items, table cells and empty states keep their alignment. In a narrow card this can open wide gaps between words, which the owner accepted.
- **A list of facts in the wide column of a record page runs in two columns** (`.meta-grid` inside `.rec-main`, or `.meta-grid.cols2`); the side rail keeps one column.
- **Table columns share room by need** (2026-12-23). `DataTable` moves spare width to the columns whose text is cut, and a column marked `fit` (a rating with its label, a due state, a short ID) is never cut while the table fits its container. Give a new rating or state column `fit: true`; do not hand-tune widths to stop a label being cut.
- **One helper text size**, `--fs-help` (13px, `.8125rem`), for help text and banners.
- **Plain forms space their fields** (12px between a field and what follows) unless the form lays itself out (`.rec-form`, or a `gap` of its own).
- **One empty state.** `Empty` has a `compact` form (icon, title, one line) for empty lists inside a card; no plain "No …" sentences.
- **Tables** drop a column that is empty in every row (`emptyWhen`), and a name cell does not repeat a value that has its own column.
- **Tab bars** stay on one line and scroll sideways on a phone; arrow keys, Home and End move between tabs on every tab bar (`lib/tabKeys.ts`, installed by the shell).
- **Guided tours** place the bubble beside a large area, never over the fields it describes.

## Guided tours

Each module has a short walkthrough (`src/data/tours/*`, engine `src/components/kit/Tour.tsx`): a bubble that points at one part of the page at a time with **Back**, **Next** (**Done** on the last step) and **Skip tour**. It replaces the old banner tips.
- **Writing a tour:** 3 to 7 steps, plain second-person sentences of at most about 220 characters, in reading order: what the page is for, the summary, the main list, the main action, tabs, who approves what. Keep compliance wording exact. Point at elements with `data-tour="<module>-<part>"` hooks in the module's own markup, on an element with size (not `display: contents`). A step whose element is not on the page is left out, so steps for actions a role cannot take simply do not show. Raise `version` when people should see the tour again.
- **When it starts:** on the module's main page, by the person's preference, which is saved on their account (`GET/PUT /api/me/tours`; this browser in the demo): **First visit only** (default), **Again after updates** (also when the tour's version goes up) or **Off**. The setting is in Your account › Profile, Guided tours, with **Show all tours again**. Finishing or skipping counts as seen. A tour never starts over a dialog, and not under browser automation unless a test opts in (`localStorage["selvara.tours.e2e"] = "1"`).
- **Replay:** Help (the question mark in the header) › "Take the tour of this page".
- **Tours by role:** a module's tour can have variants written for a role group (`variants` in `src/data/tours/types.ts`): **manage** (Company Admin, Owner), **contribute** (Risk Analyst, Member), **readonly** (Trust Center Visitor, Auditor), **vendor**, **billing** (Billing admin), and in the Admin Console **super** and **support**. A role whose group has no variant sees the module's general tour (`tourFor` in `src/data/tours/index.ts`). "Seen" is remembered per module and variant (`vendors.manage`), so a person whose role changes sees their new group's tour once. A step that concerns one role of the group only names it (`roles` on the step, base role ids), so the other role does not see it; the tour is still the group's and is remembered once per group. A variant has its own `version`; raise it only when its content changes materially. Same tours in the demonstration and production builds.
- **Where tours start:** on a module's main page in the workspace and the Admin Console, and on Your account and the Help centre's main page.
- **Following the page:** the ring and bubble re-measure their element every frame while a tour is open (`src/hooks/useAnchorWatch.ts`), so they stay on it when the page scrolls, the sidebar collapses or expands, or content loads. If a layout change (cards stacking or unstacking) takes the element out of view, the page scrolls it back; the bubble is always kept on screen. Popovers and the collapsed-rail flyouts use the same hook.
- **Accessibility:** the bubble is a labelled non-modal dialog that takes focus on each step and returns it at the end. Escape skips, and the left and right arrow keys move between steps. The page stays usable; a ring marks the element. Below 600px wide the bubble is a bottom sheet.

## Fix once, apply everywhere (owner design rules, November 2026)

Recurring layout defects are fixed in the shared components and tokens, never screen by screen. A screen that needs something different adds a documented variant to the component; it does not add an inline value.

**Tokens** (`portal.css`, `:root`): spacing scale `--space-1` to `--space-6`; `--section-gap` (between page blocks: KPI strip, card rows, tables); `--grid-gap` (between cards, rows and columns alike); `--card-pad`; `--card-head-h` (52px, every card header, with or without a badge, link or segmented control); `--card-min` (narrowest card before a grid wraps); `--panel-max` (a capped dashboard panel body); `--text-max`; rhythm tokens `--rhythm-heading`, `--rhythm-para`, `--rhythm-help`.

**Text (A1 to A5).** All text is left-aligned (`text-align: start`) and never hyphenated by the browser (`hyphens: manual`). Identifiers, code, keys, endpoints and variable names go in `<code>` (monospace, never hyphenated, wraps anywhere rather than leaving its card). An empty paragraph takes no space. The time-of-day greeting comes from `lib/greeting.ts`: "Hello" from midnight to 04:59, then "Good Morning", "Good Afternoon" and "Good Evening" (title case), from the person's own clock.

**KPI strip and tiles (B1 to B8).** `KpiStrip` lays tiles out on one grid with one gap; columns follow the tile count so no row is left part-empty (6 tiles: 3 per row until the strip is 1200px wide; 5 tiles: one row until it is under 900px). `KpiTile` has three fixed rows: label (top-left) with the status badge in the fixed top-right slot, then the value, then the supporting text. The value is one size for every tile of a strip, stays on one line with its % sign or unit, and uses tabular figures. A long label ends in an ellipsis with the full label on hover. A page-level `.scroll` is a stack with `--section-gap`, so the strip never touches the cards below.

**Card grid (C1 to C4).** `CardGrid` (`cols` 2, 3 or 4) is the one grid for side-by-side cards. Cards in a row are one width and stretch to one height; a short last row grows to fill the width (no orphan card beside an empty gap). `capped` (dashboard panels) stops each card body at `--panel-max` and scrolls inside, so one long list cannot stretch the row and leave its neighbours mostly blank. A control row that does not fit a card header (a period switch) goes in `.c-toolbar` at the top of the body, so headers keep one height.

**Focus and tabs (E1, E2).** Focus rings appear for the keyboard only (`:focus-visible`); a mouse click leaves no outline. A filter that switches what a list shows is a `.tabs` tablist with the white-pill selected style, the same everywhere.

**Not assessed (E5).** A readiness or compliance figure with nothing assessed shows "Not assessed" (or "—" in a narrow cell) in neutral colour. Red is for assessed and failing. `fwAssessed` and `readinessRows` in `lib/frameworks.ts` decide it; assessed frameworks sort first, furthest from target first.

**Components (PR 2 of the design brief).**
- **Modal (G2):** the title has a close icon. There is one footer, with the primary action on the right and Cancel on its left. Esc, Cancel and the close icon dismiss it. There is no separate "Close" button, and a modal with no actions has no footer.
- **Listbox (G1, `Listbox` and `SelectList` in `components/ui/Controls.tsx`):** `SelectList` is a drop-in for `<select>` in dialogs, with the same props, `<option>` children and a `<label htmlFor>`. Every dialog uses it; page forms use the kit's native `Select` (below). In tests, choose an option with `pickOption` from `e2e/helpers.ts`. the single-choice control in dialogs. It opens in the flow under its field, never over the dialog. Arrow keys, Home, End, Enter and Space work, and Esc closes the list before it closes the dialog. An option that can't be chosen is shown disabled with its reason (G3: Change role lists every role a member can hold).
- **Select (WS8, owner decision D11, `components/ui/Select.tsx`):** the one native select. Every `<select>` in the app is `<Select>` with the same props and `<option>` children (a unit guard, `tests/unit/select.test.tsx`, fails on a bare `<select>`). It keeps everything native (the keyboard, the screen reader's announcement, the phone's own picker) and draws the rest the same way everywhere and the same as `SelectList`'s button:
  - the browser's arrow is replaced by the kit's 16px chevron (`.sel-chev`, `--muted`), 11px from the end, centred on the field's height at every height (2.25rem, 44px below 760px, the compact 1.75rem, large text);
  - the text box ends before a gutter for the chevron (`padding-inline-end` 11px + 16px + `--space-2`), so the chosen text never runs under it and a long choice ends in an ellipsis; logical properties, so it mirrors in a right-to-left page;
  - hover darkens the edge to `--muted`; focus is the `--accent` edge and the `--accent-weak` ring (as every field); disabled is `--surface-2` with the `--line` edge, `--muted` text and the not-allowed cursor, and hover does not change it (the same for `SelectList`'s button); in forced colours the chevron takes the system's text colour;
  - the wrapper (`.sel`) owns the size and fills its row; `boxStyle` sizes it in a flex row (flex or a fixed width), `inline` makes it as wide as its choice, `compact` is the toolbar size (DataTable's "Rows per page" is both).
  Deliberate deviation: a native select's open list is drawn by the browser and the operating system, not the kit, and may cover the page; that is why dialogs keep `SelectList`, which opens in the dialog's flow. Three dialog fields stay native `Select`s, as before, because they choose from a long list of people or controls that the platform's list (and a search box above it) handles better: `AssigneePicker` and the control of the evidence request form, and the person of `BulkAssign`. The geometry is measured in `e2e/select.spec.ts` (320px, the longest choice of the app).
- **Empty states (H1 to H3):** `Empty` is the one component. A full empty state inside a card keeps a minimum height. `DataTable` says "Nothing matches these filters" only while a search or filter is on, with a Clear filters link. An empty tab view says "Nothing in this view". Otherwise it shows the table's own `emptyText`, for example "No events yet", or "Nothing here yet".
- **Forms (F1 to F4):** a field is label, then input, then helper text, and helper text keeps `--rhythm-help` before the next label or section. `.form-row` puts one row of inputs on an equal-column grid; `.form-stack` spaces a form's blocks; `.form-acts` holds the buttons. Section labels (`.sectitle`) have one spacing above and below. Placeholders are lighter and italic, so they never read as values.
- **Settings rows (F5, D4):** `SettingsRow` puts the title and description on the left and a 260px control column on the right, level with the title, with the status first and the action under it. A settings list fills its container; descriptions keep `--text-max`.
- **Cards (C5 to C7):** a card's action sits in its `.c-foot`. When a card can't act, every card of that type shows the same button disabled, with the reason under it. Cards never sit inside cards; a group of cards gets a `.sec-h` section heading instead. Checklists (`.checklist`) align the icon, text and status columns.
- **Badges and buttons (E3, E4):** a count in a card header is always a `.tag`. Disabled buttons of every kind share one greyed look and say why. The destructive secondary button (`.btn-danger`) has a red border and red text, so an enabled one never looks disabled.
- **Your account (C6, D2, D3; WS1):** "Your account" is the Settings menu's group and the breadcrumb; each section's name is the page title, with "Your account" as its eyebrow. The pages sit inside the Settings menu, and their cards sit directly on the page.
- **Integrations (J2):** a connector the platform hasn't configured says "This connector isn't available yet. Contact your platform administrator." The platform's variable names appear only in docs/guides/SUPABASE.md, for platform staff.

**Data tables and audit logs (PR 3 of the design brief).**
- **Widths (I2):** every `DataTable` uses a fixed layout with one `<col>` width per column. The width comes from the column's own `width`, otherwise from the shared map in `lib/columnWidths.ts` (by column key), otherwise from `COL_DEFAULT`. When the defaults don't fit, they shrink together to as little as 70%. Only a table that still doesn't fit scrolls, inside its own container. Widths depend only on the container and this configuration, so paging, sorting and filtering never move a column. The table's width is set in pixels, because a percentage width resolves against the wrong box in the page's flex layout. Don't name a class `fixed`: it is a Tailwind utility (`position: fixed`).
- **Resizing (I3):** each header has a handle on its right edge. Drag it, or focus it and use the arrow keys (16px a step). Widths are kept in `sessionStorage` for the session only and are cleared at sign-out, so every sign-in starts from the defaults.
- **Cells (I4):** cell content stays on one line and ends in an ellipsis; the full value is in the tooltip.
- **Row actions (I5):** row actions sit in a visible, labelled "Actions" column, in the same order on every row. Frameworks moved Snooze and Bring in out of its Status and Scope columns.
- **Audit logs (I1, I6):** the Admin Console page is called "Audit Logs" everywhere. A sign-in or account entry's Detail says what happened and how (method, device), never the actor's name again. Audit records can only be exported: there is no edit or delete action. An actor shown as "<Name>" was stored with those characters; React escapes every value, so this is data, not an escaping fault.

## Times, record stamps and Activity (phase 2, WS7)

- **Every server time** is shown with `<When at={…} />` (`components/ui/When.tsx`): "1 Dec 2026, 14:09 PKT", in the reader's zone (their own
  choice on Your account, else the company's default in Team & Rules, else the browser's), always with the zone's name; the same instant in
  UTC is in the tooltip and the machine value in `<time datetime>`. Never a hand-built date string and never `toLocaleString` on a server time.
- **Lists** use `<RelTime at={…} />` ("2h ago"; the date after a week), with the full time in the tooltip and, for screen readers, in place of
  the short form.
- **Dates stay dates.** A value that is only a day (a due date, an effective date, an older record that kept only the day, "28 Oct 2026") is
  shown as a date and never given a time; parse with `parseWhen` (`lib/format.ts`), which says which kind a value is.
- **Record pages** show `<RecordStamps>` ("Created by X · time · Last modified by Y · time") and Details and Activity tabs (`RecordTabs`,
  `components/kit/ActivityPanel.tsx`); a record without its own page opens its Activity in a dialog (`openActivity`). Changes read "Field: from
  → to" in words, never as colour alone; "on behalf of" names the delegator.

## Mapping views (November 2026)

The three mapping views follow the original sources (`GRC_Unified_Compliance_Dashboard.html`, "Controls and tests") and read each control's own mappings (`map`):

- **Cross-framework matrix** (Controls & Tests, third tab): a `DataTable` with one column per chosen in-scope catalogue (the six with most mapped controls until the reader picks, with `fchip` toggles showing passing over mapped controls). A cell (`.mx-cell`) is the number of requirements the control satisfies there, with the control's status as its icon and tone, never colour alone; opening it shows the requirement ids and titles in a drawer. The CSV export uses the columns shown.
- **Requirements satisfied** (a control's page, main column): mapped requirements grouped by framework, each id with its catalogue title (`.req-list`, shared code column from `codeWidth` in `lib/format.ts`); an id opens the framework page on that requirement. A legacy short reference that does not resolve is plain text with an "Unresolved" tag; the card's help line explains it once ("not in the catalogue, kept for review").
- **Mapped controls** (an opened requirement on a framework page): each control's id, title and status, with Remove for an admin.

Every view carries the draft-for-compliance-review note.

**Second UI review (v0.4, `UI_REVIEW_2.md`), approved rules.**
- **Page states (A1, C2):** a module that is loading shows `PageSkeleton` (a register or a record shape), after 10 seconds a "taking longer" message, and a failed load or a page that throws shows `PageLoadError` with Retry (`PageBoundary`). Offline, a banner says what still works. In production a register or record shows its skeleton while the records load. After a change the records are read again behind the page: the page stays, inert and `aria-busy` for that moment, and its skeleton is only for the first load of a company and role (or a page opened during a read). So a screen that copies a record into fields uses `useRecordField` (`hooks/useRecordField.ts`): a field nobody typed in follows the record, a typed one is kept, and `saved()` returns it to the record, except what was typed while the save was running, which stays (`saved(stored)` when the change stored another value than the field held); when somebody else changed a typed field, saving is refused as a stale copy. A field that is cleared after its text was sent keeps later typing with `unlessTyped` (`lib/unlessTyped.ts`), and is cleared only by the change that sent it. That needs the record's version (`_v`) in what the server sends, and its id where `lib/recordPath.ts` reads it. What a person asked or typed for one record (an AI draft, a review note) is keyed by that record, so the next one opened starts without it. Use `Skeleton`, never "Loading…" text.
- **KPI tiles (A2 / D2):** the badge moves under the label only when both do not fit; tiles in one row share row heights (subgrid), so values line up.
- **Tables (A3 / D1):** a column that holds status chips is at least as wide as its widest chip group (measured), the Actions column is as wide as its content, the `title` or `name` column takes the spare width and is the last text column to shrink, and two or more row actions fold into `RowActions` ("More actions"). Below 1440px the Settings menu is a row of tabs. No results echo the search and offer Clear search; an empty list offers one next step (`emptyAction`).
- **Forms (A4, A5):** `FormMessage` keeps its icon inline (`.form-msg`); the field that failed is the one marked invalid and focused; validation runs in the service as well as the form.
- **Kit tables on phones (F-32):** when a `Table` scrolls sideways, its last column, if it is the Actions column (header "" or "Actions"), sticks to the right edge, so row actions never sit off-screen.
- **Consequential actions (A6):** irreversible or compliance-relevant actions confirm and state the consequence; reversible ones offer Undo in the toast. Record fields that carry a segregation-of-duties effect (risk scores) do not save on change: the draft has an explicit Save that states the effect, and Discard.
- **Session end (A8):** `lib/sessionEnd.ts` keeps the page and an open form's or dialog's fields (never passwords, codes, secrets or tokens) in this tab for the same person in the same company, and the sign-in page says why. After the sign-in the fields are filled back in and a message asks the person to check them, then save. A field comes back by its `id`, so give every field of a form an `id` that stays the same; `data-no-draft` leaves out a field that may hold a secret (a field with a password, one-time-code or card `autocomplete` is always left out). A part of a page that shows one record without naming it in the address carries `data-draft-of` with the record's id, so its text returns to that record only. Fields the person did not change keep what the page shows.
- **Details (A9):** in a narrow side column or with large text, each label sits above its value.
- **Colour (B2):** `.banner.info` is neutral (lavender is for AI only), Closed and Verified are success green (`ok`), and a segment whose tone is close to a neighbour's is hatched. The board pack reads the portal's tokens and the workspace colour.
- **Targets and structure (B4, C4):** 24px minimum targets (WCAG 2.5.8) for checkboxes, sort buttons, table search, calendar markers and chart points; card titles are `h2` under the page `h1`; an empty table header is a hidden "Actions"; a scrolling `Table` takes a `label`. Below 760px buttons, selects, tabs and pagination are at least 44px.
- **Facts (C1):** structured facts (version, owner, approval date) use `Facts` (labelled pairs), not middle-dot strings.


## Table export and bulk actions (WS3, phase 3a)

- **No floating selection bar.** The former `.dt-bulk` bar (a sticky, inverse "N selected · Export selected" pill) is gone. When rows are selected, the bulk actions sit in `.dt-selbar`, a plain band in the table's own flow directly under its toolbar (`--accent-weak` background, a hairline above, `btn-secondary sm` buttons, "Clear selection" as a ghost button with an icon and a label). It is a `role="toolbar"` named "Actions for N selected", with the count in a polite live region. Deliberate deviation from the earlier floating bar: a band in the flow never covers the last rows or the pager, and it scrolls with the table it belongs to.
- **Selection only for a real bulk action.** `DataTable` shows checkboxes only when `bulk` is given. Approved bulk actions (decision D6): Controls (Assign owner), Evidence (Assign reviewer), Access account inventory (Start recertification), Risk register (Assign owner), Issues (Assign owner). Every other table has no checkbox column. A bulk action opens `openBulkAssign` (`components/kit/BulkAssign.tsx`): the choice, then each record's outcome with an icon and a word (never colour alone), so a partial result reads as one.
- **One Export, in the toolbar.** `export={useTableExport("<dataset>")}` (`components/kit/TableExport.tsx`) adds an `Export` button (download icon, `btn-secondary sm`, accessible name "Export <table label>") at the end of the toolbar, before Columns. It is shown only to people the server says may export (the module's export permission). It sends the table's tab, search and filters; a page that keeps filters outside the table (the risk register, the vendor tier cards) adds them with `extra`. There is no export of a selection.
- **Phase 3c-1.** The toolbar Export is on the Frameworks, Tests, Cross-framework matrix, AI inventory, Questionnaires, Answer library, Commitments and Audits tables (group A), and, phase 3c-1b, on Integrations › connections, API keys, Webhooks, Assistant agents (Table view), Invoices and Team & Rules › Requests (group B, step-up by default). `RequestsTable` (`components/kit/serverRequests.tsx`) takes the table's Export as `exportAs`. A framework page has **Export requirements** (secondary button with the download icon, next to Export gap assessment) for its requirement pane, which is not a `DataTable`. Team & Rules › Export permissions adds **Step-up before export**: a `DataTable` of exports with the step-up as an icon and a word (`shieldcheck` Needed, `dot` Not needed), the default as text, and "Change step-up list" (checkboxes grouped by module; unticking asks for a reason; the primary button reads "Ask for approval" when anything is taken off). A waiting request shows the `clock` chip "Taking exports off waits for approval"; the requests list below holds widenings and step-up requests together.
- **Step-up prompt.** An export on the company's step-up list opens "Confirm it's you" (`askStepUp`, `components/kit/StepUpPrompt.tsx`): password and authenticator code, or "Use a passkey"; without either factor it says to add one under Your account › Security, with a button there. The demonstration build shows its one-time code in the standard `DemoCodeNotice`. WS1: the same prompt, with its own words (`StepUpCopy`: why it asks, the demonstration line and the confirm button, for example "Confirm and delegate"), asks before a delegation is started, extended or ended; `withStepUp` asks, runs the change with the token and asks once more if the token lapsed on the way.
- **Export warnings (phase 3c-1c).** Two outcomes the person must read open a dialog that stays until "OK" (`showExportOutcome` in `components/kit/TableExport.tsx`), never a toast that disappears: **Export refused** (`Chip cls="bad"` with the `x` icon and "Refused: secret-looking values", then the server's sentence: how many values, the column and record of each, never a value, and who reviews it) and **Export cut short** (`Chip cls="warn"` with the `alert` icon and "Warning: cut at the row limit", then "This export is incomplete. This table holds more than 5,000 records and only the oldest 5,000 can be read, so newer records are missing from the file." and the saved file name). The sentence is in a `role="alert"` paragraph. Status is always icon and word.
- **Flagged exports (phase 3c-1c).** Team & Rules › Export permissions › Flagged exports is a kit `DataTable` (tabs Waiting for review and History; columns Flag, Requested by, Export with its filters, Found with the locations as a muted second line, Status, Actions). Status chips: Waiting for review (`warn`, clock), Allowed once (`info`, check), Used (`ok`, check), Refused, Blocked (person), Blocked (company) (`bad`, x), Expired (`neutral`, clock). The four decisions are `RowActions` (a "More actions for EXF-n" menu); each opens a confirmation with what happens and an optional note ("Allow once" primary, the others `btn-danger`). The requester's own row shows "You asked for this export: another company admin decides." instead. The blocks below: the company-wide state as a chip (Blocked or Not blocked) with Lift block (`btn-secondary sm`, unlock icon), and a `DataTable` of blocked people with Lift block per row; a waiting request shows "Lifting waits for approval" (`warn`, clock).

## Your account and delegation banners (WS1)

- **Your account in sections.** Settings › Your account is three sections with their own addresses, listed in the Settings menu under the group "Your account" (a row of tabs below 1440px, like every Settings page): **Profile** (`/auth/profile`: name, email, role and company as `Facts`, read only, then Time zone and Guided tours), **Security** (`/auth/security`: Sign-in history, Two-step verification with recovery codes, Active sessions, **Session rules**, Passkeys, Change password, Security activity) and **Out of office & delegation** (`/auth/delegation`, only for company admins and owners; another role who opens the address reads who it is for). The demonstration build adds **Sign-in previews** (`/auth/previews`). The sections and their order are in `lib/accountSections.ts`; the menu shows only the sections the role is offered (deny by default). `/auth` opens Security and `/auth#tours` opens Profile at Guided tours; My Work's old Account security and Delegation tabs (`?tab=`, `/ws/work/<tab>`, `/ws/me#security`) open their sections.
- **Session rules** (Security): the rules in one sentence from `lib/sessionEnd.ts` `SESSION_RULES` (built from `lib/credentials.ts` `POLICY`), the demonstration's 1-hour limit for demo accounts, and which actions ask you to confirm it's you again. The sign-in page after a session ends no longer repeats them: it says why in one short sentence (`whyText`), for example "Your session ended. Sign in to continue."
- **My Work** has two tabs, Tasks and Policies. The My tasks card's header carries a `btn-ghost sm` link "Away? Delegate your approvals" (calendar icon) to the delegation section, for admins and owners only.
- **Out of office & delegation:** a `CardGrid` of two cards. "Delegate your approvals" holds either the start form (`Select`s for Delegate to and For, a reason textarea, the primary "Delegate my approvals") or, while one is live, a `.banner.info` with the `Chip` "Delegated" (`swap` icon), to whom, until when (`When`), the reason and "End delegation", then the extend form ("Extend by", only the days still within the 14-day maximum, a reason, the secondary "Extend delegation"; at the maximum a help line says so). "Delegated to you" lists the delegations covered, or the compact `Empty` "Nothing delegated to you". Each change opens the step-up prompt first.
- **Company changed in another tab** (`components/shell/CompanyChanged.tsx`, production only): a `.banner.warn` with `role="alert"`, an icon and the words "You switched to X in another tab.", fixed at the top of the window and above an open dialog (its Reload button is in the dialog's Tab round). It covers nothing that is typed and does not go away until the page is reloaded or the session is back in this page's company.
- **Delegation banners** (`components/kit/DelegationBanners.tsx`, in the shell under the closing and offline banners, on every page except the delegation section itself and the Admin Console): `.banner.info.deleg-banner`, a flex row that wraps, with a status `Chip` (icon and word: "Delegated" with `swap` for the person who handed over their approvals, "Covering" with `user` for the delegate), one sentence ("Your approvals are delegated to **Casey Morgan** until <time>." / "You are covering **Jordan Avery**'s approvals until <time>."), then the actions on the right: Manage or Details (`btn-ghost sm`), End delegation (`btn-secondary sm`, the delegator's banner only, with the step-up) and a close icon button "Dismiss … for this session". A dismissed banner stays hidden for this browser tab's session (`sessionStorage`) and shows again after an extension or in a new session.
- **Audit log:** the Actor cell of an action taken under a delegation reads "<delegate> on behalf of <delegator>" (`.act-behalf`, as a record's Activity).

## Evidence requests and My Work counts (phase 4, WS4 and WS9)

- **One request form** (`components/kit/EvidenceRequestForm.tsx`): `openRequestEvidence(L, target)` from a control, a framework requirement's mapped control or the Evidence page (which adds a control picker), and `openRequestEvidenceBulk(L, ids)` for the Controls bulk action (one request per control, with each outcome listed as in `BulkAssign`). `AssigneePicker` is a search box above a `Select` (type to narrow, then choose), used by the reassign dialog too. The form's buttons sit in the dialog's footer (`LayerFoot`), which is outside the `<form>`: they call the action directly, or are `type="submit"`, which `LayerFoot` passes on to the form it stands in (Enter in a field works too).
- **`ErStatusChip`**: a request's status always as an icon and a word (Open, Submitted, Accepted, Returned, Cancelled, Overdue); "Rejected" reads "Returned" because the request went back to its assignee.
- **My tasks** lists every open task with a kind chip, the title, a detail line, its due state in words ("Overdue since 3 Jan 2027" with the alert icon, "Due today", "Due 20 Jan 2027", "No due date") and one button that opens its page; the policies to acknowledge follow under their own heading. The summary cards, the greeting, the header pill and the sidebar badge read the same object (`lib/actionable.ts`), so they never disagree.
- **The bell in production** reads the server's feed (`services/notices.ts`): newest first with "Show older notifications", each notice with its time and a Read or Unread chip (icon and word, plus the unread dot), Mark all read; opening a notice marks it read and opens its record: the record's own page when the reader's role opens its module, else My Work. A notice carries no link only when nothing is left to open (access that ended, a request the reader no longer sees). A risk opens at `/ws/risk/<id>` and access requests at `/ws/access/requests`, for notices and My Work alike.

## Compliance status bands (owner decision 2026-12-06)

A framework's readiness is shown in one of five bands, defined once in `lib/frameworks.ts` (`FW_BANDS`, `fwBandOf`, `fwBand` for the ink, `fwBandLabel` for the name). Never write the cut-offs again in a screen: `tests/unit/frameworks.test.ts` refuses another copy.

| Band | Range | Ink | Icon | Chip / KPI tone |
|---|---|---|---|---|
| Compliant | 85% and above | `--ok-ink` | `check` | `ok` / good |
| Largely compliant | 75% to 84% | `--ok-ink` | `check` | `ok` / ok |
| Partially compliant | 65% to 74% | `--warn-ink` | `clock` | `warn` / watch |
| Non-compliant | 50% to 64% | `--high-ink` | `alert` | `bad` / bad |
| Critically non-compliant | under 50% | `--bad-ink` | `x` | `bad` / bad |

- **Five bands on four status inks.** No new colour token was added. Largely compliant shares the success ink with Compliant (both count as satisfactory, as in FATF ratings); the name, the range and the KPI tone tell them apart. The colour is never the only signal: every band shows its icon and its name.
- **Deliberate deviation:** `--high-ink` was for charts only (the High risk band). It is also the ink of the Non-compliant band's bar, icon and name, between the warning and the danger ink, so the order of the bands reads the same as the risk heat map. As text it passes AA in both themes: 6.07:1 on a white surface and 5.61:1 on the light canvas, 6.63:1 on the dark surface.
- **Kit:** `ComplianceBand` (`components/kit/ComplianceBand.tsx`) is the icon and name of a band, under a framework's bar. `ComplianceBandLegend` lists the five bands with their icons and ranges, under a ranked chart. `HBarList` rows take an optional `status` (`{ label, icon }`): its icon follows the value, its name is the icon's tooltip and a Status column of the hidden data table. `HBarList` takes a `legend`, shown under the chart. The framework detail's Readiness tile carries the band as its delta (icon and name), and the bars' accessible names end with the band's name.
- Coverage (the share of requirements mapped), vendor scores and the Reports target (80%) are not compliance bands and keep their own colours.

## The sign-in page (2026-12-23)

The public sign-in, request-to-join, invitation and reset screens (`features/auth/AuthLayout.tsx`, `.auth-*` in `portal.css`; CONTROLS AUTH-31) are the one page without the app shell and without a card: the form sits on the canvas with a large heading (`headline-lg`), fields 44px high, and links left-aligned under it.

- **Beside the form.** Sign-in shows one of two layouts, picked at random for each visit and kept for the tab until sign-in completes (`pickLayout`): a product preview (two cards) or a product tour (a `Segmented` of four areas). An invitation or a request to join shows an illustration instead, and "What happens next" under the form. Below 640px everything is one column, the form first.
- **Content is static and public.** The figures are examples labelled "Illustrative data" and come from `authContent.ts`; nothing beside the form reads a company's data, since the reader is not signed in. A release note and footer links are shown only once set there. Capabilities named on this page are statements to everyone: change them with their owner.
- **Illustrations** (`AuthArt.tsx`) are inline SVG drawn from tokens (`--accent`, `--btn-primary`, `--brand-mark`, the surface and line tokens), so they follow the theme and the workspace colour. They are decorative and hidden from assistive technology.
- **Steps are words.** "Step 2 of 3: Password" stands above each sign-in step; there is no progress bar, so the step is never shown by colour alone.
- **Theme.** The sign-in pages (`/login`, `/sso/callback`) always follow the device's light or dark setting (`data-theme="auto"`), whatever theme was chosen in this browser before: nobody is signed in there (owner's decision 2026-12-24; `standaloneTheme` in `AppShell.tsx`). The vendor portal and the public Trust Center still follow the chosen theme, and the chosen theme returns with the workspace.
- **Background.** A faint dot grid (`--line-2`) fades out before it reaches the form; no gradient wash and no image.
