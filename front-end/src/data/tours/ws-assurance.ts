/* Guided tours for Policies, Audits, Issues, Incidents, People & Devices, Access and the Risk Register.
   Steps whose element is missing for a role (create buttons, auditor-only panels, another tab's content) are skipped by the engine. */
import type { Tours } from "./types";

export const TOURS: Tours = {
  policies: {
    version: 2,
    title: "Getting started with policies",
    steps: [
      { target: "main#content h1", title: "Your policy library", body: "Every policy your company keeps lives here, with its version, owner and next review date. Your team reads each published policy and acknowledges it." },
      { target: "main#content .kpi-strip", title: "Policy summary", body: "See how many policies are approved, which wait for their approver, which are due for review within 30 days or overdue, and which emergency publications still wait for a second approver." },
      { target: '[data-tour="policies-table"]', title: "Find and open a policy", body: "Filter by status with the tabs, from Draft to Awaiting approval, Approved, Review due and Overdue. Search by ID, name or owner, or filter by owner. Click a row to open the policy, read it to the end and acknowledge it." },
      { target: '[data-tour="policies-add"]', title: "Write a new policy", body: "New policy starts a draft. You become its owner: only you edit its text, and a Company Admin can hand it to another admin or owner." },
      { title: "Approval and versions", body: "Submit a draft and name an approver who did not write it. It is Awaiting approval until they decide, within the window your admins set (24 hours by default). A new draft of a published policy leaves the published one in force." },
      { title: "Emergency publication", body: "In an emergency a Company Admin can publish at once; a different admin or owner must then approve it within 5 business days. Until then, the policy cannot have another emergency publication." },
    ],
  },
  audits: {
    version: 2,
    title: "Running an audit",
    steps: [
      { target: "main#content h1", title: "Audit engagements", body: "Each row is an audit engagement: its framework, auditor, progress and open findings. Requests (PBC), information requests and findings live inside it." },
      { target: '[data-tour="audits-auditor-note"]', title: "Your auditor access", body: "As an external auditor you see the engagements you lead or are assigned to, read-only, while your access is live. You raise information requests and draft findings; management decides on them." },
      { target: "main#content .kpi-strip", title: "Audit summary", body: "Engagements in fieldwork, open findings, evidence requests (PBC) still outstanding and completed engagements, so you know what to chase." },
      { target: '[data-tour="audits-table"]', title: "Open an engagement", body: "Filter by stage with the tabs, from Planned to Fieldwork, Reporting and Complete, or search by name, framework or auditor. Click a row to open the engagement." },
      { target: '[data-tour="audits-requests"]', title: "Information requests", body: "Go straight to the information requests of your first engagement to raise a new one or follow up on the answers. Closing a request stays with the lead auditor." },
      { target: '[data-tour="audits-add"]', title: "Create an engagement", body: "New audit creates the engagement. Then add the requests (PBC) your team must provide, give each one an owner, and share the controls, evidence and policies the auditor may see." },
      { title: "Auditor access", body: "Send to auditor gives the lead auditor access to the engagement and lists what they will see. You choose whether to hand over an earlier auditor's work. While access is live you can assign more auditors, or revoke it with a reason." },
      { title: "Findings follow their issue", body: "Accept an auditor's finding into an issue, or decline it with a reason. Closing that issue closes the finding, and reopening the issue opens it again." },
      { title: "Completing the engagement", body: "Complete & end auditor access locks the engagement and ends access for every auditor. It is refused while drafted findings or open information requests wait for you." },
    ],
  },
  issues: {
    version: 2,
    title: "Tracking remediation",
    steps: [
      { target: "main#content h1", title: "Remediation issues", body: "Each issue is something to fix, with a severity, an owner and a due date. Overdue issues also appear in the bell and on the Overview." },
      { target: "main#content .kpi-strip", title: "Issue summary", body: "Open, overdue, high or critical and in-progress issues at a glance." },
      { target: '[data-tour="issues-table"]', title: "Find and open an issue", body: "Filter by status with the tabs, or by severity, owner and due date. Click a row to open the issue, link controls and risks, and record tasks and the root cause." },
      { target: '[data-tour="issues-view"]', title: "Table or Kanban", body: "Switch to Kanban to see issues as cards grouped by status. Click a card to open it." },
      { target: '[data-tour="issues-add"]', title: "Create an issue", body: "New issue records something to fix. Give it a severity, an owner and a due date; the owner is told in the app." },
      { title: "Closing an issue", body: "Medium and Low issues close directly. For a High or Critical issue, propose the closure with the fix; someone other than its owner and the proposer verifies it within 14 days. Closing an issue also closes the audit finding it came from." },
      { title: "Owners update from My Work", body: "People whose role does not open Issues find the issues they own in My Work. There they add progress notes and propose a closure, which someone else verifies." },
    ],
  },
  incidents: {
    version: 1,
    title: "Handling incidents",
    steps: [
      { target: "main#content h1", title: "Security and privacy incidents", body: "Every incident from the first report to the closing review. Company Admins and Process Owners work here. Anybody else in the company reports one from My Work, and opens the incidents they are named on there." },
      { target: "main#content .kpi-strip", title: "What is waiting", body: "Open incidents, reports nobody has looked at, missing breach decisions, and notices that are overdue or due in the next 24 hours." },
      { target: '[data-tour="incidents-table"]', title: "Find and open an incident", body: "The tabs show open incidents, those that need action, and closed ones. Click a row to open the record. The next step, who takes it and what is missing stay at the top of its page." },
      { target: '[data-tour="incidents-add"]', title: "Record an incident", body: "Say what happened, when you noticed it and whether personal data could be involved. Keep it confidential when it concerns a colleague: then only Company Admins, the lead and the people named on it see it." },
      { title: "From report to closing", body: "Triage sets the severity, the type and the lead. Deadlines show before it when the report says that personal data was involved. Then the incident is contained, recovered and reviewed. A second person who can see it and never led it approves the closure." },
      { target: '[data-tour="incidents-decisions"]', title: "Breach decisions", body: "When personal data was or may have been involved, somebody has to decide whether it is a personal data breach and who has to be told. Nobody who leads or led the incident decides. Each decision is kept with its reasons." },
      { target: '[data-tour="incidents-rules"]', title: "Notification rules", body: "Your company's own rules for whom to tell, and by when. A rule works once a Company Admin who did not write it confirms it. The examples from public law are a start: have your legal team check them." },
      { title: "Sending a notice", body: "Selvara counts the time and reminds you, but it sends no notice to an authority, a customer or the people affected. Send it yourself, then record when and how under Notifications." },
    ],
  },
  people: {
    version: 2,
    title: "Getting started with people",
    steps: [
      { target: "main#content h1", title: "People and devices", body: "Your company's members and contractors, with their role, department, device status and two-step verification (MFA) status." },
      { target: "main#content .kpi-strip", title: "Workforce summary", body: "Workforce size, MFA enrolment and device compliance. Device figures show a dash until a device management integration is connected." },
      { target: '[data-tour="people-tabs"]', title: "People or access grants", body: "People & devices lists who is on record. Access grants shows which systems each person has access to." },
      { target: '[data-tour="people-table"]', title: "Open a person", body: "Search by name, role or department, or filter by department, device and MFA. Click a row to open the person's record, with their device and the accounts they hold." },
      { target: '[data-tour="people-add"]', title: "Add a contractor", body: "Add contractors who do not sign in, so their devices and access are on record too. Members join through Team & Rules instead." },
      { target: '[data-tour="people-reset-mfa"]', title: "Reset a lost authenticator", body: "A Company Admin requests an MFA reset with three identity checks, a reason and a ticket, and names another admin or owner to approve it; with nobody else, Selvara staff decide. A privileged member needs a second approver. Nobody resets their own MFA." },
      { title: "Pending approvals", body: "MFA resets and offboardings waiting for a decision show above the table. The approver decides with a reason; the person who asked can withdraw it while it is pending." },
      { title: "Offboarding", body: "Offboard from a person's record: their access here ends and what they own moves to the admin or owner you choose. For an admin, an owner or anyone with admin-level access, a second admin or owner approves within 72 hours." },
    ],
  },
  access: {
    version: 2,
    title: "Getting started with access",
    steps: [
      { target: "main#content h1", title: "Access to your systems", body: "Track who has access to which system, the requests for new access and the periodic reviews that recertify it." },
      { target: '[data-tour="access-views"]', title: "Three views", body: "Account inventory lists current access, Access requests holds the requests and their decisions, and Access reviews runs the recertifications. Members see only their own accounts and requests." },
      { target: '[data-tour="access-panel"]', title: "Work through the list", body: "The view you are on shows here. Accounts and requests list the user, the system and the access level; open reviews show their progress. Admins and owners can select accounts to start a recertification." },
      { target: '[data-tour="access-record"]', title: "Record existing access", body: "Record access other people already have, with a reason, so it can be reviewed and revoked here. Admin level or a privileged system needs a second admin or owner before it is recorded." },
      { target: '[data-tour="access-request"]', title: "Request access", body: "Ask for access to a system. An admin or owner who is neither the requester nor the beneficiary decides with a reason; admin-level or privileged access needs a second, different approver within 72 hours." },
      { target: '[data-tour="access-review-create"]', title: "Run an access review", body: "Create a review of all accounts or only privileged ones, decide Keep or Revoke for each, then complete it. Nobody decides on their own access, and a review with privileged accounts is completed by someone else." },
      { title: "Decisions and systems", body: "Approving or revoking here records the decision; the system's administrators make the change in the system itself." },
    ],
  },
  risk: {
    version: 2,
    title: "Getting started with the risk register",
    steps: [
      { target: "main#content h1", title: "Your risk register", body: "Identify, score and treat your company's information security risks. Each risk is scored three times: inherent, current and residual." },
      { target: '[data-tour="risk-tabs"]', title: "Five sections", body: "Dashboard shows exposure, Register lists every risk, Scoring Criteria sets the scales, Interested Parties records stakeholders, and Governance holds acceptances and register snapshots." },
      { target: '[data-tour="risk-dash"] .kpi-strip', title: "Risk summary", body: "Open risks, those at or above the risk appetite (watch level, a current score of 11), those awaiting approval, valid acceptances and open risks with no control mapped." },
      { target: '[data-tour="risk-heatmap"]', title: "Heat map", body: "Switch between inherent, current and residual ratings. Outlined cells are at or above the watch level and need treatment. Click a cell to open the register filtered to the risks in it." },
      { target: '[data-tour="risk-treatment"]', title: "Treatment plan", body: "Open treatments by earliest action due date. Click a row to open that risk in the register." },
      { target: '[data-tour="risk-filters"]', title: "Search and filter", body: "Search by ID, title, category or threat, filter by rating, status or category, or show only the risks you own." },
      { target: '[data-tour="risk-table"]', title: "Open a risk", body: "Click a row to open the risk's detail below: its scores, mapped controls, treatment actions and approval." },
      { target: '[data-tour="risk-add"]', title: "Add a risk", body: "Add a risk with its scores, owner and treatment. It starts as a draft. Accept is not a treatment you pick here: acceptance has its own workflow." },
      { target: '[data-tour="risk-import"]', title: "Import your register", body: "Import risks from an Excel (.xlsx) or CSV file. New risks are added at once; a file that changes existing risks waits until a different company admin approves it, after reviewing each changed field." },
      { title: "Approval and acceptance", body: "A company admin who did not last edit or submit a risk approves it. Residual 15 or less is accepted by someone else, or by its owner as your company allows; above 15 needs Board evidence a second approver verifies. An acceptance past its date shows Expired." },
      { title: "Owners and records", body: "Owners whose role does not open Risk update their treatment actions from My Work. Scores, acceptances and snapshots are records for your risk process; qualified risk staff must review them." },
    ],
  },
};
