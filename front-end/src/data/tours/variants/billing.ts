import type { TourVariant } from "../types";

/* Tour variants for the `billing` role group, by module. A module left out here shows the general tour to this group. */
export const VARIANTS: Record<string, TourVariant> = {
  billingws: {
    version: 1,
    title: "Billing & Invoices",
    steps: [
      { target: "main#content h1", title: "Your company's billing", body: "As Billing admin you can do everything here that a Company Admin can. Your plan, invoices and payments are kept by the Selvara billing team; you see them and act on them here." },
      { target: "main#content .kpi-strip", title: "Billing summary", body: "Your plan, seats in use against the plan's limit, the next billing period and the invoices still to pay." },
      { target: '[data-tour="billingws-subscription"]', title: "Subscription", body: "Your plan, billing cycle and billing contact. You cannot edit the billing contact or address here: ask the Selvara team. In the demonstration this card also shows the card on file, with Update payment method." },
      { target: '[data-tour="billingws-invoices"]', title: "Invoices", body: "Filter by status and download any invoice. Where Pay is shown, you pay by card on the payment provider's own page; card details never reach Selvara. Otherwise pay by bank transfer with the invoice number as the reference." },
      { title: "After you pay", body: "An invoice shows as paid once the payment provider confirms the payment, usually within a minute. Payments, credits and refunds are listed below the invoices. No new payment can start while the company is suspended or closing." },
      { target: '[data-tour="billingws-plan"]', title: "Change the plan", body: "Ask for a different plan here. It applies from the next billing period once the Selvara team accepts it; nothing is charged pro rata. One request can wait at a time, and the team's answers are listed on this page." },
      { title: "In the demonstration", body: "Manage plan changes the plan straight away in the sample data, for the next cycle, without a review by the Selvara team. Prices, invoices, credits and refunds are always set by the Selvara team." },
    ],
  },
  work: {
    version: 2,
    title: "Your work",
    steps: [
      { target: "main#content h1", title: "What is assigned to you", body: "As Billing admin, My Work shows only the tasks assigned to you. There are no Policies or remarks sections: policies are not put to your role for acknowledgement." },
      { target: "main#content .kpi-strip", title: "Your counts", body: "Open tasks, overdue and due this week. Decisions waiting and Policies to acknowledge stay at zero for your role: no review or approval is assigned to a Billing admin." },
      { target: '[data-tour="work-tasks"]', title: "My tasks", body: "Issues and risk treatment actions you own, overdue first. Usually this list is empty. You are not asked for evidence." },
      { title: "Records you own elsewhere", body: "If you own an issue, treatment action or AI system, Update lets you add notes, propose closing an issue or mark an action done, without opening those modules. Someone else verifies a closure." },
      { target: '[data-tour="work-incident"]', title: "Report an incident", body: "Something went wrong, or might have? Report it here as soon as you can; you do not have to be sure. Follow your report under My requests." },
      { target: '[data-tour="work-requests"]', title: "Ask for something", body: "Request access asks for access to a system for yourself, and Request a new vendor puts a vendor forward with its name and purpose. Other people decide both." },
      { title: "Your other pages", body: "Billing & Invoices is the other module you open. Your sign-in and security settings are under Your account." },
    ],
  },
};
