import type { TourVariant } from "../types";

/* Tour variants for the `readonly` role group, by module. A module left out here shows the general tour to this group.
   External Auditor (`auditor`): overview, audits, controls, evidence, policies, frameworks, appsec. Trust Center Visitor (`viewer`): trust.
   `appsec` has no variant: the page is the same reference text for every role that opens it, so the general tour already fits. */
export const VARIANTS: Record<string, TourVariant> = {
  overview: {
    version: 1,
    title: "Your engagements",
    steps: [
      { target: "main#content h1", title: "Your engagements", body: "As an external auditor, your Overview lists the engagements you lead or are assigned to whose access is live. You see no company-wide figures here: those stay with the company's own staff." },
      { target: 'main#content table[aria-label="Your engagements"]', title: "What each engagement shares", body: "Each row shows the framework, when your access runs (the audit period in the demonstration), the controls, evidence and policies shared with you, and open information requests. Click a row to open it." },
      { title: "Access comes from the company", body: "Management grants your access per engagement. When an engagement is completed or your access ends or is revoked, it leaves this list. If nothing is listed, no engagement is live for you yet." },
      { title: "Where your work happens", body: "Open an engagement to raise information requests, request evidence and draft findings. Controls, Evidence, Policies and Frameworks show only what your live engagements share with you." },
    ],
  },
  audits: {
    version: 1,
    title: "Your audit engagements",
    steps: [
      { target: "main#content h1", title: "Your audit engagements", body: "You see only the engagements you lead or are assigned to, and you act on one only while its auditor access is live. In production, an engagement whose access has ended is no longer listed." },
      { target: '[data-tour="audits-auditor-note"]', title: "What you can do", body: "You raise information requests, request evidence and draft findings. You cannot advance stages, freeze populations, end access, create issues or change the company's requests (PBC): management does those." },
      { target: "main#content .kpi-strip", title: "Audit summary", body: "Counts for your engagements only: in fieldwork, open findings, evidence requests (PBC) the company has not yet provided, and completed engagements." },
      { target: '[data-tour="audits-table"]', title: "Open an engagement", body: "Filter by stage with the tabs, or search by name, framework or auditor. Click a row to open the engagement. Export downloads this list, limited to your engagements." },
      { target: '[data-tour="audits-requests"]', title: "Information requests", body: "Opens the information requests of your first engagement. Raise a request of at least 5 characters; management responds. Only the engagement's lead auditor closes a request." },
      { title: "Inside an engagement", body: "Tabs show the overview, the company's requests (PBC), information requests, control testing, findings and what is shared with the auditor. Shared items link to their record. A test has two steps: draw a sample, then record its result." },
      { title: "Draft a finding", body: "Draft finding records a finding with a severity and a recommendation and sends it for management's decision. Management accepts it into an issue or declines it with a reason. Closing that issue closes the finding." },
      { title: "Request evidence", body: "Request evidence on an engagement asks a company member for evidence for it. Someone at the company reviews what is submitted; you never review it. Your requests are listed under Evidence › Requests." },
      { title: "Shared audit log and report", body: "If a Company Admin shares a period of the audit log, read it under Shared with the auditor; each page you read is recorded. It ends with your access. Generate report, a draft report, is for the lead auditor only." },
      { title: "When access ends", body: "Once management completes the engagement or your access ends or is revoked, you can no longer raise requests or draft findings on it, and in production it and what it shares are no longer shown to you." },
    ],
  },
  controls: {
    version: 1,
    title: "Controls shared with you",
    steps: [
      { target: "main#content h1", title: "Controls shared with you", body: "You see only the controls management shares with an engagement of yours while your access is live, and the tests linked to them. Other controls do not appear for you." },
      { target: '[data-tour="controls-views"]', title: "Three views", body: "Controls lists the shared controls, Tests lists the checks linked to them and Cross-framework matrix shows each one's mapping to every framework. You can read all three." },
      { target: '[data-tour="controls-table"]', title: "Find and open a control", body: "Search, filter by framework or use the status tabs: Pass, Needs evidence and Fail. Click a row to open the control, its tests, mappings and history. Export downloads only what you see." },
      { target: '[data-tour="controls-views"] [role="tab"]:nth-of-type(2)', title: "Tests drive status", body: "A control with tests takes its status from them. The company's admins, owners and risk analysts record manual results; integration tests update when they sync. You do not run tests or record results." },
      { title: "Request evidence", body: "On a shared control, Request evidence asks a company member for evidence. Someone at the company reviews what is submitted, never you. Your requests are listed under Evidence › Requests." },
      { target: '[data-tour="controls-soa"]', title: "Control list", body: "Export, then Control list, downloads the controls shared with you, with their owner, status and mappings, as a CSV." },
      { title: "Read-only for you", body: "Status, owners, mappings, tests and exceptions are changed by the company's own staff. If you need more, raise an information request on the engagement." },
    ],
  },
  evidence: {
    version: 1,
    title: "Evidence shared with you",
    steps: [
      { target: "main#content h1", title: "Evidence shared with you", body: "You see only the evidence management shares with an engagement of yours while your access is live, with its version, files and review status." },
      { target: "main#content .kpi-strip", title: "Review status", body: "How many shared items there are and how many are pending review, accepted or rejected. The company's own reviewers decide: you do not review evidence." },
      { target: '[data-tour="evidence-table"]', title: "Find and open evidence", body: "Search, filter by type or collector, or use the review tabs. Click a row to open the item, view or download its files and read its history. Export downloads only what you see." },
      { target: '[data-tour="evidence-views"]', title: "Your evidence requests", body: "Requests lists the evidence requests you made or joined for your live engagements, with each one's status. You open the files submitted for them, never drafts." },
      { title: "Request evidence", body: "Request evidence asks a company member for evidence for a shared control, a requirement of your engagement's framework, or the engagement itself. If the same request is already open, you join it as a co-requester." },
      { title: "Change or withdraw a request", body: "You can reassign or cancel a request you made, with a reason. From one you joined you can withdraw, with a reason of at least 10 characters. When the engagement is no longer live, its requests are no longer shown to you." },
      { title: "Who adds and reviews", body: "Adding, versioning and reviewing evidence is for the company's admins, owners and risk analysts; deleting it is for its Company Admins." },
    ],
  },
  policies: {
    version: 1,
    title: "Policies shared with you",
    steps: [
      { target: "main#content h1", title: "Policies shared with you", body: "You see only the policies management shares with an engagement of yours while your access is live, with their version, owner and next review date." },
      { target: "main#content .kpi-strip", title: "Policy summary", body: "Approved, awaiting approval, review due within 30 days, overdue and open emergency approvals, counted over the policies shared with you." },
      { target: '[data-tour="policies-table"]', title: "Find and open a policy", body: "Filter by status with the tabs, search by ID, name or owner, or filter by owner. Click a row to read the published text, version history, acknowledgement count and the mapped controls shared with you." },
      { title: "Read-only for you", body: "You do not acknowledge policies or send remarks: those are for the company's own members. Writing, approving and publishing stay with the company's admins and owners. Export downloads only what you see." },
    ],
  },
  frameworks: {
    version: 1,
    title: "Your engagements' frameworks",
    steps: [
      { target: "main#content h1", title: "Your engagements' frameworks", body: "You see only the framework each of your live engagements names. On a framework's page, requirement mappings list only the controls shared with you." },
      { target: "main#content .kpi-strip", title: "Library summary", body: "For the frameworks you see: how many there are and how many are in scope, their average readiness, open gaps (requirements not met, partly met or not assessed) and snoozed frameworks." },
      { target: '[data-tour="frameworks-table"]', title: "Open a framework", body: "Click a row to see its requirements: each is met when every control mapped to it passes, and partly met when some do. Export downloads only what you see." },
      { target: '[data-tour="frameworks-table"]', title: "Compliance bands", body: "Readiness shows a band with an icon and its name: Compliant (85% and above), Largely compliant (75 to 84%), Partially compliant (65 to 74%), Non-compliant (50 to 64%) or Critically non-compliant." },
      { title: "Request evidence", body: "On a requirement, Request evidence asks a company member for evidence for it, or for a mapped control that is shared with you and needs evidence. Someone at the company reviews what is submitted." },
      { target: '[data-tour="frameworks-draft"]', title: "Drafts until reviewed", body: "Mappings and applicability decisions are drafts until qualified compliance staff have reviewed them." },
      { title: "Read-only for you", body: "Scope, snoozing, mappings, not-applicable decisions and new frameworks are for the company's admins and owners. You can read each framework's requirements and their history." },
    ],
  },
  trust: {
    version: 1,
    title: "The Trust Center",
    steps: [
      { target: "main#content h1", title: "The company's Trust Center", body: "Security, privacy and compliance material the company publishes. You see only the sections it publishes. Documents under NDA are counted, not named, until they are shared with you." },
      { target: '[data-tour="trust-pub-access"]', title: "Your access", body: "In production this shows the documents shared with you, your NDA status and your requests. You accept the NDA yourself before opening documents under NDA. Subscribe to get a notice when a document is made public." },
      { target: '[data-tour="trust-pub-controls"]', title: "Control status", body: "The current status of the security control categories the company publishes." },
      { target: '[data-tour="trust-pub-docs"]', title: "Documents", body: "Public documents open with View. For documents under NDA, click Request and give a reason of at least 10 characters; you can have one request pending. The company decides which documents to share with you." },
      { target: '[data-tour="trust-pub-ask"]', title: "Ask a question", body: "Answers come from the published FAQ only. If there is no answer, the page says what to do next. For anything binding, request documents under NDA." },
      { title: "Good to know", body: "Sub-processors, updates and the FAQ appear when the company publishes them. You cannot change this page: the company's admins and owners manage it." },
    ],
  },
};
