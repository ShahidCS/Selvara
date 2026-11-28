/* Demo only: the reviews and approvals waiting in the demo company, shown in My Work, the bell and the approvals pill for the people who may
   decide them (lib/approvalsWaiting.ts): a role in `roles` that opens `mod`, and never the person who raised it (`by`). Production counts them
   on the server (My Work's figures). Synthetic data. */
export interface WorkReview { id: string; t: string; m: string; sev: string; path: string; mod: string; overdue: boolean; week: boolean; roles: string[]; by: string }
export const WORK_REVIEWS: WorkReview[] = [
  { id: "rv-p006", t: "Approve P-006 Acceptable Use & Awareness", m: "Policy review, due this week", sev: "Medium", path: "/ws/policies/P-006", mod: "policies", overdue: false, week: true, roles: ["admin", "owner"], by: "P. Nair" },
  { id: "rv-acc-q4", t: "Sign off access recertification Q4", m: "Access, due 14d", sev: "Low", path: "/ws/access", mod: "access", overdue: false, week: false, roles: ["admin", "owner"], by: "Casey Morgan" },
  { id: "rv-ai-614", t: "Review AI impact assessment (6.1.4)", m: "ISO 42001, overdue", sev: "High", path: "/ws/ai", mod: "ai", overdue: true, week: false, roles: ["admin", "owner"], by: "A. Rivera" },
];
