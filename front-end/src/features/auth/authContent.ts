/* What the sign-in page shows beside the form (CONTROLS AUTH-31). The page is public and unauthenticated, so everything here is static, holds
   no company's data, and is a statement Selvara makes to everyone: change it only with the owner of the claim (Product for capabilities and
   release notes, Legal for the links). */

/** The two layouts of the sign-in page: a product preview (C2) or a product tour (C4). One is picked at random for each visit and kept for
 *  that tab until sign-in completes (LoginPage), so the page never changes between the password and the code. */
export const AUTH_LAYOUTS = ["preview", "tour"] as const;
export type AuthLayoutId = (typeof AUTH_LAYOUTS)[number];
export const LAYOUT_KEY = "selvara.signin.layout";

/** The release note beside the form. Null: the block is not shown. Product owns it; keep it to a title, one sentence and an internal page. */
export const WHATS_NEW: { title: string; summary: string; href: string } | null = null;
/** Footer links (Privacy Notice, Terms, Trust Center). Empty until Legal gives the published addresses: a link that leads nowhere is not shown. */
export const LEGAL_LINKS: { label: string; href: string }[] = [];

export const TOUR = [
  { id: "controls", label: "Controls", line: "Map each control once and track it across your frameworks." },
  { id: "evidence", label: "Evidence", line: "Collect evidence on a schedule, with an owner and a due date." },
  { id: "risk", label: "Risk", line: "Keep a risk register with ratings, treatments and reviews." },
  { id: "vendors", label: "Vendors", line: "Assess suppliers with questionnaires and a vendor portal." },
] as const;
export type TourId = (typeof TOUR)[number]["id"];
/** The example rows of the preview and the tour. Invented for illustration and labelled so on the page: never a company's figures. */
export const ILLUSTRATIVE = "Illustrative data";
export const POSTURE = { figure: "82%", caption: "controls operating", frameworks: [{ label: "ISO/IEC 27001", value: 78 }, { label: "SOC 2", value: 71 }, { label: "GDPR", value: 64 }] };
export const EXAMPLES: Record<"attention" | Exclude<TourId, "controls">, { title: string; rows: [string, string][] }> = {
  attention: { title: "Needs attention", rows: [["Access review, finance systems", "Overdue"], ["Vendor assessment, payroll provider", "In review"], ["Evidence, backup restore test", "Complete"]] },
  evidence: { title: "Evidence requests", rows: [["Backup restore test, Q4", "Complete"], ["Access review export, finance systems", "In progress"], ["Change approvals sample, November", "Overdue"]] },
  risk: { title: "Risk register", rows: [["Single administrator on the payroll system", "High"], ["Supplier without a current assessment", "Medium"], ["Laptop encryption coverage", "Low"]] },
  vendors: { title: "Vendor assessments", rows: [["Example Cloud Hosting", "Approved"], ["Example Payroll Services", "In review"], ["Example Courier", "Expired"]] },
};
export const NEXT_STEPS = {
  invite: [["Set your password", "On this page. Common and breached passwords are refused."], ["Sign in", "With the email address the invitation was sent to."], ["Set up your authenticator", "Required at your first sign-in, then used every time."]],
  join: [["You send a request", "With your company code, name and work email."], ["A company admin reviews it", "Nobody joins a workspace without an approval."], ["You sign in and set up your authenticator", "Once approved. You start as a Member."]],
} as const;
