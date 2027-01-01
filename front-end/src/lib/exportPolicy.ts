/* WS3 (owner decisions D8 and D10): who may export a module's data, shared by the browser and the server. The server is the control
   (server/ws/exports.ts): it checks the permission, the step-up and the list's own visibility rules on every export; the browser uses the same
   rules only to show or hide the toolbar's Export button and the settings.

   - Each module has its own export permission. By default: Company Admin, Control/Policy/Risk Owner and External Auditor (an auditor only
     within a live engagement's scope, as everywhere else). A company admin always keeps it (otherwise nobody could ever widen it again).
   - A company admin may narrow a module's list at once (audited); widening it (adding a role) needs a second company admin's approval through
     the four-eyes requests (the requester never approves).
   - Some exports also need a fresh step-up: a code from the person's authenticator app or a passkey assertion, used once, for that export
     only. Which ones is the company's choice (phase 3c-1, owner decision D1 of phase 3; lib/exportDatasets.ts stepUpListOf): by default the
     personal data (access, people and devices, team members and invitations, the audit log, RoPA) and the platform's own configuration
     (integrations, API keys, webhooks, Assistant agents, billing, four-eyes requests). Adding an export to the list applies at once; taking one
     off needs a second company admin (EXPORT_STEPUP_RELAX_KIND). */
import roles from "@/data/roles.json";

export interface ExportModule { id: string; label: string }
/** The modules whose data can be exported from a table, in the order the settings show them. */
export const EXPORT_MODULES: readonly ExportModule[] = [
  { id: "controls", label: "Controls" }, { id: "evidence", label: "Evidence" }, { id: "policies", label: "Policies" }, { id: "risk", label: "Risk register" },
  { id: "issues", label: "Issues" }, { id: "incidents", label: "Incidents" }, { id: "vendors", label: "Vendors" }, { id: "access", label: "Access" }, { id: "people", label: "People & Devices" },
  { id: "team", label: "Team members and invitations" }, { id: "auditlog", label: "Audit log and RoPA" },
  /* phase 3c-1, group A */
  { id: "frameworks", label: "Frameworks" }, { id: "ai", label: "AI governance" }, { id: "questionnaires", label: "Questionnaires" },
  { id: "commitments", label: "Commitments" }, { id: "audits", label: "Audits" },
  { id: "trust", label: "Trust Center NDA records" }, // BP-037; only admins and owners open the list behind it
  /* phase 3c-1, group B (company admins only open these modules) */
  { id: "integrations", label: "Integrations" }, { id: "api", label: "API keys and webhooks" }, { id: "assistant", label: "AI Assistant" },
  { id: "billingws", label: "Billing" }, { id: "approvals", label: "Four-eyes requests" },
];
export const EXPORT_MODULE_IDS = EXPORT_MODULES.map((m) => m.id);
/** Who may export by default (decision D8). */
export const DEFAULT_EXPORT_ROLES: readonly string[] = ["admin", "owner", "auditor"];
/** A module whose default is narrower than D8's. GAP-068 (owner decision 13): an Owner opens the AI Assistant for its decisions, so exporting
 *  its agents stays with a Company Admin until a company widens it (a second company admin approves, as for any widening). Incidents: an External
 *  Auditor never sees one. */
export const MODULE_DEFAULT_EXPORT_ROLES: Readonly<Record<string, readonly string[]>> = { assistant: ["admin"], incidents: ["admin", "owner"] };
/** The default export roles of one module. Phase 4b (review section 1.1 item 10): on the Regulated plan the External Auditor is not in any
 *  default (they read within their engagement and ask for files); the company can add them, with a second company admin's approval. */
export const defaultExportRoles = (mod: string, tier?: "standard" | "regulated"): readonly string[] => {
  const base = MODULE_DEFAULT_EXPORT_ROLES[mod] ?? DEFAULT_EXPORT_ROLES;
  return tier === "regulated" ? base.filter((r) => r !== "auditor") : base;
};
/** The roles a company admin may give the export permission to (vendors and Trust Center viewers never export). */
export const EXPORT_ROLES: readonly string[] = ["admin", "owner", "auditor", "analyst", "employee"];
export const EXPORT_ROLE_LABEL: Record<string, string> = { admin: "Company Admin", owner: "Process Owner", auditor: "External Auditor", analyst: "Risk Analyst", employee: "Member" };
/** The company's export permissions as stored: module id → the roles that may export it. A module that is absent has the default. */
export type ExportSettings = Record<string, string[]>;
export const EXPORT_WIDEN_KIND = "export.permission.widen";
export const EXPORT_WIDEN_TTL_H = 72;
/** Phase 3c-1: taking an export off the step-up list waits for a second company admin (72 hours, as a widening). */
export const EXPORT_STEPUP_RELAX_KIND = "export.stepup.relax";
/** Phase 3c-1c: lifting a block on exports with secret-looking values (one person's or the whole company's) waits for a second company admin
 *  (lib/exportFlags.ts). */
export const EXPORT_UNBLOCK_KIND = "export.secret.unblock";
/** Paging phase 2b (owner decision 1 of phase 2): the most rows, and the most bytes, one export file holds. An export over either is refused
 *  with the reason and the refusal audited (`data.export.refused`); a file is never cut short (phase 3c-1c's "cut at the row limit" is gone). */
export const EXPORT_MAX_ROWS = 25_000;
export const EXPORT_MAX_BYTES = 4 * 1024 * 1024;
/** The answer's code when an export is refused for its size (400): the screen explains it in a dialog the person closes. */
export const EXPORT_TOO_LARGE = "EXPORT_TOO_LARGE";
const count = (n: number) => n.toLocaleString("en-US");
/** Megabytes (of 1,048,576 bytes) to one decimal, rounded up, so a file just over the limit never reads as the limit itself. */
const megabytes = (bytes: number) => (Math.ceil(bytes / 104_857.6) / 10).toFixed(1);
const NARROW = "Narrow it with the table's tabs, filters or search, then export again.";
export const exportTooManyRowsMsg = (rows: number) => `This export would hold ${count(rows)} rows, more than the ${count(EXPORT_MAX_ROWS)} one file can hold, so no file was made. ${NARROW}`;
export const exportTooManyBytesMsg = (bytes: number) => `This export would be ${megabytes(bytes)} MB, more than the ${EXPORT_MAX_BYTES / 1_048_576} MB one file can hold, so no file was made. ${NARROW}`;
/** A table whose export still reads a whole list (the lists not yet read a page at a time, phase 3) when that list is longer than the store
 *  returns (server/ws/store.ts WS_LIST_LIMIT): refused rather than a file that misses records. */
export const exportListTooLongMsg = (limit: number) => `This table holds more than ${count(limit)} records, more than its export can read at once yet, so no file was made rather than an incomplete one. Contact your Selvara administrator.`;

const MODS = (roles as unknown as { ROLE_MODS: Record<string, { ws?: string[] | "*" }> }).ROLE_MODS;
/** The base role of a demonstration persona ("admin2" is a second Company Admin). */
export const baseRoleOf = (role: string) => role.replace(/2$/, "");
/** Whether a company role opens a workspace module at all (data/roles.json, deny by default). */
export function roleOpens(role: string, mod: string): boolean { const m = MODS[baseRoleOf(role)]?.ws; return m === "*" || (Array.isArray(m) && m.includes(mod)); }
/** The roles that could ever export this module: the export roles that open it. */
export const exportRoleChoices = (mod: string) => EXPORT_ROLES.filter((r) => roleOpens(r, mod));

/** The roles that may export a module now, from the company's settings (default when absent); always includes the company admin. */
export function exportRolesOf(s: ExportSettings | null | undefined, mod: string, tier?: "standard" | "regulated"): string[] {
  const set = Array.isArray(s?.[mod]) ? s![mod] : defaultExportRoles(mod, tier);
  const choices = exportRoleChoices(mod);
  return EXPORT_ROLES.filter((r) => r === "admin" || (set.includes(r) && choices.includes(r)));
}
/** Whether this role may export this module (the module must open for the role too). Deny by default. */
export function canExportModule(s: ExportSettings | null | undefined, role: string, mod: string, tier?: "standard" | "regulated"): boolean {
  const r = baseRoleOf(role);
  return EXPORT_MODULE_IDS.includes(mod) && roleOpens(r, mod) && exportRolesOf(s, mod, tier).includes(r);
}
/** Whether an engagement's lead external auditor may generate its report. Owner decision 2026-12-06: the report stays with the lead.
 *  Owner decision 2026-12-29 (DECISIONS.md, 26): they keep it until the company takes External Auditor off the Audits list: on the Standard plan the role is on the list unless it was taken off, on the
 *  Regulated plan it is not on it by default, so only a recorded removal (`off`) ends it. Removing another role never does. */
export function leadMayReport(s: ExportSettings | null | undefined, off: boolean, tier?: "standard" | "regulated"): boolean {
  return exportRolesOf(s, "audits", tier).includes("auditor") || (tier === "regulated" && !off);
}
/** What Export permissions says of the lead's report beside the Audits list, or null (another module, or the list already names the role). */
export const LEAD_REPORT_NOTE = "The lead external auditor of an engagement may also generate its report while their access is live.";
/** A requested list of roles, cleaned: known export roles that open the module, the company admin always included. Null when not a list. */
export function exportRolesInput(v: unknown, mod: string): string[] | null {
  if (!Array.isArray(v) || v.length > 10) return null;
  const want = new Set(v.filter((x): x is string => typeof x === "string"));
  const choices = exportRoleChoices(mod);
  return EXPORT_ROLES.filter((r) => r === "admin" || (want.has(r) && choices.includes(r)));
}
/** What a change does: roles added (widening, four eyes) and roles removed (narrowing, at once). */
export function exportChange(from: string[], to: string[]) {
  return { added: to.filter((r) => !from.includes(r)), removed: from.filter((r) => !to.includes(r)) };
}
export const rolesText = (list: string[]) => list.map((r) => EXPORT_ROLE_LABEL[r] ?? r).join(", ") || "nobody";

/* ---------- step-up (decision D10) ---------- */
/** The answer's code when an export needs a fresh step-up (403): the screen asks for it and tries again. */
export const STEP_UP_REQUIRED = "STEP_UP_REQUIRED";
/** The answer's code when the person has neither an authenticator app nor a passkey to step up with (409). */
export const STEP_UP_NO_FACTOR = "STEP_UP_NO_FACTOR";
export const STEP_UP_NEEDED_MSG = "Your company asks for a fresh confirmation before this export. Confirm it's you with your authenticator app or a passkey.";
export const STEP_UP_NO_FACTOR_MSG = "This export needs a code from your authenticator app or a passkey, and your account has neither. Add one under Your account › Security, then try again.";
/** BP-029: for someone signed in with single sign-on, who may have no Selvara password: each step works without one. */
const SSO_NO_FACTOR = "needs an authenticator app or a passkey, and your account has neither. Sign out and sign in again with single sign-on. Within 5 minutes, add an authenticator app and then a passkey under Your account › Security, and try again.";
/** WS1: the same answer for another action (a delegation change): it names what needs the confirmation. */
export const stepUpNoFactorMsg = (purpose: string, sso = false) => sso ? `${purpose.startsWith("export:") ? "This export" : "This change"} ${SSO_NO_FACTOR}` : purpose.startsWith("export:") ? STEP_UP_NO_FACTOR_MSG
  : "This change needs a code from your authenticator app or a passkey, and your account has neither. Add one under Your account › Security, then try again.";
export const STEP_UP_FAILED_MSG = "That confirmation is not valid any more. Confirm again.";
/** How long a step-up stays usable, and that it is used once. */
export const STEP_UP_TTL_MS = 5 * 60_000;
/** The action a step-up is bound to for an export. */
export const exportPurpose = (dataset: string) => `export:${dataset}`;
const PURPOSE_RE = /^[a-z][a-z0-9.-]{1,30}:[a-z][a-z0-9.-]{1,40}$/;
export const validPurpose = (p: unknown): p is string => typeof p === "string" && PURPOSE_RE.test(p);

/* ---------- the file ---------- */
const safePart = (s: string, fallback: string) => s.toLowerCase().replace(/[^a-z0-9-]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40) || fallback;
/** `<company-code>-<module>-<UTC timestamp>.csv`, safe characters only (letters, digits, hyphens; "20261202T101500Z"). */
export function exportFileName(companyRef: string, dataset: string, ms: number, ext: "csv" | "json" = "csv"): string {
  const ts = new Date(ms).toISOString().replace(/[-:]/g, "").replace(/\.\d{3}Z$/, "Z");
  return `${safePart(companyRef, "company")}-${safePart(dataset, "export")}-${ts}.${ext}`;
}
