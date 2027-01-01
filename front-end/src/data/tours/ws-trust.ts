import type { Tours } from "./types";

/* Guided tours for AI Governance, Third Parties, Trust Center, Questionnaires, Commitments and Security Controls.
   Steps whose element is missing for a role (a create button, the admin or the public Trust Center view, the vendor portal) are skipped by the engine. */
export const TOURS: Tours = {
  ai: {
    version: 2,
    title: "AI governance",
    steps: [
      { target: "main#content h1", title: "Your AI register", body: "This page lists every AI system your company builds or uses, its EU AI Act classification, guardrail and impact assessment." },
      { target: "main#content .kpi-strip", title: "Where you stand", body: "Registered systems, high-risk systems under the EU AI Act, draft classifications still to confirm and discovered AI not yet registered." },
      { target: '[data-tour="ai-register"]', title: "Register a system", body: "Register system adds an AI system and names its owner. It starts In review: registering does not approve it. Admins and owners register systems." },
      { target: '[data-tour="ai-inventory"]', title: "AI inventory", body: "Click a row to open the system: classify it, record the impact assessment, bias tests and oversight. Use the tabs, filters and search to narrow the list." },
      { target: '[data-tour="ai-review"]', title: "Who decides", body: "A classification is a draft until an admin or owner other than the drafter and the system owner confirms it. Guardrail changes and archiving need a second admin or owner too." },
      { title: "Reviews", body: "An admin or owner who neither registered nor owns the system completes its review; it is then Approved. If a confirmed classification asks more of an Approved system, it goes back to In review." },
      { target: '[data-tour="ai-discovered"]', title: "Discovered AI", body: "AI found in use but not registered, once a discovery source is connected. Register it to bring it into the inventory, or dismiss it if it does not need registering." },
      { target: '[data-tour="ai-iso42001"]', title: "ISO/IEC 42001 readiness", body: "Shows how much of the AI management system is in place. Open framework takes you to its controls in Frameworks." },
      { title: "Good to know", body: "Classifications and impact assessments are drafts. Qualified compliance and legal staff must review them before you rely on them." },
    ],
  },
  vendors: {
    version: 2,
    title: "Third parties",
    steps: [
      { target: "main#content h1", title: "Your vendor register", body: "Track the third parties your company relies on, their tier, risk score and when each is next due for review." },
      { target: '[data-tour="vendors-tiers"]', title: "Tiers and reviews", body: "Vendors are Critical, High, Medium or Low. The tier sets the next review by your company's cadence: 6, 12, 24 and 36 months by default. Click a tier to filter; each card counts overdue reviews." },
      { target: '[data-tour="vendors-requests"]', title: "New vendor requests", body: "Requests raised from My Work wait here. An admin or owner other than the requester adds them. A Critical vendor takes your company's number of people, 3 by default: the initiator and two others." },
      { target: '[data-tour="vendors-table"]', title: "Open a vendor", body: "Click a row to open the vendor: approve, block or reopen its onboarding gate, record certificates, flag findings, reassess it or change its tier. Tier changes and waivers need a second admin or owner." },
      { title: "Security questionnaires", body: "Send questionnaire uses the vendor's tier: 40 questions for Critical and High, 12 for Medium and Low, plus your own questions when that add-on is on. In production you can cancel an open one or change its contact." },
      { target: '[data-tour="vendors-add"]', title: "Add a vendor", body: "Admins and owners add a vendor here and say whether it processes customer data; once its gate is approved, such a vendor is listed as a sub-processor on your Trust Center. Others request one from My Work." },
      { title: "Good to know", body: "A Company Admin sets the review cadence and the number of people for Critical vendors in Team & Rules › Vendor rules. Risk scores and outcomes are your assessments: qualified risk staff must review them." },
    ],
  },
  trust: {
    version: 2,
    title: "Your Trust Center",
    steps: [
      { target: "main#content h1", title: "Your Trust Center", body: "Customers find your security, privacy and compliance material here. Admins and owners manage it; customers and vendors see the public page." },
      { target: '[data-tour="trust-sections"]', title: "What visitors can see", body: "Choose the sections customers and vendors see: documents, FAQ, sub-processors, updates and live control status. A hidden section is not sent at all. Showing control status needs a second admin or owner." },
      { target: '[data-tour="trust-resources"]', title: "Documents", body: "Each card is a document. Making one public needs its file and approval from a second admin or owner who did not last edit it. Private documents are shared on request under NDA." },
      { target: '[data-tour="trust-publish"]', title: "Publish a resource", body: "Admins and owners add a new document here, then attach its file." },
      { target: '[data-tour="trust-tabs"]', title: "Requests and history", body: "Access & requests lists customers' requests and blocked domains; the person who unblocks a domain cannot approve its requests. Activity and the chatbot follow." },
      { target: '[data-tour="trust-preview"]', title: "See what customers see", body: "Preview the public page as people without access see it." },
      { target: '[data-tour="trust-pub-access"]', title: "Your access", body: "Shows the documents shared with you. Each person accepts the NDA for themselves before opening documents under NDA. Subscribe to get a notice when a document is made public." },
      { target: '[data-tour="trust-pub-controls"]', title: "Control status", body: "The current status of the security control categories this company publishes." },
      { target: '[data-tour="trust-pub-docs"]', title: "Documents", body: "Public documents open with View. Documents under NDA are counted, not named: click Request and say why; the company decides which to share with you." },
      { target: '[data-tour="trust-pub-ask"]', title: "Ask a question", body: "Answers come from the published FAQ only. If there is no answer, the page says what to do next. For anything binding, request documents under NDA." },
    ],
  },
  questionnaires: {
    version: 2,
    title: "Questionnaires",
    steps: [
      { target: 'main#content:has([data-tour="questionnaires-views"]) h1', title: "Customer questionnaires", body: "Answer the security questionnaires your customers send you, and keep the answers and documents you reuse." },
      { target: '[data-tour="questionnaires-import"]', title: "Import a questionnaire", body: "Import questionnaire adds one a customer sent you. Open it and use Answer next 10 to draft answers from your library, each with its source." },
      { target: '#qBody .dt:has([aria-label="Questionnaires status"])', title: "Questionnaires in flight", body: "Submit for review opens once every question is answered or N/A with a note, and every mandatory question has a real answer. An admin or owner who did not work on it approves sending it." },
      { target: '[data-tour="questionnaires-add-answer"]', title: "Add an answer", body: "Add answer puts a reusable question and answer into the library." },
      { target: '#qBody .dt:has([aria-label="Answer library status"])', title: "Answer library", body: "Click an answer to open it, then Edit or Verify. An admin or owner who did not write or edit it verifies it. It stays internal until a second one approves making it public. An edit unverifies it." },
      { target: '[data-tour="questionnaires-upload"]', title: "Upload a document", body: "Add the policies and reports you quote from to the knowledge base." },
      { target: '[data-tour="questionnaires-views"]', title: "Three views", body: "Switch between In flight, Answer library and Knowledge base, the documents you quote from." },
      { target: '[data-tour="questionnaires-portal"]', title: "Your questionnaire", body: "A customer sent you this questionnaire to answer. The header shows who it is from and how many questions you have answered." },
      { target: '[data-tour="questionnaires-portal-list"]', title: "Pick a questionnaire", body: "You have more than one. Click a questionnaire to open it." },
      { target: "#vq-0", title: "Answer each question", body: "Type your answer under each question. Questions marked with an asterisk are required before you can submit." },
      { target: '[data-tour="questionnaires-portal-submit"]', title: "Save or submit", body: "Save draft keeps your answers so you can come back. Submit sends them to your customer, who can reopen it if they need more." },
    ],
  },
  commitments: {
    version: 2,
    title: "Contract commitments and incidents",
    steps: [
      { target: "main#content h1", title: "What you promised customers", body: "Track the commitments in customer contracts, compare them with your standard terms and run the breach-notification clock during an incident." },
      { target: "main#content .kpi-strip", title: "Summary", body: "How many commitments and standard terms you have, and whether incident mode is on." },
      { target: '[data-tour="commitments-import"]', title: "Import a contract", body: "Admins and owners import each customer contract's key commitment. In production, an admin or owner other than the importer marks it reviewed with a note." },
      { target: '[data-tour="commitments-table"]', title: "Commitments", body: "Search or filter by status to find a commitment and see its detail and review status." },
      { target: '[data-tour="commitments-analysis"]', title: "Contract analysis", body: "Compares commitments with your standard terms and flags any that are stricter. The analysis is a draft for legal review." },
      { target: '[data-tour="commitments-terms"]', title: "Standard terms", body: "The terms you offer every customer. Contract analysis compares each commitment with them." },
      { target: '[data-tour="commitments-incident"]', title: "Start the incident clock", body: "Start it when a breach is suspected. It shows the 48-hour deadline for notifying customers. Admins and owners start and close it." },
      { target: '[data-tour="commitments-incident-banner"]', title: "Incident mode is on", body: "The banner shows when the clock started and the deadline for notifying affected customers. Close the incident once it is resolved; in production you record the outcome." },
    ],
  },
  appsec: {
    version: 1,
    title: "Security controls",
    steps: [
      { target: "main#content h1", title: "Security control reference", body: "This page describes the application security controls the server must enforce. It is reference text: nothing here changes behaviour." },
      { target: '[data-tour="appsec-note"]', title: "Draft for review", body: "Nothing on this page records evidence. The content is a draft that needs review by qualified security staff." },
      { target: '[data-tour="appsec-sections"]', title: "Jump to a section", body: "Go straight to the core rule, responses, control groups, rate limits, permissions or the release gate." },
      { target: '[data-tour="appsec-search"]', title: "Find a control", body: "Search the control groups by threat or term, such as IDOR or CSRF. Expand all opens every group to show its threat, controls, mappings and test." },
      { target: "#appsec-matrix", title: "Permission matrix", body: "Which role the server allows to do what. The rate limits above it are starting values." },
      { target: "#appsec-gate", title: "Release gate", body: "The evidence required before go-live. The ticks are for reading along only: they are not saved, not logged and are not evidence." },
    ],
  },
};
