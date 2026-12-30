/* Guided tours of the Settings group: Integrations, API, AI Assistant, Team & Rules, Billing & Invoices, Audit Logs.
   Targets are `data-tour` hooks in each feature's markup (demo and API variants carry the same hooks); a step whose element is not on the
   page for this role or view is skipped by the engine. */
import type { Tours } from "./types";

export const TOURS: Tours = {
  integrations: {
    version: 1,
    title: "Integrations",
    steps: [
      { target: "main#content h1", title: "Your connected tools", body: "Connect the systems Selvara reads from: identity, cloud, source control and more. Every connector is read-only; Selvara never changes anything there." },
      { target: "main#content .kpi-strip", title: "Connection summary", body: "How many connectors are connected, which need attention, and that access stays read-only and scoped to least privilege." },
      { target: "[data-tour=\"integrations-connectors\"]", title: "Set up a connector", body: "Choose Set up, follow the steps on the provider's side, enter the identifiers and test. A second admin approves before anything is read regularly." },
      { target: "[data-tour=\"integrations-table\"]", title: "Your connections", body: "Search the list, then click a row to open a connection: what it reads, its status and when it last synced." },
      { target: "[data-tour=\"integrations-sync\"]", title: "Sync all", body: "Sync all reads every connected source again now. Each sync updates the automated checks that come from that connection." },
      { title: "Checks feed your controls", body: "Where a connection's page lists checks, link one to a control and the control follows its result. Disconnecting stops the reads, and the checks fed by that connection stop updating." },
    ],
  },
  api: {
    version: 1,
    title: "Developers",
    steps: [
      { target: "main#content h1", title: "Your developer surface", body: "Create API keys to read your registers, send signed events to your systems with webhooks, and turn pushed events into custom tests." },
      { target: "[data-tour=\"api-tabs\"]", title: "Four views", body: "Switch between API keys, Webhooks, Custom tests and the Event stream, which lists recent events pushed to Selvara and deliveries to your webhooks." },
      { target: "[data-tour=\"api-table\"]", title: "Keys, hooks and tests", body: "Each list has a search, and keys and webhooks have status tabs. Admins use the buttons on a row to show a new key or secret once, revoke a key, test or pause a webhook, or run a test." },
      { target: "[data-tour=\"api-add\"]", title: "Add one", body: "This button follows the view: New API key, Add webhook, New custom test or Push test event. A key is shown only once; if it is lost, revoke it and create a new one." },
      { target: "[data-tour=\"api-approvals\"]", title: "Second admin approval", body: "A read/write key and every new webhook wait here until a second admin approves. You cannot approve your own request." },
      { title: "Custom tests", body: "Custom tests turn the events your systems push into Pass or Fail results." },
    ],
  },
  assistant: {
    version: 2,
    title: "AI Assistant",
    steps: [
      { target: "main#content h1", title: "Drafts, not decisions", body: "The Assistant drafts answers and summaries from your workspace. Every answer is a draft for a person to review before anyone relies on it." },
      { target: "[data-tour=\"assistant-views\"]", title: "Assistant views", body: "Ask, for Company Admins, is where you put questions. Custom agents, Run log and MCP access show the agents, what they did and which tools they may use. Settings, where shown, turns AI on or off." },
      { target: "[data-tour=\"assistant-records\"]", title: "Choose what is sent", body: "Add the records to send with your question. Only those are sent, without owners' names. A PII blocker checks every request first: it stops it, or masks the personal data if your company chose that." },
      { target: "[data-tour=\"assistant-question\"]", title: "Ask a question", body: "Type your question and select Draft answer, or pick a suggestion. Copy the draft, and mark it reviewed once you have checked it." },
      { target: "[data-tour=\"assistant-summary\"]", title: "Agents at a glance", body: "How many agents are active, runs today and changes waiting for review. Pause all agents stops every active agent at once; each is resumed on its own, with another person's approval." },
      { target: "[data-tour=\"assistant-create\"]", title: "Create an agent", body: "A new agent starts paused until another admin or an Owner enables it. While it only suggests, someone other than the person who ran it approves each change. Grant its tools in MCP access first." },
      { title: "Who approves", body: "Turning AI on needs a second Company Admin; granting agent tools needs a second person. The AI provider does not use these requests to train its models." },
    ],
  },
  team: {
    version: 2,
    title: "Team & Rules",
    steps: [
      { target: "main#content h1", title: "Team & Rules", body: "Manage who is in your company's workspace, what role each person has, and the rules your company works by. Company Admins use this page." },
      { target: "[data-tour=\"team-views\"]", title: "Sections", body: "Each tab is one area: your members first, then the rules your company keeps here, such as retention, export permissions, vendor rules and policy approvals." },
      { target: "[data-tour=\"team-body\"]", title: "Members", body: "Search or filter by workspace role, such as Company Admin, Member or Billing admin. Change someone's role from their row. Nobody changes their own role: another admin does." },
      { target: "[data-tour=\"team-invite\"]", title: "Invite people", body: "Invite a member by work email and role. The invitation link works once, only for that email address, for 72 hours." },
      { target: "[data-tour=\"team-approvals\"]", title: "Four-eyes approvals", body: "Granting or inviting an admin, owner or Billing admin needs a second Company Admin's approval. Requests wait here; nobody approves their own request or one about themselves." },
      { target: "[data-tour=\"team-vendor-rules\"]", title: "Vendor rules", body: "How often each vendor tier is reassessed (6, 12, 24 and 36 months by default) and how many people a Critical onboarding takes (3 by default, 2 to 5). Lowering it needs a second Company Admin." },
      { target: "[data-tour=\"team-vendor-rules\"]", title: "Your own vendor questions", body: "With the custom vendor questions add-on, you also add your own questions here, asked after the tier's set in every questionnaire sent. The Selvara team turns the paid add-on on." },
      { target: "[data-tour=\"team-policy-window\"]", title: "Policy approvals", body: "How long a policy's approver has to decide before the version returns to draft: 24 hours by default, up to 14 days. Shortening applies at once; lengthening needs a second Company Admin." },
      { title: "Changes are recorded", body: "Role changes, invitations and rule changes are recorded in the Audit Logs with who made them." },
    ],
  },
  billingws: {
    version: 2,
    title: "Billing & Invoices",
    steps: [
      { target: "main#content h1", title: "Your billing", body: "Your plan, invoices and payments, as the Selvara billing team keeps them for your company. Company Admins and Billing admins see this page." },
      { target: "main#content .kpi-strip", title: "Billing summary", body: "Your plan, seats used against the plan's limit, the next billing period and the invoices still to pay." },
      { target: "[data-tour=\"billingws-subscription\"]", title: "Subscription", body: "Your plan, billing cycle and billing details." },
      { target: "[data-tour=\"billingws-invoices\"]", title: "Invoices", body: "Filter by status and download any invoice. Where Pay is shown, pay by card on the payment provider's own page; otherwise pay by bank transfer with the invoice number as the reference." },
      { target: "[data-tour=\"billingws-plan\"]", title: "Change your plan", body: "Choose a different plan here. A change applies from your next billing period; where the Selvara team reviews it first, you see it waiting until they accept or decline it." },
    ],
  },
  auditlog: {
    version: 2,
    title: "Audit Logs",
    steps: [
      { target: "main#content h1", title: "Your company's audit log", body: "Every change in your workspace is recorded here, with who did it and when. Entries cannot be edited or deleted." },
      { target: "[data-tour=\"auditlog-status\"]", title: "Chain status", body: "Each entry is sealed in a hash chain with the one before it. This says how many entries the last check read, how many were added since, or that the chain is not verified yet." },
      { target: "[data-tour=\"auditlog-views\"]", title: "Views", body: "Audit log lists the entries, and Chain integrity shows how they are sealed. A Company Admin also has the RoPA register, which holds your processing activities, and Evidence export, which builds a package for auditors." },
      { target: "[data-tour=\"auditlog-body\"]", title: "Search the log", body: "Use the category tabs and search to find an entry by actor, action or target. For a Company Admin, a RoPA tag points to the processing activity an entry likely belongs to; click it to open the register." },
      { target: "[data-tour=\"auditlog-ropa\"]", title: "RoPA register", body: "Your Record of Processing Activities (GDPR Article 30). Where your company keeps its own, each version is a draft until a different Company Admin approves it (a Compliance Lead on the Regulated plan), and every approved version is kept.", roles: ["admin"] },
      { target: "[data-tour=\"auditlog-export\"]", title: "Export", body: "Export the log or the RoPA register as JSON or CSV. Every export is recorded.", roles: ["admin"] },
      { title: "Before an audit", body: "Verify the chain in Chain integrity, then generate an evidence package in Evidence export. To let an engagement's auditor read part of the log, share a period with it from Audits.", roles: ["admin"] },
    ],
  },
};
