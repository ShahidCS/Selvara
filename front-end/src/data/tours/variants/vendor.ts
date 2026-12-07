import type { TourVariant } from "../types";

/* Tour variants for the `vendor` role group, by module. A module left out here shows the general tour to this group. */
export const VARIANTS: Record<string, TourVariant> = {
  /* The in-workspace vendor view (features/questionnaires/VendorPortal.tsx), not the standalone /vendor-portal, which runs outside the shell. */
  questionnaires: {
    version: 1,
    title: "Answer a security questionnaire",
    steps: [
      { title: "Questionnaires sent to you", body: "As a vendor contact you see only the security questionnaires a customer sent to you. Their other questionnaires, answer library and documents are not shown to you." },
      { target: '[data-tour="questionnaires-portal"]', title: "Your questionnaire", body: "The header shows the customer, who sent it and when, and how many questions you have answered. If the customer asked for more, their note is shown here as a clarification request." },
      { target: '[data-tour="questionnaires-portal-list"]', title: "Pick a questionnaire", body: "You have more than one. Each button shows the customer, the vendor it is about and its status. Click one to open it. A questionnaire the customer cancels leaves this list." },
      { target: "#vq-0", title: "Answer each question", body: "You get 40 questions for a Critical or High vendor, 12 for Medium or Low, then the customer's own questions if they use that add-on. An asterisk marks a required question. Answers are text, up to 4,000 characters." },
      { title: "No files here", body: "In the workspace you answer in text only. Files are attached only through the vendor portal link a customer sends by email, which is a separate sign-in." },
      { target: '[data-tour="questionnaires-portal-submit"]', title: "Save or submit", body: "Save draft keeps your answers so you can come back. Submit sends them once every required question has an answer; any you missed are marked under the question. The customer is told in Selvara." },
      { title: "After you submit", body: "Your answers lock. The customer can reopen the questionnaire with a note, and you then change your answers and submit again. In the demonstration you answer one sample questionnaire from ACME Ltd and it does not lock." },
    ],
  },
  /* Viewer and Vendor roles get the member page (features/trust/TrustPublic.tsx), never the administration. */
  trust: {
    version: 1,
    title: "The Trust Center",
    steps: [
      { target: "main#content h1", title: "The company's Trust Center", body: "The security, privacy and compliance material this company publishes. You read it; its admins and owners decide what is shown. A section they do not publish is not shown to you at all." },
      { target: '[data-tour="trust-pub-access"]', title: "Your access", body: "The documents under NDA shared with you, your NDA status and your requests. Once documents are shared, Accept NDA lets you open them. Subscribe to get a notice in Selvara each time a document is made public." },
      { target: '[data-tour="trust-pub-controls"]', title: "Control status", body: "The current status of the security control categories the company publishes. Shown only when the company publishes it." },
      { target: '[data-tour="trust-pub-docs"]', title: "Documents", body: "Public documents open here. Documents under NDA are counted, not named. Click Request and give a reason of at least 10 characters; an admin or owner chooses which to share and you are told in Selvara." },
      { target: '[data-tour="trust-pub-ask"]', title: "Ask a question", body: "Answers come from the published FAQ and verified answers only; anything else is sent to the security team. You can ask up to 20 questions an hour. For anything binding, request documents under NDA." },
      { title: "Limits", body: "You can send up to 3 document requests an hour and have one waiting at a time. In production requests use your account's email address; the demonstration asks you for an email address." },
    ],
  },
};
