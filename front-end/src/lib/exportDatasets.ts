/* WS3: the datasets a table's Export builds, shared by the browser and the server so the file is the same in both builds.
   - Production (server/ws/exports.ts): the server takes the rows from the module's own list route, as the person is answered there (role,
     auditor scope, own grants only, ...), applies the filter the table sends with the functions below, and builds the file. It never exports
     a row the list would not show this person.
   - Demonstration build (services/exports.ts): the same functions over the in-browser rows the table shows.
   Each table that offers Export names its dataset (`exportAs` on DataTable); the filter keys below are the table's own tab, filter and search
   keys. A filter key the dataset does not know is refused (the export would otherwise include rows the person filtered out).
   Phase 3c-1: which exports need a fresh step-up is the company's setting (stepUpListOf below; by default the datasets marked stepUpDefault
   and the audit log's own exports). Every column is chosen: names rather than emails unless the list shows them, and never a secret, key,
   token, key prefix or webhook URL path (tests/unit/ws3c-exports.test.ts runs every dataset through the response guard's secret patterns). */
import { SHOWN_LABEL, type AnswerShown } from "@/lib/answerLibrary";
import { ROPA } from "./platform";
import { ropaExportRows } from "./ropaRegister";
import FW_REQS_JSON from "@/data/frameworkReqs.json";
import { rband, riskAcceptState, riskNormRows, sCur, sInh, sRes } from "./riskData";
import { norm } from "./dataTable";
import { INCIDENT_SEARCH, inTab, type IncidentRow } from "./incidentSteps";
import { PERSONAL_DATA_LABEL, type PersonalData } from "./incidents";
import { ROLE_LABEL } from "./rules";
import { policyStatusOf } from "./policyStatus";
import { WITHOUT_FILE, acceptedWithoutFile } from "./evidenceVersions";

/* eslint-disable @typescript-eslint/no-explicit-any */
type Row = any;
export interface ExportColumn { header: string; value: (r: Row) => unknown }
export interface ExportDataset {
  id: string; label: string;
  /** The module whose export permission applies (lib/exportPolicy.ts EXPORT_MODULES). */
  module: string;
  /** Needs a fresh step-up unless the company decided otherwise (decision D10; phase 3c-1 D1: the company's setting, stepUpListOf). */
  stepUpDefault: boolean;
  /** The list route the server builds the export from ("GET <list>"), or null for a fixed register. */
  list: string | null;
  /** Further list routes the rows need (a framework's readiness needs the controls the person sees), answered for the same person. */
  also?: string[];
  /** The rows of that route's answer (or the fixed register); `more` holds the answers of `also`, in order. */
  rows: (body: any, more?: any[]) => Row[];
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
/** A policy's status as the Policies list shows it, in the spec boards' words (lib/policyStatus.ts): Draft, In review, Awaiting approval,
 *  Approved, Review due (in force, the review date within 30 days) or Overdue (past it). A record stored as "Active" reads as Approved. */
export const policyStateOf = (p: Row, now = Date.now()): string => policyStatusOf(p, now);
const mapped = (c: Row) => Object.keys(c.map || {}).filter((k) => (c.map[k] || []).length).join(" ");
const priority = (r: Row) => ({ Extreme: "P1", High: "P2", Medium: "P3", Low: "P4" } as Record<string, string>)[rband(sCur(r)).name];
const board = (r: Row) => r.acceptance?.board || r.pendingAcceptance?.board || null;
/** The Issues list's due buckets (R15). */
const dueBucket = (due: string): string => (/Overdue/.test(due) ? "Overdue" : /^Due (\d+)d/.test(due) && Number(/^Due (\d+)d/.exec(due)![1]) <= 7 ? "Due this week" : "Later");
/** The role names Team & Rules shows (its filter compares them). */
const roleLabel = ROLE_LABEL;
const utc = (ms: unknown) => (typeof ms === "number" && Number.isFinite(ms) ? new Date(ms).toISOString() : String(ms ?? ""));


/* ---------- phase 3c-1 helpers (the same rows on the server, from the list routes, and in the demonstration, from the table) ---------- */
type Cat = { g: string[][]; r: string[][] };
const FW_REQS = FW_REQS_JSON as unknown as Record<string, Cat>;
const REQ_STATES = ["Met", "Partially met", "Not met", "Not assessed", "Not applicable"];
/** A requirement's status from its mapped controls (lib/frameworks.ts reqStatus): only the controls the person sees count. */
const reqState = (na: boolean, ctrl: Row[]): string => (na ? "Not applicable" : !ctrl.length ? "Not assessed" : ctrl.every((c) => c.status === "Pass") ? "Met" : ctrl.some((c) => c.status === "Pass") ? "Partially met" : "Not met");
interface FwCtx { fw: Row; cat: Cat | null; st: Row; ctrl: (id: string) => Row | undefined }
/** The frameworks the frameworks list answers (the library the person sees, then the company's own), with their catalogue and state. */
function fwContexts(b: any, controlsBody: any): FwCtx[] {
  const state: Record<string, Row> = b?.state ?? {}; const byId = new Map<string, Row>((controlsBody?.controls ?? []).map((c: Row) => [String(c.id), c]));
  const custom = (b?.custom ?? []).map((c: Row) => ({ id: c.id, name: c.name, title: "", publisher: "", kind: c.kind, region: c.region, version: c.version, reqs: c.reqs }));
  return [...(b?.library ?? []), ...custom].map((fw: Row) => ({
    fw, st: state[fw.id] ?? {}, ctrl: (id: string) => byId.get(id),
    cat: Array.isArray(fw.reqs) ? { g: [["", "General"]], r: fw.reqs } : Object.prototype.hasOwnProperty.call(FW_REQS, fw.id) ? FW_REQS[fw.id] : null,
  }));
}
const mappedOf = (x: FwCtx, req: string): Row[] => ((x.st.reqCtrl ?? {})[req] ?? []).map((id: string) => x.ctrl(id)).filter(Boolean);
/** One row per framework: readiness counts met requirements out of those that apply ("Not assessed" while none is assessed). */
export function frameworkRows(b: any, controlsBody: any): Row[] {
  return fwContexts(b, controlsBody).map((x) => {
    let ready = "";
    if (x.cat) {
      const cnt: Record<string, number> = Object.fromEntries(REQ_STATES.map((k) => [k, 0]));
      for (const r of x.cat.r) cnt[reqState(!!(x.st.na ?? {})[r[0]], mappedOf(x, r[0]))]++;
      const total = x.cat.r.length - cnt["Not applicable"];
      ready = cnt.Met + cnt["Partially met"] + cnt["Not met"] > 0 ? `${total ? Math.round((cnt.Met / total) * 100) : 0}%` : "Not assessed";
    }
    return { id: x.fw.id, name: x.fw.name, title: x.fw.title ?? "", kind: x.fw.kind, region: x.fw.region ?? "", publisher: x.fw.publisher ?? "", version: x.fw.version ?? "",
      reqs: x.cat?.r.length ?? 0, ready, scope: x.st.scope === true ? "In scope" : "Out of scope", state: x.st.snooze ? "Snoozed" : "Active", audit: x.st.audit || "Not scheduled" };
  });
}
/** One row per requirement of every framework the person sees, with its status and the mapped controls they see. */
export function requirementRows(b: any, controlsBody: any): Row[] {
  return fwContexts(b, controlsBody).flatMap((x) => {
    if (!x.cat) return [];
    const gm = new Map(x.cat.g.map((g) => [g[0], g[1]]));
    return x.cat.r.map((r) => {
      const na = (x.st.na ?? {})[r[0]]; const ctrl = mappedOf(x, r[0]);
      return { fw: x.fw.id, fwName: x.fw.name, ref: r[0], title: r[1], group: r[2] ?? "", groupName: [r[2], gm.get(r[2] ?? "")].filter(Boolean).join(" "), guidance: r[3] ?? "",
        status: reqState(!!na, ctrl), controls: ctrl.map((c) => `${c.id} (${c.status})`).join("; "), naReason: na?.reason ?? "",
        /* BP-006: for the Statement of Applicability (server/ws/reports.ts) */ notApplicable: !!na, naBy: na?.by ?? "", naDate: na?.date ?? "", controlOwners: [...new Set(ctrl.map((c) => c.owner).filter(Boolean))].join("; ") };
    });
  });
}
const testLabel = (r: unknown) => (r === "Pass" ? "Pass" : r === "Fail" ? "Fail" : "Needs evidence");
const mappings = (c: Row) => Object.keys(c.map || {}).filter((k) => (c.map[k] || []).length).map((k) => `${k}: ${c.map[k].join(" ")}`).join("; ");
const openFindings = (a: Row) => (a.findings ?? []).filter((f: Row) => !["Closed", "Draft", "Rejected"].includes(f.status)).length;
const pct = (v: unknown) => Math.max(0, Math.min(100, Number(v) || 0));
/** A webhook's host only: the path and query of an endpoint URL can carry a token (some services put the secret in the URL). */
export const urlHost = (u: unknown): string => { try { return new URL(String(u ?? "")).host; } catch { return ""; } };
/** An amount in minor units (cents) as a plain decimal ("1234.50"); not a number: empty. */
const minorAmount = (minor: unknown) => (typeof minor === "number" && Number.isFinite(minor) ? (minor / 100).toFixed(2) : "");
const isoDay = (ms: unknown) => (typeof ms === "number" && Number.isFinite(ms) ? new Date(ms).toISOString().slice(0, 10) : "");
const qPct = (prog: unknown) => { const [a, b] = String(prog ?? "").split("/").map((x) => parseInt(x, 10)); return b ? Math.round((a / b) * 100) : 0; };

export const EXPORT_DATASETS: Record<string, ExportDataset> = {
  controls: {
    id: "controls", label: "Controls", module: "controls", stepUpDefault: false, list: "ws/data/controls", rows: (b) => b?.controls ?? [],
    columns: [{ header: "Control", value: (c) => c.id }, { header: "Title", value: (c) => c.title }, { header: "Domain", value: (c) => c.domain }, { header: "Mapped to", value: mapped },
      { header: "Owner", value: (c) => c.owner }, { header: "Status", value: (c) => c.status }],
    search: (c) => `${c.id} ${c.title} ${c.owner} ${c.domain}`,
    tab: (c, k) => c.status === k,
    filters: { fw: (c, want) => !!(c.map && c.map[want]) },
  },
  evidence: {
    id: "evidence", label: "Evidence", module: "evidence", stepUpDefault: false, list: "ws/data/evidence", rows: (b) => b?.evidence ?? [],
    columns: [{ header: "ID", value: (e) => e.id }, { header: "Evidence", value: (e) => e.name }, { header: "Type", value: (e) => e.type }, { header: "Version", value: (e) => `v${e.ver}` },
      { header: "Collected by", value: (e) => e.by }, { header: "Updated", value: (e) => e.updated }, { header: "Review", value: reviewStatus }, { header: "Reviewer", value: (e) => e.reviewer?.name ?? "" },
      { header: "Supports controls", value: (e) => (e.controls ?? []).join(" ") }],
    search: (e) => `${e.id} ${e.name} ${e.type} ${e.by}`,
    tab: (e, k) => reviewStatus(e) === k,
    filters: { type: eq((e) => e.type), by: eq((e) => e.by), files: (e, want) => want === WITHOUT_FILE && acceptedWithoutFile(e) },
  },
  policies: {
    id: "policies", label: "Policies", module: "policies", stepUpDefault: false, list: "ws/data/policies", rows: (b) => b?.policies ?? [],
    columns: [{ header: "ID", value: (p) => p.id }, { header: "Policy", value: (p) => p.name }, { header: "Version", value: (p) => p.ver }, { header: "Owner", value: (p) => p.owner },
      { header: "Next review", value: (p) => p.review }, { header: "Status", value: (p) => policyStateOf(p) }],
    search: (p) => `${p.id} ${p.name} ${p.owner}`,
    tab: (p, k) => policyStateOf(p) === k,
    filters: { owner: eq((p) => p.owner) },
  },
  risks: {
    id: "risks", label: "Risk register", module: "risk", stepUpDefault: false, list: "ws/data/risk", rows: (b) => riskNormRows(b?.risks ?? []),
    columns: [{ header: "ID", value: (r) => r.id }, { header: "Title", value: (r) => r.title }, { header: "Category", value: (r) => r.cat },
      { header: "Owner", value: (r) => r.owner }, { header: "Likelihood", value: (r) => r.l }, { header: "Impact", value: (r) => r.i },
      { header: "Current likelihood", value: (r) => r.cl }, { header: "Current impact", value: (r) => r.ci }, { header: "Residual likelihood", value: (r) => r.rl }, { header: "Residual impact", value: (r) => r.ri },
      { header: "Inherent score", value: sInh }, { header: "Current score", value: sCur }, { header: "Residual score", value: sRes }, { header: "Rating", value: (r) => rband(sCur(r)).name },
      { header: "Priority", value: priority }, { header: "Treatment", value: (r) => r.treat }, { header: "Status", value: (r) => r.status }, { header: "Review", value: (r) => r.review },
      { header: "Identified", value: (r) => r.identified }, { header: "Last reviewed", value: (r) => r.reviewed }, { header: "Board reference", value: (r) => board(r)?.ref ?? "" },
      { header: "Board date", value: (r) => board(r)?.date ?? "" }, { header: "Acceptance", value: riskAcceptState }],
    // the register's own filters above the table (features/risk/RiskRegister.tsx); "mine" is the person's own risks, by member id
    search: (r) => `${r.id} ${r.title} ${r.cat} ${r.desc || ""}`,
    filters: {
      rating: (r, want) => rband(sCur(r)).name === want, status: eq((r) => r.status), cat: eq((r) => r.cat),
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
    id: "issues", label: "Issues", module: "issues", stepUpDefault: false, list: "ws/data/issues", rows: (b) => b?.issues ?? [],
    columns: [{ header: "ID", value: (i) => i.id }, { header: "Issue", value: (i) => i.title }, { header: "Severity", value: (i) => i.sev }, { header: "Owner", value: (i) => i.owner },
      { header: "Due", value: (i) => i.due }, { header: "Due date", value: (i) => i.dueDate ?? "" }, { header: "Status", value: (i) => i.status },
      { header: "Linked controls", value: (i) => (i.linkedControls ?? []).join(" ") }, { header: "Linked risks", value: (i) => (i.linkedRisks ?? []).join(" ") }],
    tab: (i, k) => i.status === k,
    filters: { sev: eq((i) => i.sev), owner: eq((i) => i.owner), due: (i, want) => dueBucket(String(i.due ?? "")) === want },
  },
  vendors: {
    id: "vendors", label: "Vendors", module: "vendors", stepUpDefault: false, list: "ws/data/vendors", rows: (b) => b?.vendors ?? [],
    columns: [{ header: "Vendor", value: (v) => v.name }, { header: "Category", value: (v) => v.cat }, { header: "Tier", value: (v) => v.tier }, { header: "Risk score", value: (v) => v.score },
      { header: "Review due", value: (v) => v.due }, { header: "Status", value: (v) => v.status }],
    search: (v) => `${v.name} ${v.cat} ${v.tier} ${v.status}`,
    filters: { cat: eq((v) => v.cat), status: eq((v) => v.status), tier: eq((v) => v.tier) },
  },
  /* BP-037: who accepted the Trust Center's NDA (admins and owners only: the list's own route refuses anyone else) */
  "nda-records": {
    id: "nda-records", label: "Trust Center NDA records", module: "trust", stepUpDefault: true, list: "ws/trust/nda-records", rows: (b) => b?.records ?? [],
    columns: [{ header: "Record", value: (x) => x.id }, { header: "Account", value: (x) => x.account }, { header: "Address", value: (x) => x.email }, { header: "Stated name", value: (x) => x.name },
      { header: "Stated company", value: (x) => x.org }, { header: "NDA version", value: (x) => x.version }, { header: "SHA-256 of the wording", value: (x) => x.sha256 }, { header: "Accepted (UTC)", value: (x) => x.at },
      { header: "Valid until", value: (x) => x.until }, { header: "Network address", value: (x) => x.ip }, { header: "Basis", value: (x) => x.basis }],
    search: (x) => `${x.account} ${x.email} ${x.name} ${x.org}`,
    filters: { account: eq((x) => x.accountId) },
  },
  access: {
    id: "access", label: "Account inventory", module: "access", stepUpDefault: true, list: "ws/data/access", rows: (b) => b?.grants ?? [],
    columns: [{ header: "User", value: (a) => a.user }, { header: "System", value: (a) => a.system }, { header: "Level", value: (a) => a.level }, { header: "Granted", value: (a) => a.granted },
      { header: "Status", value: (a) => a.status }, { header: "Source", value: (a) => a.source ?? "" }],
    search: (a) => `${a.user} ${a.system} ${a.level}`,
    filters: { system: eq((a) => a.system), status: eq((a) => a.status) },
  },
  people: {
    id: "people", label: "People & devices", module: "people", stepUpDefault: true, list: "ws/data/people", rows: (b) => b?.people ?? [],
    columns: [{ header: "Name", value: (p) => p.name }, { header: "Role", value: (p) => p.role }, { header: "Department", value: (p) => p.dept }, { header: "Device", value: (p) => p.device },
      { header: "MFA", value: (p) => (p.mfa ? "Enrolled" : "Not enrolled") }],
    search: (p) => `${p.name} ${p.role} ${p.dept}`,
    filters: { dept: eq((p) => p.dept), device: eq((p) => p.device), mfa: (p, want) => (p.mfa ? "Enrolled" : "Not enrolled") === want },
  },
  "team-members": {
    id: "team-members", label: "Team members", module: "team", stepUpDefault: true, list: "team/members", rows: (b) => (Array.isArray(b) ? b : []),
    columns: [{ header: "Member", value: (m) => m.name }, { header: "Work email", value: (m) => m.email }, { header: "Workspace role", value: (m) => roleLabel[m.role] ?? m.role },
      { header: "Status", value: (m) => m.status }, { header: "Since", value: (m) => utc(m.since) }],
    search: (m) => `${m.name} ${m.email} ${roleLabel[m.role] ?? m.role}`,
    filters: { role: (m, want) => (roleLabel[m.role] ?? m.role) === want },
  },
  "team-invitations": {
    id: "team-invitations", label: "Invitations", module: "team", stepUpDefault: true, list: "team/invitations", rows: (b) => (Array.isArray(b) ? b : []),
    columns: [{ header: "Email", value: (i) => i.email }, { header: "Role", value: (i) => roleLabel[i.role] ?? i.role }, { header: "Status", value: (i) => i.status },
      { header: "Invited by", value: (i) => i.invitedBy }, { header: "Expires", value: (i) => utc(i.expiresAt) }],
    search: (i) => `${i.email} ${roleLabel[i.role] ?? i.role} ${i.status}`,
  },
  /* GAP-072: production exports the company's own register (server/ws/ropa.ts, the versions in force, never a draft); the demonstration
     build exports the reference template it shows. */
  ropa: {
    id: "ropa", label: "RoPA register", module: "auditlog", stepUpDefault: true, list: "ws/ropa",
    rows: (b) => (Array.isArray(b?.activities) ? ropaExportRows(b.activities) : (ROPA as Row[])),
    columns: (["id", "name", "role", "purpose", "controllers", "processing", "basis", "subjects", "data", "recipients", "transfers", "retention", "tom", "owner", "version", "approvedBy", "approved", "reviewDue"] as const)
      .map((k) => ({ header: k, value: (p: Row) => p[k] ?? "" })),
    filters: { role: eq((p) => p.role) }, // BP-021: the register's role filter
  },

  /* ---------- phase 3c-1, group B (step-up by default: the workspace's own configuration; company admins only open these modules) ----------
     Never a secret, key material, key prefix, token, webhook signing secret, endpoint path or a connection's configuration: ids, names,
     scopes, dates and statuses only. */
  integrations: {
    id: "integrations", label: "Integrations", module: "integrations", stepUpDefault: true, list: "ws/data/integrations", rows: (b) => b?.connections ?? [],
    // production rows are connections; the demonstration's table lists connectors (name, category, scope, status)
    columns: [{ header: "ID", value: (x) => x.id ?? "" }, { header: "Connector", value: (x) => x.name }, { header: "Type", value: (x) => x.type ?? x.cat ?? "" }, { header: "Connection", value: (x) => x.label ?? x.name },
      { header: "Status", value: (x) => x.status }, { header: "Health", value: (x) => x.health ?? "" }, { header: "Connected", value: (x) => x.connected ?? "" }, { header: "Last sync", value: (x) => x.lastSync ?? "" },
      { header: "Requested by", value: (x) => x.createdBy ?? "" }, { header: "Approved by", value: (x) => x.approvedBy ?? "" }],
    search: (x) => (x.label !== undefined ? `${x.label} ${x.name}` : `${x.name} ${x.cat ?? ""} ${x.scope ?? ""}`),
    tab: (x, k) => x.status === k,
    filters: { cat: eq((x) => x.type ?? x.cat) },
  },
  "api-keys": {
    id: "api-keys", label: "API keys", module: "api", stepUpDefault: true, list: "ws/data/api", rows: (b) => b?.keys ?? [],
    // never the key or its prefix (not even in the search the server applies)
    columns: [{ header: "ID", value: (k) => k.id }, { header: "Label", value: (k) => k.label }, { header: "Scope", value: (k) => k.scope }, { header: "Created", value: (k) => k.created },
      { header: "Expires", value: (k) => k.expires ?? "" }, { header: "Last used", value: (k) => k.lastUsed }, { header: "Calls", value: (k) => k.uses ?? "" },
      { header: "Requested by", value: (k) => k.requestedBy ?? "" }, { header: "Status", value: (k) => k.status }],
    search: (k) => `${k.label} ${k.scope}`,
    tab: (k, want) => k.status === want,
  },
  webhooks: {
    id: "webhooks", label: "Webhooks", module: "api", stepUpDefault: true, list: "ws/data/api", rows: (b) => b?.hooks ?? [],
    // the endpoint's host only, never its path or query, and never the signing secret
    columns: [{ header: "ID", value: (w) => w.id }, { header: "Endpoint host", value: (w) => urlHost(w.url) }, { header: "Events", value: (w) => (w.events ?? []).join(" ") },
      { header: "Last delivery", value: (w) => w.lastDelivery ?? "" }, { header: "Failures in a row", value: (w) => w.failures ?? 0 }, { header: "Status", value: (w) => w.status }],
    search: (w) => `${urlHost(w.url)} ${(w.events ?? []).join(" ")}`,
    tab: (w, want) => w.status === want,
  },
  agents: {
    id: "agents", label: "Assistant agents", module: "assistant", stepUpDefault: true, list: "ws/data/assistant", rows: (b) => b?.agents ?? [],
    columns: [{ header: "ID", value: (a) => a.id }, { header: "Agent", value: (a) => a.name }, { header: "Trigger", value: (a) => a.trigger }, { header: "Runs as", value: (a) => a.runsAs },
      { header: "Autonomy", value: (a) => a.autonomy }, { header: "Last run", value: (a) => a.last ?? "" }, { header: "Status", value: (a) => a.status },
      { header: "Certified until", value: (a) => isoDay(a.certifiedUntil) }],
    search: (a) => `${a.name} ${a.trigger} ${a.runsAs}`,
    tab: (a, want) => a.status === want,
  },
  invoices: {
    id: "invoices", label: "Invoices", module: "billingws", stepUpDefault: true, list: "ws/data/billingws", rows: (b) => b?.invoices ?? [],
    // production amounts are in minor units; the demonstration's invoices carry a period and an amount
    columns: [{ header: "Invoice", value: (i) => i.id }, { header: "Issued", value: (i) => i.issued ?? i.date ?? "" }, { header: "Period", value: (i) => i.period ?? `${i.from} to ${i.to}` },
      { header: "Due", value: (i) => i.due ?? "" }, { header: "Currency", value: (i) => i.currency ?? "" }, { header: "Total", value: (i) => (i.total !== undefined ? minorAmount(i.total) : i.amount ?? "") },
      { header: "Still due", value: (i) => minorAmount(i.outstanding) }, { header: "Status", value: (i) => i.status }],
    search: (i) => `${i.id} ${i.from ?? ""} ${i.to ?? ""} ${i.period ?? ""}`,
    tab: (i, want) => i.status === want,
  },
  approvals: {
    id: "approvals", label: "Four-eyes requests", module: "approvals", stepUpDefault: true, list: "team/approvals", rows: (b) => (Array.isArray(b) ? b : []),
    // who asked and who decided, by name; never the reasons given (free text)
    columns: [{ header: "Request", value: (a) => a.id }, { header: "Kind", value: (a) => a.kind }, { header: "Title", value: (a) => a.title }, { header: "Requested by", value: (a) => a.requestedBy },
      { header: "Status", value: (a) => a.status }, { header: "Requested", value: (a) => utc(a.createdAt) }, { header: "Expires", value: (a) => utc(a.expiresAt) },
      { header: "Decided by", value: (a) => (a.votes ?? []).map((v: Row) => v.by).join(", ") }],
    search: (a) => `${a.title} ${a.requestedBy} ${a.status}`,
  },
  /* ---------- phase 3c-1, group A (no step-up by default) ---------- */
  frameworks: {
    id: "frameworks", label: "Frameworks", module: "frameworks", stepUpDefault: false, list: "ws/data/frameworks", also: ["ws/data/controls"],
    rows: (b, more) => frameworkRows(b, more?.[0]),
    columns: [{ header: "Framework", value: (f) => f.id }, { header: "Name", value: (f) => f.name }, { header: "Full name", value: (f) => f.title }, { header: "Type", value: (f) => f.kind },
      { header: "Region", value: (f) => f.region }, { header: "Publisher", value: (f) => f.publisher }, { header: "Version", value: (f) => f.version }, { header: "Requirements", value: (f) => f.reqs },
      { header: "Readiness", value: (f) => f.ready }, { header: "Status", value: (f) => f.state }, { header: "Scope", value: (f) => f.scope }, { header: "Next audit", value: (f) => f.audit }],
    search: (f) => `${f.name} ${f.title} ${f.publisher} ${f.id} ${f.region}`,
    tab: (f, k) => f.kind === k,
    filters: { region: eq((f) => f.region) },
  },
  "framework-requirements": {
    id: "framework-requirements", label: "Framework requirements", module: "frameworks", stepUpDefault: false, list: "ws/data/frameworks", also: ["ws/data/controls"],
    rows: (b, more) => requirementRows(b, more?.[0]),
    columns: [{ header: "Framework", value: (r) => r.fwName }, { header: "Requirement", value: (r) => r.ref }, { header: "Title", value: (r) => r.title }, { header: "Group", value: (r) => r.groupName },
      { header: "Status", value: (r) => r.status }, { header: "Mapped controls", value: (r) => r.controls }, { header: "Not applicable reason", value: (r) => r.naReason }],
    search: (r) => `${r.ref} ${r.title} ${r.guidance}`,
    tab: (r, k) => r.status === k,
    filters: { fw: eq((r) => r.fw), group: eq((r) => r.group) },
  },
  "control-tests": {
    id: "control-tests", label: "Control tests", module: "controls", stepUpDefault: false, list: "ws/data/controls", rows: (b) => b?.tests ?? [],
    // the test's evidence items (employees' accounts, for automated tests) stay out
    columns: [{ header: "Test", value: (t) => t.id }, { header: "Name", value: (t) => t.name }, { header: "Source", value: (t) => t.source }, { header: "Supports controls", value: (t) => (t.controls ?? []).join(" ") },
      { header: "Cadence", value: (t) => t.cadence }, { header: "Result recorded", value: (t) => t.last }, { header: "Last evaluated", value: (t) => t.evaluated ?? "" }, { header: "Result", value: (t) => t.result }],
    search: (t) => `${t.id} ${t.name} ${t.source} ${(t.controls ?? []).join(" ")}`,
    tab: (t, k) => (k === "signoff" ? !!t.pending : testLabel(t.result) === k), // "signoff": a Pass waiting for a second person
    filters: { source: eq((t) => t.source) },
  },
  "controls-matrix": {
    id: "controls-matrix", label: "Cross-framework matrix", module: "controls", stepUpDefault: false, list: "ws/data/controls",
    rows: (b) => (b?.controls ?? []).filter((c: Row) => mapped(c)),
    columns: [{ header: "Control", value: (c) => c.id }, { header: "Title", value: (c) => c.title }, { header: "Domain", value: (c) => c.domain }, { header: "Status", value: (c) => c.status },
      { header: "Requirements by framework", value: mappings }],
    search: (c) => `${c.id} ${c.title} ${c.domain}`,
    tab: (c, k) => c.status === k,
    // the catalogues the matrix shows as columns ("iso27001,soc2"): a control that maps to none of them is not in the matrix
    filters: { fws: (c, want) => want.split(",").some((f) => ((c.map || {})[f.trim()] || []).length > 0) },
  },
  "ai-systems": {
    id: "ai-systems", label: "AI inventory", module: "ai", stepUpDefault: false, list: "ws/data/ai", rows: (b) => b?.systems ?? [],
    columns: [{ header: "ID", value: (a) => a.id }, { header: "System", value: (a) => a.name }, { header: "Model", value: (a) => a.model }, { header: "Provider", value: (a) => a.provider },
      { header: "Surface", value: (a) => a.surface }, { header: "Risk tier", value: (a) => a.tier }, { header: "EU AI Act", value: (a) => a.euClass || "Not classified" }, { header: "Guardrail", value: (a) => a.guardrail || "Controlled" },
      { header: "Status", value: (a) => a.status }, { header: "Owner", value: (a) => a.owner }, { header: "Impact assessment", value: (a) => a.fria?.status ?? "" }, { header: "Next review", value: (a) => a.nextReview ?? "" }],
    search: (a) => `${a.id} ${a.name} ${a.model} ${a.provider} ${a.owner} ${a.surface}`,
    tab: (a, k) => a.status === k,
    filters: { eu: eq((a) => a.euClass || "Not classified"), guard: eq((a) => a.guardrail || "Controlled") },
  },
  questionnaires: {
    id: "questionnaires", label: "Questionnaires", module: "questionnaires", stepUpDefault: false, list: "ws/data/questionnaires", rows: (b) => b?.questionnaires ?? [],
    columns: [{ header: "ID", value: (q) => q.qid ?? q.id ?? "" }, { header: "Questionnaire", value: (q) => q.name }, { header: "Progress", value: (q) => q.prog }, { header: "Progress (%)", value: (q) => qPct(q.prog) },
      { header: "Due", value: (q) => (q.status === "Complete" ? "" : q.due) }, { header: "Status", value: (q) => (q.status === "Complete" ? "Completed" : q.status) }],
    search: (q) => String(q.name ?? ""),
    tab: (q, k) => q.status === k,
  },
  answers: {
    id: "answers", label: "Answer library", module: "questionnaires", stepUpDefault: false, list: "ws/data/questionnaires", rows: (b) => b?.answers ?? [],
    columns: [{ header: "Question", value: (a) => a.q }, { header: "Answer", value: (a) => a.a }, { header: "Verified", value: (a) => (a.verified ? "Verified" : "Unverified") },
      { header: "Verified by", value: (a) => a.verifiedBy ?? "" }, { header: "Visible to", value: (a) => SHOWN_LABEL[(a.shown ?? "internal") as AnswerShown] }, { header: "Uses", value: (a) => a.uses }],
    search: (a) => `${a.q} ${a.a}`,
    tab: (a, k) => (k === "Verified" ? !!a.verified : k === "Unverified" ? !a.verified : k === "Confirm" ? a.shown === "confirm" && !a.pendingPublish : false),
  },
  /* The incidents the person sees (lib/incidents.ts seesIncident): no free text but the title, and nothing of the breach assessment. */
  incidents: {
    id: "incidents", label: "Incidents", module: "incidents", stepUpDefault: true, list: "ws/data/incidents", rows: (b) => b?.incidents ?? [],
    columns: [{ header: "ID", value: (x: IncidentRow) => x.id }, { header: "Title", value: (x) => x.title }, { header: "Status", value: (x) => x.status }, { header: "Severity", value: (x) => x.severity ?? "Not set" }, { header: "Type", value: (x) => x.type ?? "Not set" },
      { header: "Lead", value: (x) => x.lead ?? "" }, { header: "Restricted", value: (x) => (x.restricted ? "Yes" : "No") }, { header: "Personal data", value: (x) => PERSONAL_DATA_LABEL[x.personalData as PersonalData] ?? "" },
      { header: "Reported (UTC)", value: (x) => utc(x.reportedAt) }, { header: "Aware (UTC)", value: (x) => utc(x.awareAt) }, { header: "Next deadline (UTC)", value: (x) => utc(x.nextDueAt ?? "") }, { header: "Closed (UTC)", value: (x) => utc(x.closedAt ?? "") }, { header: "Outcome", value: (x) => x.outcomeKind ?? "" }],
    search: INCIDENT_SEARCH,
    tab: (x, k) => inTab(x, k, Date.now()),
    filters: { severity: eq((x) => x.severity), status: eq((x) => x.status), type: eq((x) => x.type), lead: eq((x) => x.lead) },
  },
  commitments: {
    id: "commitments", label: "Commitments", module: "commitments", stepUpDefault: false, list: "ws/data/commitments", rows: (b) => b?.commitments ?? [],
    columns: [{ header: "ID", value: (c) => c.id ?? "" }, { header: "Commitment", value: (c) => c.name }, { header: "Detail", value: (c) => c.detail }, { header: "Status", value: (c) => c.status },
      { header: "Reviewed by", value: (c) => c.reviewedBy ?? "" }],
    search: (c) => `${c.name} ${c.detail}`,
    filters: { status: eq((c) => c.status) },
  },
  audits: {
    id: "audits", label: "Audits", module: "audits", stepUpDefault: false, list: "ws/data/audits", rows: (b) => b?.audits ?? [],
    columns: [{ header: "ID", value: (a) => a.id }, { header: "Audit", value: (a) => a.name }, { header: "Framework", value: (a) => a.fw }, { header: "Auditor", value: (a) => a.auditor },
      { header: "Stage", value: (a) => a.stage }, { header: "Progress (%)", value: (a) => pct(a.progress) }, { header: "Open findings", value: openFindings }],
    search: (a) => `${a.name} ${a.fw} ${a.auditor}`,
    tab: (a, k) => a.stage === k,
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

/** Paging phase 2b: the filter's names only ("tab, search, sev"), for the audit entry of a refused export: never a value (a search may hold
 *  anything). */
export function filterNames(f: ExportFilter | null | undefined): string {
  const names: string[] = [];
  if (f?.tab && f.tab !== "All") names.push("tab");
  if (typeof f?.q === "string" && f.q.trim()) names.push("search");
  for (const [k, v] of Object.entries(f?.filters ?? {})) if (v && v !== "All" && v !== "all") names.push(k.slice(0, 40));
  return names.join(", ") || "none";
}

/* ---------- the step-up setting (phase 3c-1, owner decision D1 of phase 3) ---------- */
/** What can need a step-up: every table export, and the audit log's own exports (its file and evidence package, purpose export:auditlog). */
export interface StepUpItem { id: string; label: string; module: string; byDefault: boolean }
export const STEP_UP_AUDITLOG = "auditlog";
export const STEP_UP_ITEMS: readonly StepUpItem[] = [
  ...Object.values(EXPORT_DATASETS).map((ds) => ({ id: ds.id, label: ds.label, module: ds.module, byDefault: ds.stepUpDefault })),
  { id: STEP_UP_AUDITLOG, label: "Audit log export and evidence package", module: "auditlog", byDefault: true },
];
export const STEP_UP_IDS = STEP_UP_ITEMS.map((x) => x.id);
/** The exports that need a step-up when the company has not decided otherwise (the personal data and the workspace's own configuration). */
export const STEP_UP_DEFAULT: readonly string[] = STEP_UP_ITEMS.filter((x) => x.byDefault).map((x) => x.id);
/** The company's decisions as stored: export id → whether it needs a step-up. An export without a decision has its default. */
export type StepUpSettings = Record<string, boolean>;
const knownItem = (id: string) => STEP_UP_IDS.includes(id);
/** Whether this export needs a fresh step-up now. Deny by default: an unknown export needs one, and a missing or malformed decision is the default. */
export function needsStepUp(s: unknown, id: string): boolean {
  if (!knownItem(id)) return true;
  const v = s && typeof s === "object" && !Array.isArray(s) && Object.prototype.hasOwnProperty.call(s, id) ? (s as Record<string, unknown>)[id] : undefined;
  return typeof v === "boolean" ? v : STEP_UP_ITEMS.find((x) => x.id === id)!.byDefault;
}
/** The exports that need a step-up now, in the settings' order. */
export const stepUpListOf = (s: unknown): string[] => STEP_UP_IDS.filter((id) => needsStepUp(s, id));
/** A requested list, checked: known export ids only (the first unknown one is the reason it is refused). */
export function stepUpInput(v: unknown): { list: string[] } | { error: string } {
  if (!Array.isArray(v) || v.length > STEP_UP_IDS.length + 5 || v.some((x) => typeof x !== "string")) return { error: "Choose the exports that need a step-up." };
  const bad = (v as string[]).find((x) => !knownItem(x)); if (bad !== undefined) return { error: `Unknown export: ${bad.slice(0, 40)}.` };
  const want = new Set(v as string[]); return { list: STEP_UP_IDS.filter((id) => want.has(id)) };
}
/** What a change does: exports added to the list (stricter, at once) and taken off it (relaxing: a second company admin approves). */
export const stepUpChange = (from: string[], to: string[]) => ({ added: to.filter((x) => !from.includes(x)), removed: from.filter((x) => !to.includes(x)) });
export const stepUpLabels = (ids: string[]) => ids.map((id) => STEP_UP_ITEMS.find((x) => x.id === id)?.label ?? id).join(", ") || "none";
