import type { TourVariant } from "../types";

/* Tour variants for the `contribute` role group, by module. A module left out here shows the general tour to this group.
   The group is the Risk Analyst (`analyst`: overview, me, work, risk, issues, controls, evidence, vendors) and the Member (`employee`: overview, me,
   work, policies, access, questionnaires). Overview and My Work speak to both; the other modules are opened by one of the two roles only.
   Steps whose element is missing for a role (the focus card, the calendar, a tab a role is not offered) are skipped by the engine. */
export const VARIANTS: Record<string, TourVariant> = {
  overview: {
    version: 1,
    steps: [
      { target: "main#content h1", title: "Your posture at a glance", body: "This page sums up your company's frameworks, controls, risks, issues, audits and vendor reviews. For a module your role does not open you see figures only, never titles, owners or text." },
      { target: "main#content .kpi-strip", title: "Headline figures", body: "Compliance, open risks, failing controls, open issues, audits and vendor reviews due, for the whole company. A risk is above the risk appetite (watch level) when its current score is 11 or more." },
      { target: '[data-tour="overview-panels"]', title: "Risk and readiness", body: "Open risks, issues by severity and the frameworks with the lowest readiness first, each with its compliance band shown as an icon and a name. The open-risk trend is drawn once daily figures exist." },
      { target: '[data-tour="overview-attention"]', title: "What needs attention", body: "Risk Analysts see overdue issues and vendor reviews here; click one to open it. Where your role does not open a module, such as Audits or, for Members, Issues and Third parties, you see only a count and a note saying so." },
      { target: '[data-tour="overview-focus"]', title: "Most urgent", body: "The oldest overdue High or Critical issue, picked by fixed rules. Audits are not considered, because your role does not open Audits. Open the issue from here." },
      { target: '[data-tour="overview-brief"]', title: "Posture brief", body: "One sentence on your posture, its main causes and up to three next steps, computed from the controls, issues and risks you can open. Nothing changes until you act." },
      { target: '[data-tour="overview-calendar"]', title: "Compliance calendar", body: "Policy reviews due in the next six months. Overdue reviews sit at today and are marked overdue. Click a marker to open the policy. Audits and vendor reassessments show only for roles that open them." },
      { target: '[data-tour="overview-coverage"]', title: "Control coverage", body: "Each cell shows the share of mapped controls that pass, for that framework and category. A dash means no controls are mapped there yet." },
      { target: '[data-tour="overview-boardpack"]', title: "Board pack", body: "Export board pack builds a printable draft from what your role can see: figures only for the modules your role does not open. Review it before you share it. Each export is recorded in the audit log." },
      { target: '[data-tour="overview-work"]', title: "Where to go next", body: "Open my work lists your tasks and the policies waiting for your acknowledgement." },
    ],
  },
  work: {
    version: 2,
    steps: [
      { target: "main#content h1", title: "Everything waiting for you", body: "My Work collects what you need to act on: the records you own, the evidence asked of you, the reviews you can decide and the policies to acknowledge." },
      { target: "main#content .kpi-strip", title: "Your counts", body: "Open tasks, overdue, due this week, decisions waiting and policies to acknowledge. Members have no decisions to take; a Risk Analyst's decisions are issue closures to verify and evidence to review." },
      { target: 'main#content [role="tablist"]', title: "Sections", body: "Switch between Tasks and Policies here." },
      { target: '[data-tour="work-tasks"]', title: "My tasks", body: "Issues you own, your risk treatment actions and the evidence requests assigned to you, overdue first. Risk Analysts also find issue closures to verify and evidence named for their review. Open an item to act on it." },
      { roles: ["employee"], title: "Records you own elsewhere", body: "Update on an issue, treatment action or AI system you own adds a progress note, proposes the issue's closure or withdraws it, marks the action done, or edits the AI system's description and triages its signals. Someone else verifies a closure." },
      { roles: ["analyst"], title: "Records you own", body: "Your issues and treatment actions open in Issues and Risk, where you update them. Update in My tasks is for an AI system you own: its name, purpose and basis, and triage of its signals." },
      { title: "Evidence asked of you", body: "Open request takes you to the request's page: upload the files asked for and submit, with a note if you like. Your submission becomes the evidence. Someone who is neither a contributor nor you reviews it." },
      { target: 'main#content [role="tablist"] [role="tab"]:nth-of-type(2)', title: "Policies to acknowledge", body: "Policies lists every published policy. Open one to read it: Acknowledge becomes available once you have read it to the end. You can also send its owner a remark or raise a concern." },
      { target: '[data-tour="work-remarks"]', title: "My remarks", body: "The remarks and concerns you sent to policy owners, with their status and the owners' answers. Reply from here." },
      { target: '[data-tour="work-incident"]', title: "Report an incident", body: "Something went wrong, or might have? Report it here as soon as you can; you do not have to be sure. Follow your report under My requests." },
      { target: '[data-tour="work-requests"]', title: "Ask for something", body: "Request access asks for access to a system; Members ask for themselves only. Request a new vendor puts a vendor forward. A Company Admin or owner other than you decides both." },
    ],
  },
  risk: {
    version: 1,
    steps: [
      { target: "main#content h1", title: "Your risk register", body: "As a Risk Analyst you identify, score and treat your company's information security risks. Each risk is scored three times: inherent, current and residual." },
      { target: '[data-tour="risk-tabs"]', title: "Five sections", body: "Dashboard shows exposure, Register lists every risk, Scoring Criteria shows the scales, Interested Parties records stakeholders, and Governance lists acceptances and register snapshots, which only a Company Admin takes." },
      { target: '[data-tour="risk-dash"] .kpi-strip', title: "Risk summary", body: "Open risks, those at or above the risk appetite (watch level, a current score of 11), those awaiting approval, valid acceptances and open risks with no control mapped." },
      { target: '[data-tour="risk-heatmap"]', title: "Heat map", body: "Switch between inherent, current and residual ratings. Outlined cells are at or above the watch level and need treatment. Click a cell to open the register filtered to the risks in it." },
      { target: '[data-tour="risk-filters"]', title: "Search and filter", body: "Search by ID, title, category or threat, filter by rating, status or category, or show only the risks you own." },
      { target: '[data-tour="risk-table"]', title: "Open and work on a risk", body: "Click a row to open its detail: change its scores, mapped controls and treatment actions. Saving makes you its last editor. Changing an existing risk's owner directly is for Company Admins and owners." },
      { target: '[data-tour="risk-add"]', title: "Add a risk", body: "Add a risk with its scores, owner and treatment. It starts as a draft. Accept is not a treatment you pick here: acceptance has its own workflow." },
      { target: '[data-tour="risk-import"]', title: "Import your register", body: "Import risks from an Excel (.xlsx) or CSV file. New risks are added at once; a file that changes existing risks waits until a different Company Admin approves it. You can see its changes and withdraw it meanwhile." },
      { title: "Submit for approval", body: "Submit a draft risk once at least one control is mapped. A Company Admin who did not last edit or submit it approves it or requests changes. You do not approve risks." },
      { title: "Acceptance", body: "Where your company allows it, you record an acceptance for a residual of 10 or less, with a rationale and an end date, never for a risk you last edited or submitted. 11 to 15 is for an owner or Company Admin; above 15 needs Board evidence." },
      { title: "Owners and records", body: "Members who own a treatment action update it from My Work. Scores, acceptances and snapshots are records for your risk process; qualified risk staff must review them." },
    ],
  },
  vendors: {
    version: 1,
    steps: [
      { target: "main#content h1", title: "Third parties to assess", body: "The vendors your company relies on, with their tier, risk score and next review. As a Risk Analyst you assess them; a Company Admin or owner takes the decisions." },
      { target: '[data-tour="vendors-tiers"]', title: "Tiers and reviews", body: "The tier sets how often a vendor is reassessed. Click a tier to filter; each card counts overdue reviews." },
      { target: '[data-tour="vendors-table"]', title: "Open a vendor", body: "Click a row to open the vendor. You can send its security questionnaire, flag findings and record a reassessment." },
      { title: "What you do not decide", body: "Approving, blocking or reopening the gate, waivers, tier changes and closing findings are for Company Admins and owners. Whoever records an assessment never approves that vendor's gate." },
      { title: "Good to know", body: "A vendor becomes Active only once its gate is approved. Risk scores and outcomes are your assessments: qualified risk staff must review them." },
    ],
  },
  issues: {
    version: 1,
    steps: [
      { target: "main#content h1", title: "Remediation issues", body: "Each issue is something to fix, with a severity, an owner and a due date. As a Risk Analyst you raise issues, work on them and verify closures. Overdue issues also appear on the Overview." },
      { target: "main#content .kpi-strip", title: "Issue summary", body: "Open, overdue, high or critical and in-progress issues at a glance." },
      { target: '[data-tour="issues-table"]', title: "Find and open an issue", body: "Filter by status, severity, owner and due date. Open an issue to change its title, tasks, root cause and linked controls and risks. Its owner, due date and severity are changed by a Company Admin or owner." },
      { target: '[data-tour="issues-view"]', title: "Table or Kanban", body: "Switch to Kanban to see issues as cards grouped by status. Click a card to open it." },
      { target: '[data-tour="issues-add"]', title: "Create an issue", body: "New issue records something to fix with a severity, an owner and a due date. The owner starts as you; choose someone else now if needed, as you cannot change the owner later. The owner is told in the app." },
      { title: "Closing an issue", body: "You close a Medium or Low issue directly. For a High or Critical issue, propose the closure with a fix of at least 10 characters; someone other than its owner and you verifies it within 14 days." },
      { title: "Verifying a closure", body: "You verify or reject a proposed closure when you are neither the issue's owner nor the proposer, with a note of at least 10 characters. Company Admins and owners reopen a closed issue, with a reason. It is never deleted." },
      { title: "Owners update from My Work", body: "Members find the issues they own in My Work. There they add progress notes and propose a closure, which someone else verifies on the issue's page." },
    ],
  },
  controls: {
    version: 1,
    steps: [
      { target: "main#content h1", title: "Controls and tests", body: "The controls your company runs, the tests that check them and how they map across your frameworks. As a Risk Analyst you read every control and work with tests; Company Admins and owners add and change controls." },
      { target: '[data-tour="controls-views"]', title: "Three views", body: "Controls lists your controls, Tests lists the checks behind them and Cross-framework matrix shows each control's mapping to every framework." },
      { target: '[data-tour="controls-table"]', title: "Find and open a control", body: "Search, filter by framework or use the status tabs: Pass, Needs evidence and Fail. Click a row to open the control with its status, tests, exceptions and the requirements it satisfies." },
      { target: '[data-tour="controls-views"] [role="tab"]:nth-of-type(2)', title: "Tests drive status", body: "A control with tests takes its status from them. Sync all and Run now re-evaluate it (the demonstration simulates a run). In production, Record result records a manual test's result with a note, never for a control you own." },
      { title: "Owners and exceptions", body: "Without tests, a control's owner sets its status if they are a Company Admin or owner; Pass needs linked evidence someone else accepted. Attesting and requesting exceptions are theirs too; another admin or owner approves an exception." },
      { target: '[data-tour="controls-soa"]', title: "Control list", body: "Export, then Control list, downloads your controls with their owner, status and mappings as a CSV. It works for Risk Analysts only once a Company Admin adds them to the Controls export permission." },
    ],
  },
  evidence: {
    version: 1,
    steps: [
      { target: "main#content h1", title: "Your evidence register", body: "The documents and files that show your controls work, each with a version and a review status. As a Risk Analyst you add evidence and review what others collected." },
      { target: "main#content .kpi-strip", title: "Review status", body: "How many items you hold and how many are pending review, accepted or rejected. Pending items wait for a second person to review them." },
      { target: '[data-tour="evidence-table"]', title: "Find and open evidence", body: "Search, filter by type or collector, or use the review tabs. Click a row to open the item, its files and its history. Select rows to assign a reviewer: a Company Admin, owner or Risk Analyst who did not contribute." },
      { target: '[data-tour="evidence-add"]', title: "Add evidence", body: "Attach documents, spreadsheets, presentations, emails or PNG and JPEG pictures, up to 4 MB each. Each file is checked before it is kept. You become the collector, so someone else reviews it." },
      { title: "Your reviews", body: "You accept or reject evidence you did not collect, version or attach to, and never evidence that answers a request assigned to you. Rejecting needs a note. Any later change sends it back for review." },
      { title: "Evidence requests", body: "Company Admins and owners request evidence; you do not. A request assigned to you is in My Work, where you upload and submit." },
      { title: "Deleting evidence", body: "A Company Admin asks with a reason and a different Company Admin approves within 72 hours. You cannot delete evidence or remove it from the register." },
    ],
  },
  policies: {
    version: 1,
    steps: [
      { target: "main#content h1", title: "Your policy library", body: "Every policy your company keeps, with its version, owner and next review date. As a Member you read each published policy and acknowledge it." },
      { target: "main#content .kpi-strip", title: "Policy summary", body: "How many policies are approved, which wait for their approver, which are due for review within 30 days or overdue, and which emergency publications still wait for a second approver." },
      { target: '[data-tour="policies-table"]', title: "Find and open a policy", body: "Filter by status with the tabs, search by ID, name or owner, or filter by owner. Click a row to open the policy. You see the text of the published version only; drafts show no text." },
      { title: "Read and acknowledge", body: "On a published policy, Read & acknowledge opens its text. Acknowledge becomes available once you have read it to the end, with an optional remark for the owner. A new published version asks you again." },
      { title: "Raise a concern", body: "If you cannot acknowledge a policy, raise a concern of at least 10 characters instead. Only the policy's owner sees it; their answers are in My Work under My remarks." },
      { title: "Who writes and approves", body: "Company Admins and owners write policies. Only a policy's owner edits it, and a named approver who did not write it approves and publishes it. The workflow is read-only for you." },
    ],
  },
  access: {
    version: 1,
    steps: [
      { target: "main#content h1", title: "Your access", body: "The accounts you hold on your company's systems and the access you have asked for. Ask for new access here." },
      { target: '[data-tour="access-views"]', title: "Three views", body: "Account inventory lists accounts, Access requests the requests and their decisions, Access reviews the recertifications. In production you see only your own accounts and requests, and no reviews." },
      { target: '[data-tour="access-panel"]', title: "Read the list", body: "The view you are on shows here, with the user, the system, the access level and the status. Approving, revoking and reviewing access are for Company Admins and owners." },
      { target: '[data-tour="access-request"]', title: "Request access", body: "Ask for access to a system, for yourself only. Admin level needs a reason of at least 10 characters. An admin or owner other than you decides; admin-level or privileged access needs a second approver within 72 hours." },
      { title: "Decisions and systems", body: "An approval records the decision here; the system's administrators make the change in the system itself. You can also request access from My Work." },
    ],
  },
  questionnaires: {
    version: 1,
    steps: [
      { target: 'main#content:has([data-tour="questionnaires-views"]) h1', title: "Customer questionnaires", body: "Answer the security questionnaires your customers send you, and keep the answers and documents you reuse. You import, answer and submit; a Company Admin or owner approves sending." },
      { target: '[data-tour="questionnaires-import"]', title: "Import a questionnaire", body: "Import questionnaire adds one a customer sent you. Open it and use Answer next 10 to draft answers from your library, each with its source." },
      { target: '#qBody .dt:has([aria-label="Questionnaires status"])', title: "Questionnaires in flight", body: "Submit for review opens once every question is answered or N/A with a note, and every mandatory question has a real answer. An admin or owner who did not work on it approves sending it. You can withdraw your request meanwhile." },
      { target: '[data-tour="questionnaires-add-answer"]', title: "Add an answer", body: "Add answer puts a reusable question and answer into the library." },
      { target: '#qBody .dt:has([aria-label="Answer library status"])', title: "Answer library", body: "Click an answer to open it and Edit it. An admin or owner who did not write or edit it verifies it; making it public is their separate request. Your edit unverifies a verified answer." },
      { target: '[data-tour="questionnaires-upload"]', title: "Upload a document", body: "Add the policies and reports you quote from to the knowledge base. In the demonstration this only shows a message; in production each file is checked before it is stored." },
      { target: '[data-tour="questionnaires-views"]', title: "Three views", body: "Switch between In flight, Answer library and Knowledge base, the documents you quote from." },
    ],
  },
};
