Approved (sole approver, exception EX-01) · SEL-TYP-001 · Version 2.3.0 · Internal

# Selvara typography standard

One type system for every Selvara surface: Geist for text and Geist Mono for data, on a named scale of 21 roles, self-hosted with the application and never loaded from a font CDN. It replaces the ad hoc font sizes that grew with the modules (about 25 distinct font-size values in the stylesheets and about 530 literal sizes in component code before this standard).

Reference model: the organisation's typography standard DS-TYP-001 (Material 3 scale in Roboto). Selvara follows its structure, controls and governance, keeps its own typefaces, and departs from its scale where Selvara's dense, number-led screens need it (Annex B).

## Approval status

The visual review (before and after prototypes of all 37 screens in light, dark, 200% text size and phone, with decision boards) was signed off by the **Design System Owner** on 20 December 2026: all 37 screens approved, no comments. Decisions taken in that review, now implemented:

| Decision | Outcome | Where |
|---|---|---|
| Default bold | `b`, `strong` and headings render at 600, not the browser's 700 | `portal.css`; checked by the conformance test |
| Italic | Bundle Geist's real variable italic (Geist 1.10.0), hash-recorded; no synthesized italic | `public/fonts/Geist-Italic-Variable.woff2`; section 4 |
| Legacy sizes | All 125 off-scale uses moved to roles in one release; weight 700 removed | Section 10; the one-time-code inputs keep 18 px as a recorded deviation |

After the sign-off, on 22 December 2026, the upright and mono files were aligned to Geist 1.10.0, the same release as the italic (open item 7, version 1.2.0 of this standard). The review covered the earlier upright files; the change was checked by automated before and after captures and layout measurement rather than a second visual review.

**Approval, 22 December 2026.** The CISO approved version 1.2.0 as the sole approver: the standard, the Geist 1.10.0 alignment (open item 7), the Information Security review of sections 8 and 9, and acceptance of the residual risks in section 11. There is no second approver, so the four-eyes requirement in section 10 is not met. This falls under exception **EX-01** (sole-maintainer review and approval, `docs/security/EXCEPTIONS.md`): the pull request is merged by the repository admin's ruleset bypass, with every required check passing, and the bypass is in the GitHub audit log.

**Version 1.2.1, 22 December 2026.** A patch requested by the CISO: no size, line height, weight, tracking or font file changed. The application now reads its sizes from the role tokens and the conformance test checks all four values of a role (section 10). The approval of 1.2.0 stands for every value in this document; the patch is approved by the merge of its pull request, under EX-01 as before.

**Version 2.0.0, approved 22 December 2026.** A major version requested by the CISO after the typography review of the same date. It changes values, so the earlier approvals did not cover it.

*Visual review.* Before and after captures of 47 screens (the 31 navigation pages of the workspace and Admin Console, 14 record and form pages, sign-in and the vendor portal) in light, dark, 200% text size and phone: 188 pairs. Median share of pixels changed: 0.6% (light), 0.7% (dark), 1.8% (200% text), 2.5% (phone); the most changed screen is the vendor portal on a phone (13.7%), from its page title. Automated checks on every pair found no screen that newly scrolls sideways and none with more clipped controls than before. The CISO signed off the visual review and approved version 2.0.0 on 22 December 2026 as the sole approver, under exception EX-01 as for 1.2.0: the pull request is merged by the repository admin's ruleset bypass with every required check passing.

*Limits of that evidence, accepted with the approval.* Each capture shows the first window of a page; dialogs, drawers, later steps of a flow, the one-time-code inputs and most field errors were reviewed as mock screens, not captures. The captures were taken in Chromium on Linux; macOS, Windows and iOS rendering was not checked, and the 16 px touch-input rule has not been tested on a device. The Design System Owner, engineering lead and Accessibility lead of section 10 are not yet named, so their review is part of the second approver's review below.

What changes:

| Change | From | To |
|---|---|---|
| Titles | 16, 15 and 14 px | Two steps, 16 and 14 px. The 15 px role is retired; section and form-section headings use `title-lg` |
| Panel statements (`headline-md`) | 22 px / 28 | 24 px / 32 |
| Emphasized caption | 12 px, 500 | Removed: identical to `label-sm` |
| New `code-entry` | 18 px one-time-code inputs as a recorded deviation; 20 px in the vendor portal | Geist Mono 18 px / 24, 500, +0.3em. The deviation is closed |
| New `input-touch` | Input text 14 px everywhere | 16 px on touch devices (`pointer: coarse`), so iOS does not zoom the page on focus |
| Field errors, table summaries | `caption`, 12 px | `body-sm`, 13 px (section 8: text needed to complete a task) |
| Line height, letter spacing, weight beside a size | 81, 23 and 17 recorded values | A role's, except 14 line heights and 4 letter spacings recorded with their reasons (section 10) |
| Vendor portal page titles | 22 px, 600 | `headline-lg`, as every other page title |
| Links in running text | Colour only | Underlined (WCAG 1.4.1) |
| Figures | Tabular everywhere | Proportional by default; tabular in tables, figures, counts and identifiers |
| `overline` | Uppercase | Uppercase with capital-height punctuation (`case`) |
| Long-form text | No rule | Headings, quotations and wrapping (section 6) |
| Board pack and e-mail | 12.5, 13.5, 17, 24, 27 px; weight 700 | The roles' px values; 600. Checked by the test |
| Dark theme `--faint` | #8a8a92 (4.40:1 on the raised surface) | #93939b (4.94:1) |

Not in this version: metric-matched fallback fonts and subsetting (review finding 11). Their values must be measured against Geist, and a subset changes the font files and hashes, so they wait for the next Geist release (section 9).

**Version 2.0.1, 22 December 2026.** A patch requested by the CISO after a review of the remaining 12 px text: no role value changed. Forty uses that held text needed to complete a task moved from a 12 px role to its 13 px counterpart, as section 8 requires: the consequences of saving and the acceptance rules in the risk module, the vendor portal's field labels and its instruction to attach evidence, the password requirements, the reason an option is unavailable, setting hints, the caution on AI answers, several error and warning lines, and the text inside four read-only inputs. The conformance test now refuses a 12 px role on error messages, field labels, field help and input text. The approval of 2.0.0 stands for every value in this document; the patch is approved by the merge of its pull request, under EX-01 as before.

**Version 2.1.0, 23 December 2026.** A minor version requested by the CISO: metric-matched fallback faces (section 4), with no change to any role or font file. Measured in Chromium on 35 lines of interface text against an Arial-compatible font: before, text shown in the fallback was 1.8% narrower than Geist at weight 400 and 4.1% narrower at 500; with the fallback faces it is 0.6% wider and 1.8% narrower, and within 0.1% at weights 300 and 600. The effect is on the first load only, between first paint and Geist arriving, and is small because Geist is preloaded. Not measured on macOS, Windows or a phone; Android has no Arial, so it shows the next font in the stack as before. Subsetting was measured and the CISO decided against it (open item 8, closed). The approval of 2.0.0 stands for every role value; this version is approved by the merge of its pull request, under EX-01 as before.

**Version 2.2.0, 23 December 2026.** A minor version requested by the CISO: the last line heights and letter spacings that were literal values now come from the token file. No role changed and no screen changed: each of the 18 uses resolves to the value it had before. The token file gains two blocks of named values that belong to no role, each for one stated purpose (section 10): five line heights (`--type-leading-<name>`) and three letter spacings for codes (`--type-tracking-<name>`). The avatar initials' `letter-spacing:0` became `normal`, which is the same value. The conformance test's lists of recorded values are now empty, so a new literal line height or letter spacing fails. Not done, because it would change screens and so needs a visual review: merging the near-equal values (1.12 with 1.15; the three code spacings).

**Version 2.3.0, 23 December 2026.** A minor version requested by the CISO: the near-equal named values of 2.2.0 are merged, eight to five. No role changed. Three of the five places change, each by a few pixels at most, shown before and after in the visual review for this version:

| Where | Before | After | Measured effect (Chromium) |
|---|---|---|---|
| KPI strip value | line height 1.12 | 1.15 | The value's line is 1.1 px taller at its largest size (36 px); the Overview strip of two rows is 2.2 px taller |
| Tab bar label, large-text mode | 1.15 | 1.15 | None |
| Authenticator set-up key | spacing 0.06em | 0.08em | 0.24 px more between characters at 12 px; a 32-character key in groups of four is 9 px wider |
| Vendor portal recovery code | 0.08em | 0.08em | None |
| Demonstration code banner | 0.12em | 0.08em | 0.65 px less between digits at 16.25 px; the six digits are 4.5 px narrower |

*Visual review.* Before and after captures of the five places (Chromium, light theme, one viewport each, from a local demonstration build with synthetic data) and the measurements above. The CISO signed off the visual review and approved version 2.3.0 on 23 December 2026 as the sole approver, under exception EX-01 as for 2.0.0. Limits of the evidence: dark theme, Safari and Firefox were not captured, and no second person reviewed the change.

When a second approver is appointed (EX-01 exit criteria):

1. Record the Design System Owner, the engineering lead and the Information Security reviewer by name (section 10).
2. Have the second approver review this version and record the sign-off here; reopen any point they do not accept.

## At a glance

| | |
|---|---|
| Typefaces | **Geist** (text) and **Geist Mono** (identifiers, hashes, timestamps, code), SIL OFL 1.1 |
| Roles | **21** in six groups: Figure, Headline, Title, Body, Label, Mono |
| Weights | **4**: 300, 400, 500, 600. No 700. |
| Smallest text | **12 px** (0.75rem). Nothing smaller. |
| Units | **rem** for every size and line height, so text follows the browser's text-size setting |
| Runtime requests to font CDNs | **0** |

Contents: [1–3 Purpose and scope](#1-3-purpose-scope-and-references) · [4 Typefaces](#4-typefaces) · [5 Type scale](#5-type-scale) · [6 Usage rules](#6-usage-rules) · [7 Implementation](#7-implementation) · [8 Accessibility](#8-accessibility-wcag-22-aa) · [9 Security and privacy](#9-security-privacy-and-third-parties) · [10 Governance](#10-governance) · [11 Risks](#11-risk-summary) · [12 Open items](#12-open-items) · [Annex A](#annex-a-supporting-control-references) · [Annex B](#annex-b-differences-from-ds-typ-001)

---

## 1–3 Purpose, scope and references

The standard exists so that every Selvara screen reads the same; designers and engineers use the same named roles; text meets WCAG 2.2 AA by default; and fonts are licensed, sourced and delivered without sending user data to third parties. For a GRC product the last two points are also evidence: customers and auditors assess Selvara against the same controls it helps them manage.

### In scope

The Selvara web application (`front-end/`): the company workspace, Admin Console, vendor portal, Trust Center pages, hosted pages, sign-in and the Help centre, in light, dark and auto themes.

### Out of scope for version 1.0

- E-mail templates (`src/server/mail.ts`) and the printed board pack (`src/features/overview/lib/boardPack.ts`). They keep px sizes because rem is unreliable in e-mail clients and the board pack is laid out for A4. They should use the same roles' pixel values (section 7).
- Arabic, Urdu and other non-Latin scripts. Geist does not cover them; Arabic falls back to the system Arabic face (open item 1).
- Marketing sites, slide decks and print collateral.

### Normative references

| Reference | Used for |
|---|---|
| `front-end/src/styles/typography.tokens.json` | The single source of the roles, weights, font files and their hashes |
| `docs/architecture/DESIGN_SYSTEM.md` | Colour, spacing, components and the rules this standard sits beside |
| WCAG 2.2, Level AA | Accessibility requirements (section 8) |
| SIL Open Font License 1.1 (`front-end/public/fonts/OFL-Geist.txt`) | Licence terms for Geist and Geist Mono (section 9) |
| DS-TYP-001 Typography standard 1.0.0 | Structure, controls and governance model (Annex B) |

**Must** is mandatory; **should** is expected unless there is a recorded reason; **may** is optional.

---

## 4 Typefaces

| Item | Requirement |
|---|---|
| Text typeface | **Geist**, variable, served from `/fonts/Geist-Variable.woff2` (Geist 1.10.0) |
| Data typeface | **Geist Mono**, variable, served from `/fonts/GeistMono-Variable.woff2` (Geist 1.10.0), for identifiers, hashes, keys, endpoints, timestamps in audit entries and code |
| Weights | 300 Light, 400 Regular, 500 Medium, 600 Semibold only. Other weights must not be used. |
| Fallback stack (text) | `"Geist", "Geist Fallback", ui-sans-serif, system-ui, -apple-system, "Segoe UI", "Noto Sans Arabic", Roboto, Arial, sans-serif` |
| Fallback faces | `Geist Fallback`: four `@font-face` rules that name a font already on the device (`local("Arial")` and its metric-compatible equivalents, never a download) and scale it to Geist with `size-adjust`, `ascent-override` and `descent-override`, so text moves as little as possible when Geist arrives. One face each for light (to 350), regular (351 to 550), bold (551 and above, the device's real bold) and italic. Values and how they were measured are in `typography.tokens.json` (`fallbacks`); the test checks the stylesheet against them. |
| Fallback stack (data) | `"Geist Mono", ui-monospace, SFMono-Regular, Menlo, Consolas, monospace` |
| Italic | **Geist Italic**, variable, served from `/fonts/Geist-Italic-Variable.woff2` (Geist 1.10.0). For field placeholders, the "untitled" state of a record, titles of works and terms being defined. Not for whole paragraphs or controls, and never the only carrier of meaning. Geist Mono has no italic: do not italicize identifiers or code. |
| Second typeface | Not permitted without an approved deviation. Hierarchy comes from size and weight within Geist. |
| Delivery | Self-hosted with the application (section 9). Never rely on a font installed on the device. |

The stacks are defined once, as `--font` and `--font-mono` in `front-end/src/styles/portal.css`; the test checks they match the token file.

---

## 5 Type scale

Twenty-one roles in six groups. Sizes are rem; the px column is the size at the browser's default text size (1rem = 16 px). The single source is `typography.tokens.json`; `scripts/generate-typography.mjs` writes the tokens and classes to `src/styles/typography.css`, and a test fails the build if the two drift.

| Role | Size | px | Line height | Weight | Tracking | Use for |
|---|---|---|---|---|---|---|
| **Figure** (tabular figures, light) | | | | | | |
| `figure-xl` | 2.25rem | 36 | 2.5rem | 300 | −0.01em | KPI tile value |
| `figure-lg` | 1.875rem | 30 | 2.125rem | 300 | −0.01em | KPI strip value (fluid 24–36 px within the strip) |
| `figure-md` | 1.625rem | 26 | 1.75rem | 300 | −0.02em | Donut centre, card metric, framework figures |
| `figure-sm` | 1.25rem | 20 | 1.5rem | 300 | −0.01em | Inline figures in focus, agent and AI panels |
| **Headline** | | | | | | |
| `headline-lg` | 1.75–2.375rem fluid | 28–38 | 1.15 | 300 | −0.02em | Page title (`.page-head h1`), one per page |
| `headline-md` | 1.5rem | 24 | 2rem | 400 | −0.01em | Focus and AI panel statements, hero headings in empty workspaces |
| `headline-sm` | 1.25rem | 20 | 1.625rem | 400 | −0.01em | Briefing headings, first heading of a full-page form |
| **Title** | | | | | | |
| `title-lg` | 1rem | 16 | 1.5rem | 600 | −0.01em | Modal, drawer and sign-in titles; calendar month; section heading (`.sec-h`), form section, empty-state title, record header groups |
| `title-sm` | 0.875rem | 14 | 1.25rem | 600 | −0.01em | Card title (`.c-head h2/h3`), settings menu heading |
| **Body** | | | | | | |
| `body-lg` | 0.9375rem | 15 | 1.5rem | 400 | 0 | Long-form reading: Help articles, policy text, AI answers |
| `body-md` | 0.875rem | 14 | 1.25rem | 400 | 0 | Default text, form input text, list options |
| `body-sm` | 0.8125rem | 13 | 1.25rem | 400 | 0 | Table cells and summaries, secondary text, page subtitle, field help (`--fs-help`), error messages under fields |
| `caption` | 0.75rem | 12 | 1rem | 400 | 0 | Metadata, KPI supporting text |
| `input-touch` | 1rem | 16 | 1.5rem | 400 | 0 | Text typed into inputs and selects on touch devices |
| **Label** | | | | | | |
| `label-lg` | 0.875rem | 14 | 1.25rem | 500 | −0.005em | Buttons |
| `label-md` | 0.8125rem | 13 | 1rem | 500 | −0.005em | Tabs, segmented controls, small buttons, menu and navigation items, field labels, KPI labels |
| `label-sm` | 0.75rem | 12 | 1rem | 500 | 0 | Chips, badges, tags, table column headers, counts, eyebrows |
| `overline` | 0.75rem | 12 | 1rem | 500 | +0.05em, uppercase, `case` | KPI label above a figure. The only uppercase tier. |
| **Mono** (Geist Mono, tabular) | | | | | | |
| `code-entry` | 1.125rem | 18 | 1.5rem | 500 | +0.3em | One-time and recovery code inputs (`.t-code-entry`) |
| `mono-md` | 0.8125rem | 13 | 1.25rem | 400 | 0 | Identifiers, keys and endpoints in body text and tables |
| `mono-sm` | 0.75rem | 12 | 1rem | 400 | 0 | Hashes, audit-log timestamps, request ids |

Inline `code`, `kbd` and `samp` stay at 0.92em of the surrounding text, in Geist Mono.

**Emphasized variants.** `body-lg`, `body-md`, `body-sm` and the Label roles have an emphasized variant one weight step heavier (`.t-body-md-em`: 400 to 500; `.t-label-md-em`: 500 to 600). Use it for state and key data: the active navigation item, a selected tab, a total, an unread count. Figure, Headline, Title and Mono roles, `caption` and `input-touch` have none: emphasized 12 px text is `label-sm`.

### What each group is for

| Group | Use for | Do not use for |
|---|---|---|
| Figure | Numbers that lead a tile, card or panel | Headings, or numbers inside sentences and tables |
| Headline | The page title and the few statements that open a panel | Card or dialog titles |
| Title | Modals, drawers, sections, cards | Paragraphs |
| Body | Paragraphs, descriptions, table cells, input text, help and metadata | Buttons and short control labels |
| Label | Buttons, tabs, navigation, field labels, chips, badges, column headers | Anything read at length |
| Mono | Values a person compares or copies character by character | Prose, names, headings |

---

## 6 Usage rules

### Hierarchy

1. Each page has exactly one page title: `headline-lg` in `.page-head h1`.
2. Step down the scale in order. Between a heading and the text it introduces, skip at most one group.
3. No more than four roles in one component, and normally no more than six on one screen.
4. Show importance with the role first, then the emphasized variant. Colour may support hierarchy; it is never the only signal (DESIGN_SYSTEM.md: status carries an icon and a label).
5. Numbers lead: a KPI is an `overline` label above a `figure-*` value, in tabular figures, on one line with its unit.

### HTML headings

Choose the level from the document outline, then apply the role. The level and the look are independent.

| Element | Role |
|---|---|
| `h1` (page title) | `headline-lg` |
| `h2` section, card or form-section heading | `title-lg` (section), `title-sm` (card) |
| `h2`, `h3` inside long-form text (Help, policy) | `headline-sm`, `title-lg` |
| `h2`/`h3` modal or drawer title | `title-lg` |
| `h3`/`h4` heading inside a card | `title-sm` |
| `p` | `body-md`; `body-lg` for long-form reading; `body-sm` in dense tables and side panels |

### Default role for common elements

| Element | Role | Current value | Status |
|---|---|---|---|
| Page title | `headline-lg` | fluid 28–38 px, 300 | Conforms (now in rem) |
| Page subtitle | `body-sm` | 13 px | Conforms (was 13.5 px) |
| Breadcrumbs | `caption` (current page: `label-sm`) | 12 px | Conforms |
| Section heading `.sec-h` | `title-lg` | 16 px, 600 | Conforms (was 15 px) |
| Card title | `title-sm` | 14 px, 600 | Conforms |
| Modal title | `title-lg` | 16 px, 600 | Conforms (was 17 px) |
| Drawer title | `title-lg` | 16 px, 600 | Conforms |
| Sign-in heading | `title-lg` | 16 px | Conforms (was 16.5 px) |
| Paragraph, default | `body-md` | 14 px / 1.45 | Size conforms; the body's unitless 1.45 is recorded: elements that set only a size inherit a ratio, not a fixed height |
| Help article | `body-lg`, max 72ch | 15 px / 24 px | Conforms (was 1.65) |
| Form input text | `body-md` | 14 px | Conforms |
| Field label | `label-md` | 13 px | Conforms (was 12.5 px) |
| Field help | `body-sm` (`--fs-help`) | 13 px | Conforms |
| Field error | `body-sm` with icon | 13 px | Conforms (was 12 px) |
| Button | `label-lg`; small button `label-md` | 14 / 13 px, 500 | Conforms |
| Tab, segmented control | `label-md` | 13 px, 500 | Conforms |
| Sidebar navigation item | `label-md` (active: `label-md-em`) | 13 px | Conforms (was 13.5 px) |
| Menu and command palette item | `label-md` | 13 px | Conforms (was 13.5 px) |
| Table cell | `body-sm`, tabular figures for numbers | 13 px | Conforms |
| Table column header | `label-sm-em` | 12 px, 600 | Conforms |
| Chip, badge, tag, count | `label-sm` | 12 px | Conforms |
| KPI label | `overline` (tile) or `label-md` (strip) | 12 / 13 px | Conforms (was 12.5 px) |
| KPI value | `figure-xl` / `figure-lg` | 36 / 30 px, 300 | Conforms |
| KPI supporting text | `caption` | 12 px | Conforms |
| Audit-log timestamp, hash, id | `mono-sm` | `.mono` | Conforms |
| One-time code input | `code-entry` | 18 px Geist Mono, 500 | Conforms (was a recorded deviation) |
| Input text on a touch device | `input-touch` | 16 px | Conforms (was 14 px) |
| Link in running text | the surrounding role, underlined | | Conforms (was colour only) |

The values marked "was" moved to their role after the visual review of 20 December 2026.

### Readability

| Rule | Requirement |
|---|---|
| Line length | Body text should run 45 to 75 characters per line. Use `--text-max`; long-form text at most 72ch. |
| Line height | Use the role's line height; do not tighten it. |
| Alignment | Start-aligned (`text-align: start`). Centre only short empty states. Never justify. |
| Hyphenation | Off (`hyphens: manual`), as today. |
| Case | Sentence case for titles, headings, buttons, tabs and labels. Uppercase only in `overline`, and in abbreviations. Never in body text or the AI assistant's answers. |
| Numbers | Proportional figures in running text. Tabular figures in tables, KPIs, amounts, scores, counts and timers (`.tabular`, `.num`); `figure-*` and `mono-*` roles include them. |
| Links | A link inside running text is underlined; colour alone never marks a link (WCAG 1.4.1). Navigation, buttons and links that are controls are not underlined. |
| Headings | Headings wrap balanced (`text-wrap: balance`). |
| Quotations | A quotation in long-form text has a 2 px accent rule at its start and secondary colour. |
| Truncation | One-line labels and table cells end in an ellipsis with the full text on hover and available to screen readers. At 200% text size labels wrap instead (DESIGN_SYSTEM.md, EDGE-13). Never truncate a figure. |
| Colour | Section 8. Do not lighten secondary text with opacity. |

### Not permitted

- A font size, line height or weight that is not a role in this standard. Use a `.t-<role>` class or `var(--type-<role>-size)`.
- Sizes or line heights in px in stylesheets and React style objects, including px end points inside `clamp()`.
- Text smaller than 12 px.
- Weight 700, `bold` or `bolder`, and synthesized (faux) bold or italic.
- Letter-spacing changes on body text.
- Fixed-height text containers that clip text when it is enlarged.
- Text inside images, except logos.
- Disabling zoom (`maximum-scale=1`, `user-scalable=no`).

---

## 7 Implementation

Teams use generated tokens; nobody types a font size by hand.

| Item | Location |
|---|---|
| Token source | `front-end/src/styles/typography.tokens.json` (edit this) |
| Generator | `front-end/scripts/generate-typography.mjs` (`--check` verifies) |
| Generated CSS | `front-end/src/styles/typography.css`, imported by `globals.css` after `portal.css`, in the `components` layer |
| Font files and licence | `front-end/public/fonts/` |
| Font stacks and `@font-face` | top of `front-end/src/styles/portal.css` |
| Conformance test | `front-end/tests/unit/typography.test.ts` (with `typeScale.test.ts` for rem units): sizes are role tokens; line height, letter spacing and the weight beside a size are checked against the role |

For each role the generated CSS provides four custom properties and a class:

```css
--type-body-md-size; --type-body-md-lh; --type-body-md-weight; --type-body-md-track;
.t-body-md        /* family, size, line height, weight, tracking */
.t-body-md-em     /* the emphasized variant, where the role has one */
```

### In components

```tsx
<h2 className="t-title-lg">Open findings</h2>
<p className="t-body-sm">Updated hourly from the connected sources.</p>
<span className="t-mono-sm">{entry.hash}</span>
```

In a stylesheet, reference the tokens: `font-size: var(--type-caption-size); line-height: var(--type-caption-lh);`. In a React style object, use the token as a string: `fontSize: "var(--type-caption-size)"`, never a number (React adds px).

### Changing the scale

1. Edit `typography.tokens.json` and raise its `version`.
2. Run `node scripts/generate-typography.mjs` from `front-end/`.
3. Run `npm test`. Commit the token file, the generated CSS and this document together.

### E-mail and print

E-mail templates and the board pack keep px. They should use the px values of the roles in section 5 (for example 14 px `body-md`, 12 px `caption`), with a fallback stack that does not depend on Geist, because e-mail clients block web fonts.

---

## 8 Accessibility (WCAG 2.2 AA)

Text must survive 200% enlargement and user spacing overrides.

| WCAG criterion | Requirement |
|---|---|
| 1.4.3 Contrast (Minimum) | Normal text at least 4.5:1; large text at least 3:1. Only `figure-xl`, `figure-lg`, `figure-md` and `headline-lg` count as large (24 px and above at weight 300 to 400). Everything else is normal text. The colour tokens already meet this in both themes (DESIGN_SYSTEM.md). |
| 1.4.4 Resize Text | All sizes in rem; `e2e/edge-layout.spec.ts` runs at 200% browser text size. |
| 1.4.10 Reflow | Works at 320 CSS px without horizontal scrolling, except data tables, which scroll inside their own container. |
| 1.4.12 Text Spacing | No clipping or overlap at line height 1.5×, paragraph spacing 2×, letter spacing 0.12× and word spacing 0.16×. Controls that hold text use rem heights. |
| 1.4.5 Images of Text | No text in images except logos. |
| 1.3.1 Info and Relationships | Headings are real `h1`–`h4` elements; a role class never stands in for a heading element. |

### Internal rules

- `caption`, `label-sm`, `overline` and `mono-sm` (12 px) are for short supplementary text. Text a person must read to complete a task is 13 px (`body-sm`) or larger: error messages, field labels, help under a field, text inside inputs, instructions, and what an action will change or undo. The test enforces the first four; the others are checked in review.
- Light weight (300) is for `figure-*` and `headline-lg` only, at 20 px or larger.
- Test each new screen at 200% browser text size, in light and dark themes, and with real content (long names, long control titles), not only the demonstration data.

---

## 9 Security, privacy and third parties

Fonts never load from a third party, so no user IP address, referrer or page address leaves for a font host.

| Requirement | Rationale |
|---|---|
| **Must:** self-host fonts from `/fonts/`. Loading fonts at runtime from `fonts.googleapis.com`, `fonts.gstatic.com`, Adobe Fonts, Bunny Fonts or any other third-party host is prohibited. Do not use `next/font/google`. | A runtime font request sends the user's IP address and referrer to the font host. In January 2022 the Munich Regional Court (case 3 O 17493/20) found that embedding Google Fonts this way breached the GDPR. Self-hosting removes the transfer and a third-party dependency. The test blocks known font hosts and any `@font-face` that does not point at `/fonts/`. |
| **Must:** keep `font-src 'self'` in the Content Security Policy (`front-end/next.config.js`, protected file). | Stops a page loading fonts from anywhere else, including through injected CSS. `data:` was removed on 2026-12-21 (open item 5); the unit test and `e2e/headers.spec.ts` keep it out. |
| **Must:** take font files from the official Geist release (github.com/vercel/geist-font, or the `geist` npm package Vercel publishes from it), record their SHA-256 in `typography.tokens.json`, and change them only through change control. | Supply-chain integrity and an audit trail. Font files are parsed by the browser's and operating system's font engines, which have had exploitable bugs. The test fails if a file's hash changes. |
| **Must:** ship the SIL OFL 1.1 text with the font files and list Geist and Geist Mono in the product's open-source notices. | Licence condition. The Geist licence text declares no Reserved Font Name, so subset files may keep the name. The fonts may not be sold on their own. `THIRD_PARTY_NOTICES.md` lists each font file, its release and SHA-256, generated from `typography.tokens.json` by `.github/scripts/generate-notices.mjs` and checked in CI (open item 4, closed). |
| **Should:** subset to the scripts Selvara supports when a new release of the fonts is adopted. | Smaller downloads; less font-parser surface. Considered for Geist 1.10.0 and not done (open item 8): the saving was 17 KB on first load, against shipping files that are no longer the publisher's verified bytes. |

---

## 10 Governance

Every change goes through a tested, approved pull request.

### Roles

| Activity | Design System Owner | Product design | Engineering lead | Information Security | Accessibility lead |
|---|---|---|---|---|---|
| Maintain tokens, generator and test | Responsible, Accountable | Consulted | Consulted | | |
| Approve changes to the scale | Accountable | Responsible | Responsible | | Consulted |
| Approve font source, version or licence changes | Accountable | | Consulted | Responsible (review) | |
| Approve deviations | Accountable | Responsible | Responsible | Consulted (section 9) | Consulted (section 8) |
| Conformance in modules | Informed | Responsible | Responsible | | Consulted |

### Versioning

- **Major:** a role removed or renamed; a size, line height or weight changed; a typeface changed.
- **Minor:** a role or token added without changing existing values.
- **Patch:** fixes to the generator or this document that change no values.

### Deviations

A module that cannot meet a requirement records a deviation in `DESIGN_SYSTEM.md` ("Deviations from the blueprint") with the reason, scope, compensating measure, approver and expiry (12 months at most). Expired deviations are renewed or closed.

### Change control

1. Every change is a pull request against the default branch; direct pushes are blocked by the repository ruleset.
2. A change to the scale edits `typography.tokens.json`, includes the regenerated `typography.css`, updates this document and adds a `CHANGELOG.md` entry.
3. CI passes: `typography.css` matches the tokens; no third-party font host; every `@font-face` is self-hosted; font files match their recorded hashes; every font size is a role token; weights come from the scale; line height, letter spacing and size-with-weight pairings are a role's, a named value from the token file, or a recorded legacy value; no px type.
4. A code owner approves before merge (`.github/CODEOWNERS`).

### Conformance and migration

New and changed UI uses roles only. A new off-scale size or weight fails the build. Design and code reviews check that only roles are used.

**Version 2.0.0.** The recorded values were moved to their roles. What the test still records, each for a reason: 14 line heights (six single-line controls at 1, the body's 1.45, the fluid KPI strip value, the tab bar label in large-text mode, and five lines that hold chips) and 4 letter spacings (the avatar initials, the demonstration code banner, the authenticator setup key and the 12-character recovery code). No pairing and no px letter spacing is left. The board pack and the e-mail templates are checked against the roles' px values and the four weights.

At adoption (20 December 2026) Selvara had 125 font-size uses outside the scale (84 at 12.5 px, 21 at 13.5 px, 10 at 18 px, 5 at 17 px, 2 at 24 px, and one each at 14.5, 16.5 and 21 px) and 3 uses of weight 700. After the visual review all were moved to roles in one release: 12.5 and 13.5 px to 13 px, 14.5 px to 15 px, 16.5, 17 and 18 px to 16 px, 21 px to 20 px, 24 px to 26 px, 700 to 600. The one-time-code inputs (three uses of 18 px) stayed as a recorded deviation until version 2.0.0 gave them the `code-entry` role; `LEGACY_SIZES` in `tests/unit/typography.test.ts` is now empty.

**Tokens as the source (22 December 2026).** Until this date the application met the scale with literal values that equalled it (739 font sizes: 204 in stylesheets, 535 in React style objects), so a change to `typography.tokens.json` would not have reached the screens. All 725 literal sizes now reference their role's token (`var(--type-<role>-size)`), `--fs-help` is an alias of `body-sm`, and the test refuses a literal size even when it equals a scale value. Each changed line resolves to the value it had before, so no screen changed. The role for each size was inferred from the weight and font family set beside it; where a later change makes two roles of the same size differ, check the assignment in that visual review.

A role is four values, and the test now checks the other three as well. What predates the check is recorded in `tests/unit/typography.test.ts` as ratchets that may fall, never rise:

| Check | Rule | Recorded on 22 December 2026 |
|---|---|---|
| Line height | A role's `--type-<role>-lh` | 81 uses of 17 other values (`LEGACY_LINE_HEIGHTS`); most are 1.5 and 1.55 in panels and help text, and 1 in single-line controls |
| Letter spacing | A role's `--type-<role>-track` | 23 uses of 14 other values (`LEGACY_TRACKING`), 8 of them in px, which do not follow the text size |
| Size with weight | The role's weight or its emphasized weight | 17 pairings in 5 combinations that are no role (`LEGACY_PAIRINGS`): 20 and 22 px at 600, 22 px at 300, 26 px at 600, 16 px at 500 |

Moving a recorded value to its role changes how a screen looks, so each is closed through a visual review, not mechanically.

**All three lists are empty since version 2.2.0 (23 December 2026).** Version 2.0.0 moved most values to their roles. The 18 that fit no role are named in the token file (eight names in 2.2.0, merged to five in 2.3.0) and generated with the roles, so the test refuses any literal line height or letter spacing:

| Token | Value | Purpose | Uses |
|---|---|---|---|
| `--type-leading-control` | 1 | Single-line controls, chips and badges, centred by their own height | 6 |
| `--type-leading-body` | 1.45 | The `body` element: an element that sets only a size must inherit a ratio, not a fixed height | 1 |
| `--type-leading-list` | 1.7 | Bulleted lists in panels, whose lines hold chips taller than the text | 5 |
| `--type-leading-tight` | 1.15 | One line of text whose size is fluid or enlarged: the KPI strip value and the tab bar label in large-text mode | 2 |
| `--type-tracking-code` | 0.08em | A code shown or typed outside a 6-digit entry field: the authenticator set-up key, the vendor portal's 12-character recovery code and the demonstration code banner (with its leading padding) | 3 |

These are not roles and not a general-purpose scale: use a role wherever one fits. The test checks that each is a ratio or an em value and is in use; adding one is a change to this standard (minor version).

---

## 11 Risk summary

Residual risk is low except for accessibility, which each module must still prove.

| Risk | Treatment | Residual risk |
|---|---|---|
| User IP addresses sent to a font CDN (privacy, GDPR) | Self-hosting mandated; test blocks third-party font hosts and non-local `@font-face`; CSP `font-src 'self'` | **Low.** The host list in the test is finite; the CSP is the backstop. |
| Tampered or substituted font files (supply chain) | Official source; SHA-256 recorded and checked by the test; code-owner review | **Low** |
| Licence non-compliance (legal) | OFL text shipped beside the files; licence hash checked | **Low**: Geist, Geist Italic and Geist Mono listed in the third-party notices, generated from the tokens and checked in CI |
| Inaccessible text (legal, reputational; customers' procurement and accessibility reviews) | rem units, 200% test, 12 px floor, contrast tokens, light weight limited to large sizes | **Medium** until each module is tested at 200% with real content. The standard enables conformance; it does not prove it. |
| Inconsistent type across modules (operational, brand) | Single token source, generated classes; all legacy sizes migrated; conformance test blocks new ones | **Low** |
| Font supply chain (security) | All three files from Geist 1.10.0 (npm package `geist`, published by Vercel's release account from github.com/vercel/geist-font); package integrity checked against the registry; SHA-256 of each file pinned and tested | **Low.** SLSA provenance and npm signatures verified (open item 7): the fonts were built from github.com/vercel/geist-font by its own CI |
| Arabic and Urdu users get a system fallback face (operational, market) | Out of scope for 1.0 (open item 1) | **Accepted** until a customer or market needs it |

Management risk acceptance is needed for the medium item, with an owner and a target date for 200% testing of each module.

---

## 12 Open items

Five items remain open; items 2 and 3 were closed by the visual review of 20 December 2026.

1. **Arabic and Urdu.** Needed before Selvara serves GCC or Pakistan users in their own language. Expected approach: bundle Noto Sans Arabic and Noto Nastaliq Urdu (both OFL), right-to-left layout rules, and taller line heights for Nastaliq.
2. ~~**Default bold.**~~ Closed: `b`, `strong` and headings render at 600 (Design System Owner decision, 20 December 2026).
3. ~~**Italic.**~~ Closed: Geist 1.10.0 variable italic bundled as `Geist-Italic-Variable.woff2`, SHA-256 `8f9705d0a8cec531072ca8e62fe5409f1ed8142ab7427f312b47035acf0a9e68`, from the official `geist` npm package; its licence text is identical to `OFL-Geist.txt` (Design System Owner decision, 20 December 2026).
4. **Third-party notices.** Closed 2026-12-20. `.github/scripts/generate-notices.mjs` now reads the font files from `typography.tokens.json` and lists Geist, Geist Italic and Geist Mono (OFL 1.1, © 2023 Vercel, in collaboration with basement.studio) with file, release and SHA-256 in `THIRD_PARTY_NOTICES.md`. Its `--check` in CI fails if a font is added or replaced without regenerating the notices.
5. **`data:` in `font-src`.** Closed 2026-12-21. `data:` was removed from `font-src` in `front-end/next.config.js` with the CISO's explicit approval, after testing on 2026-12-20 showed it was not needed:
   - with `font-src 'self'`, the production build succeeded and the full Playwright browser suite passed (474 of 474), including the header and CSP-violation checks in `e2e/headers.spec.ts` and the PDF viewer checks in `e2e/attachments.spec.ts`;
   - a synthetic PDF with an embedded TrueType font and a standard (non-embedded) font, opened in the attachment viewer, gave the same result with and without `data:`: the embedded font loaded, no CSP violation, and the drawn page was byte-identical;
   - PDF.js 6.5 loads embedded fonts through the browser's FontFace API from bytes in memory, which `font-src` does not govern. It builds a `data:` font URL only as a fallback for browsers without `document.fonts`, which every browser Selvara supports has.

   `tests/unit/typography.test.ts` and `e2e/headers.spec.ts` now fail if `data:` comes back. `img-src 'self' data: blob:` is a separate question and was not changed.
6. **Owner and approvers.** The Design System Owner has signed off the visual review; names of all three, and the second approver's sign-off, to be recorded before approval.
7. **Geist release.** Closed 2026-12-22. `Geist-Variable.woff2` and `GeistMono-Variable.woff2` were font version 1.200 from an unrecorded release, while the italic was 1.900 (Geist 1.10.0), so upright and italic text had different vertical metrics. All three are now Geist 1.10.0 (font version 1.900), taken from the `geist` npm package (tarball SHA-512 matches the registry's published integrity value; licence text identical to `OFL-Geist.txt`) and pinned by SHA-256 in `typography.tokens.json`.
   - **What changes in the fonts.** Vertical metrics are now the same as the italic (ascender 1005, descender 295, line gap 0, was 920, 220 and 100). Several Geist letters and digits are slightly narrower (for example `a` 570 to 551, `7` 584 to 524 units); tabular figures stay 600 units wide, and Geist Mono widths are unchanged. Coverage grows from 645 to 728 characters (Geist) and 648 to 889 (Geist Mono); 18 rarely used symbols and CJK brackets are no longer in the files and fall back to system fonts (no Selvara source uses them). Geist Mono no longer has standard ligatures. The two files are 26 KB larger in total.
   - **Visual check.** 37 screens in light desktop, 200% text size and phone, before and after: 111 of 111 captured; median pixel change 2.3% (desktop), 3.8% (200% text), 3.0% (phone), from letter shapes and rewrapped lines. A layout scan of 8,938 controls, headings, table cells and labels on all screens at 1440 and 390 px found none taller, none newly cut off and 18 shorter (a line fewer). On the Application Security page an empty actions slot no longer wraps under the page title, removing a 10 px gap.
   - **Provenance, verified 2026-12-22.** Both attestations the npm registry holds for `geist@1.10.0` verify, and each names the exact tarball (SHA-512) the fonts were taken from:
     - SLSA build provenance v1: signed through Sigstore (Fulcio certificate, Rekor transparency log) by the GitHub Actions workflow `vercel/geist-font/.github/workflows/ci.yaml` on `refs/heads/main`, source commit `19e90e6e903e70e266ea6ad7f545115bf65ee293`, GitHub-hosted runner, run 48564126459;
     - npm publish attestation and the registry's own signature over the package integrity, signed with npm's key `SHA256:DhQ8wR5APBvFHLF/+Tc+AYvPOdTpcIDqOhxsBHRwC7U` (the registry's copy of the key matches the one Sigstore distributes).

     Method: the build environment cannot reach Sigstore's update service, so the check ran offline with `@sigstore/verify` against the trust root embedded in `@sigstore/tuf` 5.0.2 (Sigstore root version 16, valid to 2027-04-22). A tarball changed by one byte and a forged provenance statement were both rejected. Limit: an offline trust root would not show a Sigstore key revoked after that package was published; `npm audit signatures` on a machine with normal network access closes that gap.

8. **Subsetting.** Closed 2026-12-23: the CISO decided not to subset. Section 9 says the files should be subset to the scripts Selvara supports when a new font release is adopted. Measured on 23 December 2026 with fontTools 4.69.1: keeping Latin, Latin Extended, punctuation, currency, arrows and mathematical symbols and dropping Cyrillic (133 characters) and Greek takes the three files from 214 KB to 159 KB in total, a saving of 55 KB, of which 17 KB is on the first load (the upright text face; the italic and Geist Mono load only when used). Against that:
   - the files would no longer be the bytes Vercel published, so the SLSA provenance and npm signature verified for Geist 1.10.0 (open item 7) would cover the source of the subset, not the shipped files; the evidence would become a recorded recipe and the hash of its output;
   - names and text a person types in Cyrillic or Greek would switch to the device's font.

   Decision (CISO, 23 December 2026): do not subset at this size of saving; the shipped files stay the bytes Vercel published. Revisit if a non-Latin script is bundled (open item 1), when subsetting by script becomes necessary anyway.

---

## Annex A · Supporting control references

The standard supplies evidence for these controls; it does not prove compliance on its own.

| Framework | Reference | How the standard supports it |
|---|---|---|
| ISO/IEC 27001:2022 | A.5.21 Managing information security in the ICT supply chain | Official font source; SHA-256 register checked in CI |
| ISO/IEC 27001:2022 | A.5.32 Intellectual property rights | OFL text shipped; fonts listed in `THIRD_PARTY_NOTICES.md` |
| ISO/IEC 27001:2022 | A.5.34 Privacy and protection of PII | No runtime font requests to third parties |
| ISO/IEC 27001:2022 | A.8.32 Change management | Pull request, generated output, conformance test, code-owner approval |
| ISO/IEC 27001:2022 | A.8.28 Secure coding | CSP `font-src 'self'`; no third-party font code |
| GDPR | Art. 5(1)(c) data minimisation; Art. 25 data protection by design; Art. 44 transfers | No IP addresses sent to font hosts |
| SOC 2 (2017 TSC) | CC8.1 Change management; CC9.2 Vendor and business partner risk | Controlled, tested changes; no font vendor at runtime |
| NIST CSF 2.0 | GV.SC (supply chain), PR.PS-01 (configuration management) | Hash register; generated, version-controlled tokens |
| WCAG 2.2 | AA criteria in section 8 | Accessibility baseline for text |

---

## Annex B · Differences from DS-TYP-001

DS-TYP-001 adopts the Material 3 scale in Roboto for web and mobile products. Selvara keeps its controls and governance and differs where its product needs it.

| Topic | DS-TYP-001 | This standard | Reason |
|---|---|---|---|
| Typeface | Roboto 3.015 | Geist and Geist Mono | Selvara's existing faces, already self-hosted and under the same licence (OFL 1.1); changing would restyle every screen for no control benefit |
| Scale | M3, 15 roles, unchanged | 21 Selvara roles | Selvara is number-led (four Figure roles) and shows identifiers and hashes (two Mono roles); M3 has neither |
| Default body size | 14 px (dense) / 16 px (reading) | 14 px default, 15 px for long-form reading | Geist's larger x-height reads like Roboto one size up; 15 px fits more of a control's text in a card |
| Smallest size | 11 px (Label Small) | 12 px | Existing Selvara rule: no text below 12 px |
| Weights | 400, 500, 700 | 300, 400, 500, 600 | Light figures and headline are part of the Selvara look; 600 replaces 700 for titles |
| Page title | Headline Large 32 px | Fluid 28–38 px, light | Selvara page heads already use it; now in rem so it scales with text size |
| All caps | Short labels only | `overline` only (KPI labels) | Stricter; sentence case elsewhere |
| Platforms | Web, Android, iOS | Web only | Selvara has no native apps |
| Conformance test | Tokens match M3; dist matches tokens | Tokens generate CSS; sizes and weights on the scale with a ratchet for legacy values; font hashes; self-hosting | Selvara already has 530 literal sizes in code; a ratchet lets it migrate without a big-bang release |
| Controls (self-hosting, CSP, hashes, OFL, change control, deviations) | As written | Adopted unchanged | Same risks apply |

---

SEL-TYP-001 Selvara typography standard · Version 2.3.0 · Approved (sole approver, exception EX-01) · Internal. Source of truth: `front-end/src/styles/typography.tokens.json` and this document.
