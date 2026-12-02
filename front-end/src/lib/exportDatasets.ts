/* WS3: the datasets a table's Export builds, shared by the browser and the server so the file is the same in both builds.
   - Production (server/ws/exports.ts): the server takes the rows from the module's own list route, as the person is answered there (role,
     auditor scope, own grants only, ...), applies the filter the table sends with the functions below, and builds the file. It never exports
     a row the list would not show this person.
   - Demonstration build (services/exports.ts): the same functions over the in-browser rows the table shows.
   Each table that offers Export names its dataset (`exportAs` on DataTable); the filter keys below are the table's own tab, filter and search
   keys. A filter key the dataset does not know is refused (the export would otherwise include rows the person filtered out). */
import { ROPA } from "./platform";
import { rband, riskNormRows, sCur, sInh, sRes } from "./riskData";
import { norm } from "./dataTable";
import { ROLE_LABEL } from "./rules";

/* eslint-disable @typescript-eslint/no-explicit-any */
type Row = any;
export interface ExportColumn { header: string; value: (r: Row) => unknown }
export interface ExportDataset {
  id: string; label: string;
  /** The module whose export permission applies (lib/exportPolicy.ts EXPORT_MODULES). */
  module: string;
  /** Needs a fresh step-up (personal data, decision D10). */
  sensitive: boolean;
  /** The list route the server builds the export from ("GET <list>"), or null for a fixed register. */
  list: string | null;
  /** The rows of that route's answer (or the fixed register). */
  rows: (body: any) => Row[];
  columns: ExportColumn[];
  /** The text the table's search box looks in. */
  search?: (r: Row) => string;
  /** The table's status tabs: whether a row is in the tab with this key. */
  tab?: (r: Row, key: string) => boolean;
  /** The table's filters (and, for the risk register, the filters above it). */
  filters?: Record<string, (r: Row, want: string, ctx: ExportCtx) => boolean>;
}
/** Who exports: "Only mine" on the risk register is the person's own risks (the server: by member id). */
export interface ExportCtx { mine: (r: Row) => boolean }
/** What the table sends: its tab, its search text and its filters (only those set). */
export interface ExportFilter { tab?: string | null; q?: string; filters?: Record<string, string> }

const eq = (get: (r: Row) => unknown) => (r: Row, want: string) => String(get(r) ?? "") === want;
const reviewStatus = (e: Row) => String(e?.review?.status ?? "Pending review");
const DAY_RE = /^(\d{4})-(\d{2})-(\d{2})$/; const MON = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
const dayMs = (s: unknown): number | null => {
  const t = String(s ?? "").trim(); const d = DAY_RE.exec(t);
  if (d) return Date.UTC(+d[1], +d[2] - 1, +d[3]);
  const m = /^(\d{1,2}) ([A-Za-z]{3}) (\d{4})$/.exec(t); const mi = m ? MON.indexOf(m[2].toLowerCase()) : -1;
  return m && mi >= 0 ? Date.UTC(+m[3], mi, +m[1]) : null;
};
/** A policy's state as the Policies list shows it: an active policy within 30 days of its review date is "Review due". */
export const policyStateOf = (p: Row, now = Date.now()): string => { const d = dayMs(p.review); return p.status === "Active" && d !== null && d <= now + 30 * 86400_000 ? "Review due" : String(p.status ?? ""); };
const mapped = (c: Row) => Object.keys(c.map || {}).filter((k) => (c.map[k] || []).length).join(" ");
const priority = (r: Row) => ({ Extreme: "P1", High: "P2", Medium: "P3", Low: "P4" } as Record<string, string>)[rband(sCur(r)).name];
const board = (r: Row) => r.acceptance?.board || r.pendingAcceptance?.board || null;
/** The Issues list's due buckets (R15). */
const dueBucket = (due: string): string => (/Overdue/.test(due) ? "Overdue" : /^Due (\d+)d/.test(due) && Number(/^Due (\d+)d/.exec(due)![1]) <= 7 ? "Due this week" : "Later");
/** The role names Team & Rules shows (its filter compares them). */
const roleLabel = ROLE_LABEL;
const utc = (ms: unknown) => (typeof ms === "number" && Number.isFinite(ms) ? new Date(ms).toISOString() : String(ms ?? ""));

export const EXPORT_DATASETS: Record<string, ExportDataset> = {
  controls: {
    id: "controls", label: "Controls", module: "controls", sensitive: false, list: "ws/data/controls", rows: (b) => b?.controls ?? [],
    columns: [{ header: "Control", value: (c) => c.id }, { header: "Title", value: (c) => c.title }, { header: "Domain", value: (c) => c.domain }, { header: "Mapped to", value: mapped },
      { header: "Owner", value: (c) => c.owner }, { header: "Status", value: (c) => c.status }],
    search: (c) => `${c.id} ${c.title} ${c.owner} ${c.domain}`,
    tab: (c, k) => c.status === k,
    filters: { fw: (c, want) => !!(c.map && c.map[want]) },
  },
  evidence: {
    id: "evidence", label: "Evidence", module: "evidence", sensitive: false, list: "ws/data/evidence", rows: (b) => b?.evidence ?? [],
    columns: [{ header: "ID", value: (e) => e.id }, { header: "Evidence", value: (e) => e.name }, { header: "Type", value: (e) => e.type }, { header: "Version", value: (e) => `v${e.ver}` },
      { header: "Collected by", value: (e) => e.by }, { header: "Updated", value: (e) => e.updated }, { header: "Review", value: reviewStatus }, { header: "Reviewer", value: (e) => e.reviewer?.name ?? "" },
      { header: "Supports controls", value: (e) => (e.controls ?? []).join(" ") }],
    search: (e) => `${e.id} ${e.name} ${e.type} ${e.by}`,
    tab: (e, k) => reviewStatus(e) === k,
    filters: { type: eq((e) => e.type), by: eq((e) => e.by) },
  },
  policies: {
    id: "policies", label: "Policies", module: "policies", sensitive: false, list: "ws/data/policies", rows: (b) => b?.policies ?? [],
    columns: [{ header: "ID", value: (p) => p.id }, { header: "Policy", value: (p) => p.name }, { header: "Version", value: (p) => p.ver }, { header: "Owner", value: (p) => p.owner },
      { header: "Next review", value: (p) => p.review }, { header: "Status", value: (p) => policyStateOf(p) }],
    search: (p) => `${p.id} ${p.name} ${p.owner}`,
    tab: (p, k) => policyStateOf(p) === k,
    filters: { owner: eq((p) => p.owner) },
  },
  risks: {
    id: "risks", label: "Risk register", module: "risk", sensitive: false, list: "ws/data/risk", rows: (b) => riskNormRows(b?.risks ?? []),
    columns: [{ header: "ID", value: (r) => r.id }, { header: "Title", value: (r) => r.title }, { header: "Category", value: (r) => r.cat }, { header: "Team", value: (r) => r.team },
      { header: "Jurisdiction", value: (r) => r.jur }, { header: "Owner", value: (r) => r.owner }, { header: "Likelihood", value: (r) => r.l }, { header: "Impact", value: (r) => r.i },
      { header: "Current likelihood", value: (r) => r.cl }, { header: "Current impact", value: (r) => r.ci }, { header: "Residual likelihood", value: (r) => r.rl }, { header: "Residual impact", value: (r) => r.ri },
      { header: "Inherent score", value: sInh }, { header: "Current score", value: sCur }, { header: "Residual score", value: sRes }, { header: "Rating", value: (r) => rband(sCur(r)).name },
      { header: "Priority", value: priority }, { header: "Treatment", value: (r) => r.treat }, { header: "Status", value: (r) => r.status }, { header: "Review", value: (r) => r.review },
      { header: "Identified", value: (r) => r.identified }, { header: "Last reviewed", value: (r) => r.reviewed }, { header: "Board reference", value: (r) => board(r)?.ref ?? "" },
      { header: "Board date", value: (r) => board(r)?.date ?? "" }, { header: "Acceptance", value: (r) => (r.pendingAcceptance ? "Awaiting evidence verification" : r.acceptance ? "Effective" : "") }],
    // the register's own filters above the table (features/risk/RiskRegister.tsx); "mine" is the person's own risks, by member id
    search: (r) => `${r.id} ${r.title} ${r.cat} ${r.team} ${r.desc || ""}`,
    filters: {
      rating: (r, want) => rband(sCur(r)).name === want, status: eq((r) => r.status), cat: eq((r) => r.cat), team: eq((r) => r.team), jur: eq((r) => r.jur),
      cell: (r, want) => {
        const m = /^(inh|res|cur):([1-5]):([1-5])$/.exec(want); if (!m) return false;
        if (r.status === "Accepted" || r.status === "Closed") return false;
        const l = m[1] === "inh" ? r.l : m[1] === "res" ? r.rl : r.cl || r.l; const i = m[1] === "inh" ? r.i : m[1] === "res" ? r.ri : r.ci || r.i;
        return l === Number(m[2]) && i === Number(m[3]);
      },
      mine: (r, want, ctx) => want !== "yes" || ctx.mine(r),
    },
  },
  issues: {
    id: "issues", label: "Issues", module: "issues", sensitive: false, list: "ws/data/issues", rows: (b) => b?.issues ?? [],
    columns: [{ header: "ID", value: (i) => i.id }, { header: "Issue", value: (i) => i.title }, { header: "Severity", value: (i) => i.sev }, { header: "Owner", value: (i) => i.owner },
      { header: "Due", value: (i) => i.due }, { header: "Due date", value: (i) => i.dueDate ?? "" }, { header: "Status", value: (i) => i.status },
      { header: "Linked controls", value: (i) => (i.linkedControls ?? []).join(" ") }, { header: "Linked risks", value: (i) => (i.linkedRisks ?? []).join(" ") }],
    tab: (i, k) => i.status === k,
    filters: { sev: eq((i) => i.sev), owner: eq((i) => i.owner), due: (i, want) => dueBucket(String(i.due ?? "")) === want },
  },
  vendors: {
    id: "vendors", label: "Vendors", module: "vendors", sensitive: false, list: "ws/data/vendors", rows: (b) => b?.vendors ?? [],
    columns: [{ header: "Vendor", value: (v) => v.name }, { header: "Category", value: (v) => v.cat }, { header: "Tier", value: (v) => v.tier }, { header: "Risk score", value: (v) => v.score },
      { header: "Review due", value: (v) => v.due }, { header: "Status", value: (v) => v.status }],
    search: (v) => `${v.name} ${v.cat} ${v.tier} ${v.status}`,
    filters: { cat: eq((v) => v.cat), status: eq((v) => v.status), tier: eq((v) => v.tier) },
  },
  access: {
    id: "access", label: "Account inventory", module: "access", sensitive: true, list: "ws/data/access", rows: (b) => b?.grants ?? [],
    columns: [{ header: "User", value: (a) => a.user }, { header: "System", value: (a) => a.system }, { header: "Level", value: (a) => a.level }, { header: "Granted", value: (a) => a.granted },
      { header: "Status", value: (a) => a.status }, { header: "Source", value: (a) => a.source ?? "" }],
    search: (a) => `${a.user} ${a.system} ${a.level}`,
    filters: { system: eq((a) => a.system), status: eq((a) => a.status) },
  },
  people: {
    id: "people", label: "People & devices", module: "people", sensitive: true, list: "ws/data/people", rows: (b) => b?.people ?? [],
    columns: [{ header: "Name", value: (p) => p.name }, { header: "Role", value: (p) => p.role }, { header: "Department", value: (p) => p.dept }, { header: "Device", value: (p) => p.device },
      { header: "MFA", value: (p) => (p.mfa ? "Enrolled" : "Not enrolled") }],
    search: (p) => `${p.name} ${p.role} ${p.dept}`,
    filters: { dept: eq((p) => p.dept), device: eq((p) => p.device), mfa: (p, want) => (p.mfa ? "Enrolled" : "Not enrolled") === want },
  },
  "team-members": {
    id: "team-members", label: "Team members", module: "team", sensitive: true, list: "team/members", rows: (b) => (Array.isArray(b) ? b : []),
    columns: [{ header: "Member", value: (m) => m.name }, { header: "Work email", value: (m) => m.email }, { header: "Workspace role", value: (m) => roleLabel[m.role] ?? m.role },
      { header: "Status", value: (m) => m.status }, { header: "Since", value: (m) => utc(m.since) }],
    search: (m) => `${m.name} ${m.email} ${roleLabel[m.role] ?? m.role}`,
    filters: { role: (m, want) => (roleLabel[m.role] ?? m.role) === want },
  },
  "team-invitations": {
    id: "team-invitations", label: "Invitations", module: "team", sensitive: true, list: "team/invitations", rows: (b) => (Array.isArray(b) ? b : []),
    columns: [{ header: "Email", value: (i) => i.email }, { header: "Role", value: (i) => roleLabel[i.role] ?? i.role }, { header: "Status", value: (i) => i.status },
      { header: "Invited by", value: (i) => i.invitedBy }, { header: "Expires", value: (i) => utc(i.expiresAt) }],
    search: (i) => `${i.email} ${roleLabel[i.role] ?? i.role} ${i.status}`,
  },
  ropa: {
    id: "ropa", label: "RoPA register", module: "auditlog", sensitive: true, list: null, rows: () => ROPA as Row[],
    columns: (["id", "scope", "name", "purpose", "basis", "subjects", "data", "recipients", "transfers", "retention", "tom"] as const).map((k) => ({ header: k, value: (p: Row) => p[k] })),
  },
};
export const exportDataset = (id: string): ExportDataset | null => (Object.prototype.hasOwnProperty.call(EXPORT_DATASETS, id) ? EXPORT_DATASETS[id] : null);

/** The filter as sent, checked: at most 12 filters, short values, only keys this dataset knows. Returns the reason when it is refused. */
export function filterBlock(ds: ExportDataset, f: unknown): string | null {
  if (f == null) return null;
  if (typeof f !== "object" || Array.isArray(f)) return "The filter is not valid.";
  const x = f as Record<string, unknown>;
  if (x.tab != null && (typeof x.tab !== "string" || x.tab.length > 60 || !ds.tab)) return "Unknown tab for this export.";
  if (x.q != null && (typeof x.q !== "string" || x.q.length > 200)) return "The search text is too long.";
  if (x.q && !ds.search) return "This export cannot be searched.";
  if (x.filters != null) {
    if (typeof x.filters !== "object" || Array.isArray(x.filters)) return "The filter is not valid.";
    const e = Object.entries(x.filters as Record<string, unknown>);
    if (e.length > 12) return "Too many filters.";
    for (const [k, v] of e) if (!ds.filters || !Object.prototype.hasOwnProperty.call(ds.filters, k) || typeof v !== "string" || v.length > 200) return `Unknown filter for this export: ${k.slice(0, 40)}.`;
  }
  return null;
}
/** The rows that pass the table's tab, search and filters (the same matching as the table: lib/dataTable.ts queryRows). */
export function applyExportFilter(ds: ExportDataset, rows: Row[], f: ExportFilter | null | undefined, ctx: ExportCtx): Row[] {
  let out = rows;
  if (f?.tab && f.tab !== "All") { const m = ds.tab; const k = f.tab; out = m ? out.filter((r) => m(r, k)) : []; }
  const words = norm(f?.q ?? "").split(/\s+/).filter(Boolean);
  if (words.length && ds.search) { const t = ds.search; out = out.filter((r) => { const h = norm(t(r)); return words.every((w) => h.includes(w)); }); }
  for (const [k, v] of Object.entries(f?.filters ?? {})) if (v && v !== "All" && v !== "all") { const fn = ds.filters?.[k]; out = fn ? out.filter((r) => fn(r, v, ctx)) : []; }
  return out;
}
/** The filter as the audit entry words it ("tab Accepted; search “board”; type = Report"), or "none". */
export function filterText(f: ExportFilter | null | undefined): string {
  const parts: string[] = [];
  if (f?.tab) parts.push(`tab ${f.tab}`);
  if (f?.q?.trim()) parts.push(`search “${f.q.trim().slice(0, 60)}”`);
  for (const [k, v] of Object.entries(f?.filters ?? {})) if (v && v !== "All" && v !== "all") parts.push(`${k} = ${String(v).slice(0, 60)}`);
  return parts.join("; ") || "none";
}
