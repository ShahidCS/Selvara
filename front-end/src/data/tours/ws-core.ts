import type { Tours } from "./types";

/* Guided tours for the core workspace modules: Overview, My Work, Reports, Frameworks, Controls & Tests and Evidence.
   Steps whose element is missing for a role (a create button the role cannot use, a tab it is not offered) are skipped by the engine. */
export const TOURS: Tours = {
  overview: {
    version: 2, // focus card, posture brief, compliance calendar and compliance bands added; the trend worded for both builds
    title: "Your security posture at a glance",
    steps: [
      { target: "main#content h1", title: "Your posture at a glance", body: "This page sums up your frameworks, controls, risks, issues, audits and vendor reviews. For a module your role cannot open you see its figures only, never its records." },
      { target: "main#content .kpi-strip", title: "Headline figures", body: "Compliance, open risks, failing controls, open issues, audits and vendor reviews due. A risk is above the risk appetite (watch level) when its current score is 11 or more; accepting a residual above 15 needs Board approval." },
      { target: '[data-tour="overview-panels"]', title: "Risk and readiness", body: "Open risks, issues by severity and the frameworks with the lowest readiness first, each with its compliance band shown as an icon and a name. The open-risk trend is drawn once daily figures exist." },
      { target: '[data-tour="overview-attention"]', title: "What needs attention", body: "Overdue issues, vendor reviews and audits in progress. Click an item to open its record. For modules your role cannot open you see only totals." },
      { target: '[data-tour="overview-focus"]', title: "Most urgent", body: "One item picked by fixed rules: an audit due within 60 days, else the oldest overdue High or Critical issue, else the next audit. Open it from here." },
      { target: '[data-tour="overview-brief"]', title: "Posture brief", body: "One sentence on your posture, its main causes and up to three next steps, computed from your records. Write with AI drafts wording of the same facts; nothing changes until you act." },
      { target: '[data-tour="overview-calendar"]', title: "Compliance calendar", body: "Audits, policy reviews and vendor reassessments due in the next six months. Overdue items sit at today and are marked overdue. Click a marker to open its record." },
      { target: '[data-tour="overview-coverage"]', title: "Control coverage", body: "Each cell shows the share of mapped controls that pass, for that framework and category. A dash means no controls are mapped there yet." },
      { target: '[data-tour="overview-boardpack"]', title: "Board pack", body: "Export board pack builds a printable draft from what your role can see. Review it before you share it. Each export is recorded in the audit log." },
      { target: '[data-tour="overview-work"]', title: "Where to go next", body: "Open my work lists the tasks, reviews and approvals waiting for you." },
    ],
  },
  work: {
    version: 4, // reporting an incident added
    title: "Your work",
    steps: [
      { target: "main#content h1", title: "Everything waiting for you", body: "My Work collects what you need to act on: your tasks, the decisions waiting for you and the policies to acknowledge." },
      { target: "main#content .kpi-strip", title: "Your counts", body: "Open tasks, overdue, due this week, decisions waiting and policies to acknowledge. The header and the sidebar badge count the same list." },
      { target: 'main#content [role="tablist"]', title: "Sections", body: "Switch between Tasks and Policies here. You see only the sections your role can use." },
      { target: '[data-tour="work-tasks"]', title: "My tasks", body: "Issues you own, your risk treatment actions, evidence requests and the reviews and approvals you can decide, overdue first. Open an item to act on its own page." },
      { title: "Records you own elsewhere", body: "If you own an issue, treatment action or AI system in a module your role cannot open, Update in My tasks lets you add notes, propose closure or mark an action done. Someone else verifies a closure." },
      { target: 'main#content [role="tablist"] [role="tab"]:nth-of-type(2)', title: "Policies to acknowledge", body: "Policies lists every published policy. Open one to read it: Acknowledge becomes available once you have read it to the end. You can also send its owner a remark or raise a concern." },
      { target: '[data-tour="work-remarks"]', title: "My remarks", body: "The remarks and concerns you sent to policy owners, with their status and the owners' answers. Reply from here." },
      { target: '[data-tour="work-incident"]', title: "Report an incident", body: "Something went wrong, or might have? Report it here as soon as you can; you do not have to be sure. Follow your report under My requests." },
      { target: '[data-tour="work-requests"]', title: "Ask for something", body: "Request access asks for access to a system, and Request a new vendor puts a vendor forward for approval. Other people decide both." },
      { target: '[data-tour="work-delegate"]', title: "Away?", body: "Admins and owners can hand their approvals to another admin or owner for up to 14 days, under Your account › Out of office & delegation. Your sign-in and security settings are under Your account too." },
    ],
  },
  reports: {
    version: 3, // verified company email domains, Held schedules, a Company Admin approves external distribution, compliance bands
    title: "Reports and schedules",
    steps: [
      { target: "main#content h1", title: "Reports and schedules", body: "Generate draft packs from your current records and schedule them to go out regularly." },
      { target: "main#content .kpi-strip", title: "Figures for the period", body: "Weighted compliance against the 80% target, open issues, failing controls, scheduled packs and the reports you can generate." },
      { target: 'main#content [role="radiogroup"][aria-label="Period"]', title: "Choose the period", body: "7 days, 30 days or the quarter. Trends are drawn once daily figures exist; until then the cards show today's figures. The Overview uses the same choice." },
      { target: '[data-tour="reports-charts"]', title: "Charts", body: "Compliance against the target, issues closed and opened, open issues by severity and the frameworks furthest from target, each with its compliance band. Hover or tab to a point for its value." },
      { target: '[data-tour="reports-stored"]', title: "Generate a report", body: "Generate now builds a draft pack from your current records. Review it before you share it. The calendar button schedules that report." },
      { target: '[data-tour="reports-new"]', title: "Schedule a pack", body: "A pack sent only to groups such as Board or to addresses on a verified company domain saves at once. Any other recipient needs a different Company Admin's approval before it starts." },
      { target: '[data-tour="reports-schedules"]', title: "Scheduled packs", body: "Each pack shows its recipients, frequency and next run. A pack marked Held has a recipient no longer on a verified domain; it is not sent until you schedule it again." },
      { target: '[data-tour="reports-domains"]', title: "Company email domains", body: "Only verified domains count as your company. A Company Admin asks to verify one and a different Company Admin approves it. Until one is verified, every address counts as outside." },
      { title: "Good to know", body: "Packs are not emailed until your administrator sets up email. Only admins and owners can generate or schedule reports." },
    ],
  },
  frameworks: {
    version: 2, // compliance bands, the requirement page (mappings, not applicable with a reason, evidence requests), admin-only actions named
    title: "Getting started with frameworks",
    steps: [
      { target: "main#content h1", title: "Your framework library", body: "Every standard, framework and regulation you can work towards. Everything starts out of scope." },
      { target: "main#content .kpi-strip", title: "Library summary", body: "How many frameworks are in scope, their average readiness, open gaps (requirements not met, partly met or not assessed) and snoozed frameworks." },
      { target: '[data-tour="frameworks-table"]', title: "Find and open a framework", body: "Search, switch kind with the tabs or filter by region. Click a row to see its requirements: each is met when every control mapped to it passes, and partly met when some do." },
      { target: '[data-tour="frameworks-table"]', title: "Compliance bands", body: "Readiness shows a band with an icon and its name: Compliant (85% and above), Largely compliant (75 to 84%), Partially compliant (65 to 74%), Non-compliant (50 to 64%) or Critically non-compliant." },
      { target: '[data-tour="frameworks-scope"]', title: "Bring it into scope", body: "Admins and owners open More actions on a framework: Bring into scope adds it to your readiness figures; Take out of scope removes it. Snooze pauses it without scoring it as due." },
      { title: "On a framework's page", body: "Admins and owners map controls to each requirement, mark one not applicable with a reason of at least 15 characters, and request evidence for it. Every change is recorded." },
      { target: '[data-tour="frameworks-add"]', title: "Add your own", body: "Admins and owners can add their own framework or regulation: start from a template or paste its requirements, one per line. Its requirements cannot be changed once it is added." },
      { target: '[data-tour="frameworks-draft"]', title: "Drafts until reviewed", body: "Mappings and applicability decisions are drafts until qualified compliance staff have reviewed them." },
    ],
  },
  controls: {
    version: 2, // who records test results, Pass needs independent evidence, exception limits, adopt from the library, bulk actions
    title: "Getting started with controls",
    steps: [
      { target: "main#content h1", title: "Controls and tests", body: "The controls you run, the tests that check them and how they map across your frameworks." },
      { target: '[data-tour="controls-views"]', title: "Three views", body: "Controls lists your controls, Tests lists the checks behind them and Cross-framework matrix shows each control's mapping to every framework." },
      { target: '[data-tour="controls-table"]', title: "Find and open a control", body: "Search, filter by framework or use the status tabs: Pass, Needs evidence and Fail. Click a row to open the control. Admins and owners can select rows to assign an owner or request evidence." },
      { target: '[data-tour="controls-views"] [role="tab"]:nth-of-type(2)', title: "Tests drive status", body: "A control with tests takes its status from them. Admins, owners and risk analysts record a manual test's result, never for a control they own. Integration tests update when they sync." },
      { target: '[data-tour="controls-adopt"]', title: "Adopt from the library", body: "Choose the controls you run from the shared library and name their owner. Their framework mappings come with them; each starts as Needs evidence." },
      { target: '[data-tour="controls-add"]', title: "Add your own", body: "Admins and owners add a control of their own with Add custom control. It starts as Needs evidence." },
      { title: "Owners and exceptions", body: "Without tests, only a control's owner sets its status, and Pass needs linked evidence someone else accepted. An exception needs a compensating control, lasts up to 12 months and is approved by another admin or owner." },
      { target: '[data-tour="controls-soa"]', title: "Control list", body: "Export, then Control list, downloads your controls with their owner, status and mappings as a CSV for your auditor." },
    ],
  },
  evidence: {
    version: 2, // evidence requests, the accepted file types, the reviewer roles, deletion by Company Admins and the retention period
    title: "Getting started with evidence",
    steps: [
      { target: "main#content h1", title: "Your evidence register", body: "The documents and files that show your controls work, each with a version and a review status." },
      { target: "main#content .kpi-strip", title: "Review status", body: "How many items you hold and how many are pending review, accepted or rejected. Pending items wait for a second person to review them." },
      { target: '[data-tour="evidence-table"]', title: "Find and open evidence", body: "Search, filter by type or collector, or use the review tabs. Click a row to open the item, its files and its history." },
      { target: '[data-tour="evidence-add"]', title: "Add evidence", body: "Attach documents, spreadsheets, presentations, emails or PNG and JPEG pictures, up to 4 MB each. Each file is checked before it is kept. Link the evidence to the controls it supports." },
      { target: '[data-tour="evidence-views"]', title: "Evidence requests", body: "Requests lists the evidence asked of colleagues for a control or requirement, with a due date and instructions, and each one's status: Open, Submitted, Accepted, Returned, Cancelled or Overdue." },
      { title: "Who reviews", body: "An admin, owner or risk analyst who did not collect, version or attach to it accepts or rejects it; rejecting needs a note. Any change sends it back for review." },
      { title: "Deleting evidence", body: "A Company Admin asks with a reason and a different Company Admin approves within 72 hours. Evidence younger than your retention period stays, unless it was uploaded by mistake in the last 30 days." },
    ],
  },
};
