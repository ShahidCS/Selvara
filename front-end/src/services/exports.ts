/* WS3: a table's Export, the company's export permissions and the step-up for sensitive exports, in the browser. The server decides
   everything in production (server/ws/exports.ts, server/stepup.ts): who may export, the step-up, which rows (from the list's own route) and
   the file; this file only asks it and saves the answer. The demonstration build mirrors the same rules with its in-browser data: the same
   datasets, filters and CSV rule (lib/exportDatasets.ts, lib/format.ts csvCell), the same permission (lib/exportPolicy.ts) kept for this browser
   tab, a second company admin persona to approve a widening, and a demonstration code in place of the authenticator app.
   Phase 3c-1: which exports need the step-up is the company's setting (lib/exportDatasets.ts needsStepUp), in both builds.
   Phase 3c-1c: an export holding a secret-looking value is refused and flagged for a company admin's review, in both builds (lib/exportFlags.ts;
   the demonstration keeps its flags and blocks for this browser tab). Paging phase 2b: an export too large for one file (more than 25,000
   rows or 4 MB) is refused with the reason (EXPORT_TOO_LARGE) and the refusal audited, in both builds; a file is never cut short. */
import { wsLog } from "@/lib/audit";
import { csvCell, downloadText } from "@/lib/format";
import {
  applyExportFilter, exportDataset, filterBlock, filterNames, filterText, needsStepUp, stepUpChange, stepUpInput, stepUpLabels, stepUpListOf, EXPORT_DATASETS, STEP_UP_ITEMS,
  type ExportFilter, type StepUpSettings,
} from "@/lib/exportDatasets";
import {
  EXPORT_MAX_BYTES, EXPORT_MAX_ROWS, EXPORT_MODULES, EXPORT_MODULE_IDS, EXPORT_TOO_LARGE, EXPORT_UNBLOCK_KIND, exportTooManyBytesMsg, exportTooManyRowsMsg, STEP_UP_FAILED_MSG, STEP_UP_NEEDED_MSG, STEP_UP_REQUIRED, STEP_UP_TTL_MS, baseRoleOf, canExportModule, exportChange, exportFileName, exportPurpose,
  exportRoleChoices, exportRolesInput, exportRolesOf, rolesText, defaultExportRoles, type ExportSettings,
} from "@/lib/exportPolicy";
import { DOCUMENT_PACKS, areasNeedStepUp, packAbout, packAreas, packBlock, packPage, packSecrets, scheduleHold, type DocumentAction, type PackArea, type PackFile, type PackRow, type ReportPack } from "@/lib/reportPacks";
import { REASON_MIN } from "@/lib/rules";
import { getActor, isSamePerson, SodError } from "@/lib/sod";
import {
  EXPORT_FLAGGED, FILTER_SECRET_MSG, FLAG_ADMIN_ONLY, FLAG_ALLOW_MS, FLAG_DECISIONS, OWN_FLAG, allowanceCovers, blockedFor, exportFilterKey, filterLooksSecret, findSecretCells, flagRefusal,
  locationsText, type ExportFlag, type FlagBlocks, type FlagDecision, type FlagLocation, type FlagStatus,
} from "@/lib/exportFlags";
import { secretKindOf } from "@/lib/secretPatterns";
import { notifyDemo } from "@/lib/demoNotices";
import { SCHED_PACKS } from "@/lib/trustData";
import roles from "@/data/roles.json";
import { appStore, bumpData, createStore } from "@/lib/store";
import { API_BASE, API_MODE, ApiError, apiFetch, netFetch, viaApi } from "@/services/http";
import { demoDecision } from "./identity";
import { assertDeciders } from "./deciders";
import { POLICY_WINDOW_NO_SECOND } from "@/lib/rulesWs";

/* eslint-disable @typescript-eslint/no-explicit-any */
export interface ExportAccess { datasets: Record<string, { allowed: boolean; sensitive: boolean }>; stepUp: { totp: boolean; passkey: boolean } }
/** What the signed-in person may export (production: from the server, once per session and company; reloaded after a settings change).
 *  `failed`: the person (key) whose last load failed; it is not asked again by itself (hotfix: a failing answer made every table ask again at
 *  once, each failure doubling the requests until the session hit the rate limit), only when the person, role or company changes or a
 *  settings change reloads it. Their tables show no Export button meanwhile; the server decides every export anyway. */
export const exportAccess = createStore<{ access: ExportAccess | null; key: string; loading: boolean; failed?: string }>({ access: null, key: "", loading: false });
/** Whether a table should ask for the export permissions of `key` now: not loaded for this key, not on the way, and not failed for it. */
export const exportAccessDue = (st: { key: string; loading: boolean; failed?: string }, key: string) => st.key !== key && !st.loading && st.failed !== key;
let accessInflight: { key: string; p: Promise<ExportAccess> } | null = null;

/* ---------- the demonstration build's state (this browser tab only) ---------- */
let demoSettings: ExportSettings = {};
let demoStepUp: StepUpSettings = {};
/** A request for a second company admin: a widening (`added` roles of a module), phase 3c-1, taking exports off the step-up list (`removed`),
 *  or, phase 3c-1c, lifting a block on exports with secret-looking values (`scope`, and the blocked `person`). */
export interface WidenRequest { id: string; kind: "widen" | "relax" | "unblock"; module: string; added: string[]; removed?: string[]; scope?: "person" | "company"; person?: string; requestedBy: string; at: number; reason: string; status: "Pending" | "Approved" | "Rejected" | "Withdrawn"; decidedBy?: string }
const demoRequests: WidenRequest[] = [];
/** Phase 3c-1c, demonstration: the flagged exports and the blocks (a person is their persona name here). */
const demoFlags: ExportFlag[] = [];
let demoBlocks: FlagBlocks = { company: null, people: {} };
const demoTokens = new Map<string, { purpose: string; exp: number }>();
/** The demonstration's step-up: the code shown on screen, as at its sign-in (demo accounts have no authenticator app). */
let demoCode: { code: string; purpose: string; exp: number } | null = null;
export function resetExportDemo() { demoSettings = {}; demoStepUp = {}; demoRequests.length = 0; demoTokens.clear(); demoCode = null; demoFlags.length = 0; demoBlocks = { company: null, people: {} }; }

function demoAccess(): ExportAccess {
  const role = appStore.get().role;
  return { datasets: Object.fromEntries(Object.values(EXPORT_DATASETS).map((ds) => [ds.id, { allowed: canExportModule(demoSettings, role, ds.module), sensitive: needsStepUp(demoStepUp, ds.id) }])), stepUp: { totp: true, passkey: false } };
}
/** Loads (or recomputes) what this person may export. */
export async function loadExportAccess(force = false): Promise<ExportAccess> {
  const s = appStore.get(); const key = `${s.role}|${s.company?.ref ?? ""}|${s.who ?? ""}`;
  return viaApi<ExportAccess>(() => { const a = demoAccess(); exportAccess.set({ access: a, key }); return a; }, async () => {
    const cur = exportAccess.get(); if (!force && cur.access && cur.key === key) return cur.access;
    if (!force && accessInflight?.key === key) return accessInflight.p; // the tables of one page share one request
    const p = (async () => {
      exportAccess.set({ loading: true });
      try { const a = await apiFetch<ExportAccess>("/ws/exports/access"); exportAccess.set({ access: a, key, loading: false, failed: undefined }); return a; }
      catch (e) { exportAccess.set({ loading: false, failed: key }); throw e; }
    })();
    accessInflight = { key, p }; p.then(() => undefined, () => undefined).finally(() => { if (accessInflight?.p === p) accessInflight = null; });
    return p;
  });
}

/* ---------- the step-up ---------- */
export interface StepUpOptions { totp: boolean; passkey: boolean; /** signed in with single sign-on: they may have no Selvara password */ sso?: boolean; /** and single sign-on does not stand in for it: only the password itself counts */ ownPassword?: boolean; /** the password is needed with a passkey too */ both?: boolean; challenge?: string; rpId?: string; allow?: string[]; /** demonstration only: the code to type */ demoCode?: string }
export function stepUpOptions(purpose: string): Promise<StepUpOptions> {
  return viaApi<StepUpOptions>(() => {
    const code = String(100000 + Math.floor(Math.random() * 900000)); demoCode = { code, purpose, exp: Date.now() + 2 * 60_000 };
    return { totp: true, passkey: false, demoCode: code };
  }, () => apiFetch<StepUpOptions>("/me/step-up/options", { method: "POST", body: JSON.stringify({ purpose }) }));
}
export type StepUpProof = { method: "totp"; password: string; code: string } | { method: "passkey"; password?: string; assertion: { id: string; authenticatorData: string; clientDataJSON: string; signature: string } };
/** Confirms it is the person; returns a token for this one action. */
export function confirmStepUp(purpose: string, proof: StepUpProof): Promise<string> {
  return viaApi<string>(() => {
    const c = demoCode; demoCode = null;
    if (proof.method !== "totp" || !c || c.purpose !== purpose || c.exp < Date.now() || proof.code.trim() !== c.code) throw new SodError("That code is not correct. Ask for a new one.");
    const token = `demo-${Math.random().toString(36).slice(2)}${Date.now().toString(36)}`; demoTokens.set(token, { purpose, exp: Date.now() + STEP_UP_TTL_MS });
    wsLog("auth.step_up.confirmed", `${purpose}: demonstration code; valid once for ${STEP_UP_TTL_MS / 60_000} minutes`, "Security");
    return token;
  }, async () => (await apiFetch<{ token: string }>("/me/step-up", { method: "POST", body: JSON.stringify({ purpose, ...proof }) })).token);
}
export const takeDemoToken = (token: string | undefined, purpose: string) => { if (!token) return false; const t = demoTokens.get(token); demoTokens.delete(token); return !!t && t.purpose === purpose && t.exp > Date.now(); };

/* ---------- the export ---------- */
/** `rows`: how many rows the file holds (null in production, where the server counted them). */
export interface ExportResult { fileName: string; rows: number | null }
/** Exports a table: the server builds the file (production), or the same rules run over `rows`, the rows the table holds (demonstration).
 *  `stepUp` is asked for a token when the export is sensitive; resolving null cancels. Throws ApiError or SodError with the reason. */
export async function exportTable(dataset: string, filter: ExportFilter, rows: readonly any[], stepUp: (purpose: string) => Promise<string | null>, mine: (r: any) => boolean = () => false, format: "csv" | "json" = "csv"): Promise<ExportResult | null> {
  const ds = exportDataset(dataset); if (!ds) throw new SodError("This table cannot be exported.");
  const purpose = exportPurpose(ds.id);
  if (!(API_MODE === "http" && API_BASE)) {
    if (!canExportModule(demoSettings, appStore.get().role, ds.module)) throw new SodError(`You don't have permission to export ${EXPORT_MODULES.find((m) => m.id === ds.module)?.label ?? ds.label}. A company admin decides who may export (Team & Rules › Export permissions).`);
    const bad = filterBlock(ds, filter); if (bad) throw new SodError(bad);
    if (filterLooksSecret(filter)) throw new SodError(FILTER_SECRET_MSG);
    let token: string | undefined;
    const sensitive = needsStepUp(demoStepUp, ds.id); // the company's step-up setting (phase 3c-1)
    if (sensitive) { const t = await stepUp(purpose); if (!t) return null; token = t; if (!takeDemoToken(token, purpose)) throw new SodError(STEP_UP_FAILED_MSG); }
    const out = applyExportFilter(ds, [...rows], filter, { mine });
    // paging phase 2b (owner decision 1 of phase 2): too large for one file is refused and audited, never cut (as the server does)
    const tooLarge = (why: string, msg: string): never => {
      wsLog("data.export.refused", `${ds.label}: ${why}, ${format.toUpperCase()}; filters: ${filterNames(filter)}${sensitive ? "; step-up confirmed" : ""}; no file made`, sensitive ? "Security" : "Data");
      throw new ApiError(400, msg, EXPORT_TOO_LARGE);
    };
    if (out.length > EXPORT_MAX_ROWS) tooLarge(`${out.length} of ${rows.length} rows match, more than ${EXPORT_MAX_ROWS} rows`, exportTooManyRowsMsg(out.length));
    const cells = out.map((r) => Object.fromEntries(ds.columns.map((c) => [c.header, c.value(r) ?? ""])));
    const fileName = exportFileName(appStore.get().company?.ref ?? "demo", ds.id, Date.now(), format);
    const csv = format === "json" ? JSON.stringify(cells, null, 2) : [ds.columns.map((c) => csvCell(c.header)).join(","), ...cells.map((r) => ds.columns.map((c) => csvCell(r[c.header])).join(","))].join("\r\n");
    const size = new TextEncoder().encode(csv).length;
    if (size > EXPORT_MAX_BYTES) tooLarge(`${out.length} rows, ${size} bytes, more than ${EXPORT_MAX_BYTES} bytes`, exportTooManyBytesMsg(size));
    // phase 3c-1c: a secret-looking value refuses the export and flags it for a company admin (as the server does)
    const found = findSecretCells(ds.columns, out, cells);
    const used = found.count ? demoFlagCheck(ds.id, ds.label, filter, found) : null;
    wsLog("data.exported", `${ds.label}: ${out.length} of ${rows.length} rows, ${format.toUpperCase()}; filters: ${filterText(filter)}; file ${fileName}${sensitive ? "; step-up confirmed" : ""}${used ? `; ${found.count} secret-looking value${found.count === 1 ? "" : "s"} included as allowed once (${used.id})` : ""}`, sensitive || used ? "Security" : "Data");
    if (!downloadText(fileName, csv, format === "json" ? "application/json;charset=utf-8" : "text/csv;charset=utf-8")) throw new SodError("Download is not available in this browser.");
    return { fileName, rows: out.length };
  }
  let token: string | undefined;
  for (let attempt = 0; attempt < 2; attempt++) {
    const res = await netFetch(`${API_BASE}/ws/exports/${encodeURIComponent(ds.id)}`, { method: "POST", credentials: "include", headers: { "Content-Type": "application/json", Accept: "text/csv, application/json" }, body: JSON.stringify({ filter, format, ...(token ? { stepUp: token } : {}) }) });
    if (res.ok) {
      const name = /filename="([^"]+)"/.exec(res.headers.get("content-disposition") ?? "")?.[1] ?? exportFileName("company", ds.id, Date.now());
      const blob = await res.blob(); const url = URL.createObjectURL(blob);
      const a = document.createElement("a"); a.href = url; a.download = name; a.rel = "noopener"; a.style.display = "none"; document.body.appendChild(a); a.click(); a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 30_000);
      return { fileName: name, rows: null };
    }
    let m = `${res.status} ${res.statusText}`; let code: string | undefined;
    try { const j = await res.json(); if (j && typeof j.error === "string") m = j.error; if (j && typeof j.code === "string") code = j.code; } catch { /* not JSON */ }
    if (code === STEP_UP_REQUIRED && attempt === 0) { const t = await stepUp(purpose); if (!t) return null; token = t; continue; }
    throw new ApiError(res.status, m, code);
  }
  throw new ApiError(403, STEP_UP_NEEDED_MSG, STEP_UP_REQUIRED);
}

/* ---------- phase 3c-1c: flagged exports (demonstration; the server decides in production, server/ws/exportFlags.ts) ---------- */
const ADMIN_PERSONAS = (roles as unknown as { ROLES: { id: string; person: string }[] }).ROLES.filter((r) => baseRoleOf(r.id) === "admin").map((r) => r.person);
const FLAGS_PAGE = "/ws/team/exports";
const values = (n: number) => `${n} secret-looking value${n === 1 ? "" : "s"}`;
const utcMin = (ms: number) => `${new Date(ms).toISOString().slice(0, 16).replace("T", " ")} UTC`;
const exportPageOf = (dataset: string) => { const pack = packPage(dataset); if (pack) return pack; const m = exportDataset(dataset)?.module ?? "work"; return `/ws/${m === "approvals" ? "team" : m}`; };
function sweepDemoFlags() {
  for (const f of demoFlags) if (f.status === "Allowed" && !(Number(f.allowedUntil) > Date.now())) { f.status = "Expired"; wsLog("export.secret.expired", `${f.id}: ${f.datasetLabel} for ${f.requesterName}, not used within 24 hours`, "Security", "System"); }
}
/** As the server's flagCheck: refused at once by a block, run under a live "Allow once" (returned, now Used), or refused for review. Throws the
 *  refusal (code EXPORT_FLAGGED). Never keeps a value. */
function demoFlagCheck(dataset: string, label: string, filter: ExportFilter, found: { count: number; locations: FlagLocation[] }): ExportFlag {
  sweepDemoFlags();
  const who = me().name; const blocked = blockedFor(demoBlocks, who); const key = exportFilterKey(filter);
  if (!blocked) {
    const allow = demoFlags.find((f) => allowanceCovers(f, who, dataset, key, found, Date.now()));
    if (allow) { allow.status = "Used"; allow.usedAt = Date.now(); wsLog("export.secret.used", `${allow.id}: ${label} by ${who}, with ${values(found.count)} as allowed once by ${allow.decidedBy ?? "a company admin"}`, "Security"); bumpData(); return allow; }
  }
  const id = `EXF-${String(demoFlags.length + 1).padStart(3, "0")}`; const status: FlagStatus = blocked === "company" ? "Blocked-company" : blocked === "person" ? "Blocked-person" : "Pending";
  demoFlags.push({ id, requesterId: who, requesterName: who, dataset, datasetLabel: label, filter: { ...filter }, filterKey: key, count: found.count, locations: found.locations, createdAt: Date.now(), status });
  const where = locationsText(found.locations, found.count);
  wsLog("export.secret.flagged", `${id}: ${label} by ${who}; ${values(found.count)} in ${where}; filters: ${filterText(filter)}; ${blocked ? `refused at once (${blocked === "company" ? "blocked for the whole company" : "blocked for this person"})` : "refused, waiting for a company admin's review"}`, "Security");
  const text = blocked
    ? `${who}'s ${label} export was refused at once (${id}): ${values(found.count)} in ${where}. Exports with secret-looking values are blocked ${blocked === "company" ? "for the whole company" : "for this person"}; no decision is needed.`
    : `Review ${id}: ${who}'s ${label} export was refused, ${values(found.count)} in ${where}. Allow it once, refuse it or block.`;
  for (const a of ADMIN_PERSONAS) if (!isSamePerson(a, who)) notifyDemo(a, text, FLAGS_PAGE);
  bumpData();
  throw new ApiError(403, flagRefusal(found.count, found.locations, blocked), EXPORT_FLAGGED);
}
/** Demonstration: the flagged exports a company admin persona may decide now (My Work; never their own). */
export function demoFlagTasks(role: string): { id: string; title: string; detail: string }[] {
  if (API_MODE === "http" && API_BASE) return [];
  if (baseRoleOf(role) !== "admin") return [];
  const who = (roles as unknown as { ROLES: { id: string; person: string }[] }).ROLES.find((r) => r.id === role)?.person ?? "";
  return demoFlags.filter((f) => f.status === "Pending" && !isSamePerson(f.requesterName, who)).map((f) => ({ id: f.id, title: `Review flagged export ${f.id}: ${f.datasetLabel}`, detail: `${values(f.count)}; requested by ${f.requesterName}` }));
}

/** A flagged export as Team & Rules › Export permissions lists it (no values). */
export interface FlagRow { id: string; requestedBy: string; mine: boolean; dataset: string; datasetLabel: string; filters: string; count: number; locations: FlagLocation[]; createdAt: number; status: FlagStatus; decidedBy: string | null; decidedAt: number | null; note: string | null; allowedUntil: number | null; usedAt: number | null }
export interface BlockedPerson { id: string; name: string; by: string; at: number; note: string | null; self: boolean; liftPending: boolean }
export interface FlagBlocksView { company: { by: string; at: number; note: string | null; liftPending: boolean } | null; people: BlockedPerson[] }
const pendingUnblock = (subject: string) => demoRequests.some((x) => x.kind === "unblock" && x.status === "Pending" && (x.scope === "company" ? "company" : `person:${x.person}`) === subject);
const demoFlagView = (): { flags: FlagRow[]; blocks: FlagBlocksView } => {
  sweepDemoFlags(); const who = me().name;
  if (me().base !== "admin") return { flags: [], blocks: { company: null, people: [] } }; // as the server: company admins only
  return {
    flags: demoFlags.slice().reverse().map((f) => ({ id: f.id, requestedBy: f.requesterName, mine: isSamePerson(f.requesterName, who), dataset: f.dataset, datasetLabel: f.datasetLabel, filters: filterText(f.filter), count: f.count, locations: f.locations.slice(0, 50),
      createdAt: f.createdAt, status: f.status, decidedBy: f.decidedBy ?? null, decidedAt: f.decidedAt ?? null, note: f.note ?? null, allowedUntil: f.allowedUntil ?? null, usedAt: f.usedAt ?? null })),
    blocks: {
      company: demoBlocks.company ? { by: demoBlocks.company.by, at: demoBlocks.company.at, note: demoBlocks.company.note ?? null, liftPending: pendingUnblock("company") } : null,
      people: Object.entries(demoBlocks.people).map(([id, x]) => ({ id, name: x.name, by: x.by, at: x.at, note: x.note ?? null, self: isSamePerson(id, who), liftPending: pendingUnblock(`person:${id}`) })),
    },
  };
};
/** Production: once the server has answered a change, what this person may export and every screen that shows the settings are read again. */
async function changed<T>(sent: Promise<T>): Promise<T> {
  const out = await sent; await loadExportAccess(true).catch(() => undefined); bumpData(); return out;
}
/** A company admin decides a flagged export (never their own): allow once, refuse, block this person, block for the whole company. */
export function decideFlag(id: string, decision: FlagDecision, note = ""): Promise<{ id: string; status: FlagStatus }> {
  return viaApi(() => {
    const a = me(); if (a.base !== "admin") throw new SodError(FLAG_ADMIN_ONLY);
    const n = note.trim().slice(0, 300); if (n && secretKindOf(n)) throw new SodError("The note looks like a secret. Remove it, then decide again.");
    sweepDemoFlags();
    const f = demoFlags.find((x) => x.id === id); if (!f) throw new SodError("Flagged export not found.");
    if (isSamePerson(f.requesterName, a.name)) throw new SodError(OWN_FLAG);
    if (f.status !== "Pending") throw new SodError(`This flagged export is ${f.status.toLowerCase()}: it was decided already.`);
    const D = FLAG_DECISIONS[decision]; const now = Date.now();
    Object.assign(f, { status: D.status, decidedBy: a.name, decidedById: a.name, decidedAt: now }, n ? { note: n } : {}, decision === "allow" ? { allowedUntil: now + FLAG_ALLOW_MS } : {});
    const block = { by: a.name, byId: a.name, at: now, flagId: f.id, ...(n ? { note: n } : {}) };
    if (decision === "block-company" && !demoBlocks.company) demoBlocks = { ...demoBlocks, company: block };
    if (decision === "block-person" && !demoBlocks.people[f.requesterName]) demoBlocks = { ...demoBlocks, people: { ...demoBlocks.people, [f.requesterName]: { ...block, name: f.requesterName } } };
    const what = decision === "allow" ? `allowed once until ${utcMin(now + FLAG_ALLOW_MS)}` : decision === "refuse" ? "refused"
      : decision === "block-person" ? `refused; ${f.requesterName}'s exports with secret-looking values are blocked` : "refused; exports with secret-looking values are blocked for the whole company";
    wsLog(D.action, `${f.id}: ${f.datasetLabel} by ${f.requesterName}, ${what}; decided by ${a.name}${n ? `; note: ${n}` : ""}`, "Security");
    notifyDemo(f.requesterName, decision === "allow" ? `${a.name} allowed your ${f.datasetLabel} export once (${f.id}). Run the same export with the same filters before ${utcMin(now + FLAG_ALLOW_MS)}; it will include the values as they are.`
      : decision === "refuse" ? `${a.name} refused your ${f.datasetLabel} export (${f.id}): it held secret-looking values. Remove them from the records, then export again.`
      : decision === "block-person" ? `${a.name} refused your ${f.datasetLabel} export (${f.id}) and blocked your exports that hold secret-looking values: such exports are now refused at once. Your other exports still work.`
      : `${a.name} refused your ${f.datasetLabel} export (${f.id}) and blocked exports with secret-looking values for the whole company: such exports are now refused at once.`, exportPageOf(f.dataset));
    bumpData();
    return { id: f.id, status: f.status };
  }, () => changed(apiFetch<{ id: string; status: FlagStatus }>(`/ws/export-flags/${encodeURIComponent(id)}/${decision}`, { method: "POST", body: JSON.stringify({ note }) })));
}
/** Asks a second company admin to lift a block (one person's, by member id, or the company's). */
export function liftFlagBlock(scope: "person" | "company", userId: string | null, reason: string): Promise<{ pending: string }> {
  return viaApi(() => {
    const a = me(); if (a.base !== "admin") throw new SodError(FLAG_ADMIN_ONLY);
    if (scope === "person" && isSamePerson(userId, a.name)) throw new SodError("You cannot ask to lift a block on your own exports: another company admin asks, and a third approves.");
    if (reason.trim().length < REASON_MIN) throw new SodError(`Give a reason of at least ${REASON_MIN} characters.`);
    if (scope === "company" ? !demoBlocks.company : !userId || !demoBlocks.people[userId]) throw new SodError("There is no such block.");
    assertDeciders(["admin"], [scope === "person" ? userId : null].filter(Boolean), POLICY_WINDOW_NO_SECOND);
    if (pendingUnblock(scope === "company" ? "company" : `person:${userId}`)) throw new SodError("A request to lift this block is already waiting.");
    const pending = `EXU-${String(demoRequests.length + 1).padStart(3, "0")}`;
    demoRequests.push({ id: pending, kind: "unblock", module: "team", added: [], scope, ...(scope === "person" ? { person: userId! } : {}), requestedBy: a.name, at: Date.now(), reason: reason.trim(), status: "Pending" });
    wsLog(`approval.${EXPORT_UNBLOCK_KIND}.requested`, `${unblockTitle(scope, userId)} (${pending})`, "Approval");
    bumpData();
    return { pending };
  }, () => changed(apiFetch<{ pending: string }>("/ws/export-flags/unblock", { method: "POST", body: JSON.stringify({ scope, userId, reason }) })));
}
const unblockTitle = (scope: "person" | "company" | undefined, person: string | null | undefined) => (scope === "company" ? "Lift the company-wide block on exports with secret-looking values" : `Lift the block on ${person}'s exports with secret-looking values`);

/* ---------- export permissions (Team & Rules) ---------- */
export interface ExportModuleRow { id: string; label: string; roles: string[]; choices: string[]; defaults: string[]; /** who else may export part of it, in words (the lead auditor's engagement report) */ note?: string }
/** `kind`: a widening of who may export, (phase 3c-1) taking exports off the step-up list, or (phase 3c-1c) lifting a block. */
export interface ExportRequestRow { id: string; kind: "widen" | "relax" | "unblock"; title: string; requestedBy: string; status: string; createdAt: number; mine: boolean; block: string | null; module: string }
/** Phase 3c-1: an export and whether it needs a step-up now. */
export interface StepUpRow { id: string; label: string; module: string; moduleLabel: string; on: boolean; byDefault: boolean }
export interface ExportSettingsView { modules: ExportModuleRow[]; stepUp: StepUpRow[]; requests: ExportRequestRow[]; /** phase 3c-1c */ flags: FlagRow[]; blocks: FlagBlocksView }
const me = () => getActor();
const demoView = (): ExportSettingsView => ({
  modules: EXPORT_MODULES.map((m) => ({ id: m.id, label: m.label, roles: exportRolesOf(demoSettings, m.id), choices: exportRoleChoices(m.id), defaults: exportRolesOf({ [m.id]: [...defaultExportRoles(m.id)] }, m.id) })),
  stepUp: STEP_UP_ITEMS.map((x) => ({ id: x.id, label: x.label, module: x.module, moduleLabel: EXPORT_MODULES.find((m) => m.id === x.module)?.label ?? x.module, on: needsStepUp(demoStepUp, x.id), byDefault: x.byDefault })),
  requests: demoRequests.slice().reverse().map((x) => ({ id: x.id, kind: x.kind, title: x.kind === "unblock" ? unblockTitle(x.scope, x.person) : x.kind === "relax" ? `No step-up for ${stepUpLabels(x.removed ?? [])}` : `Let ${rolesText(x.added)} export ${EXPORT_MODULES.find((m) => m.id === x.module)?.label}`, requestedBy: x.requestedBy, status: x.status, createdAt: x.at, module: x.module,
    mine: x.requestedBy === me().name, block: x.requestedBy === me().name ? "You asked for this: another company admin decides." : me().base !== "admin" ? "Only a company admin decides." : x.kind === "unblock" && isSamePerson(x.person, me().name) ? "This block is on your own exports: another company admin decides." : null })),
  ...demoFlagView(),
});
export function getExportSettings(): Promise<ExportSettingsView> {
  return viaApi<ExportSettingsView>(demoView, async () => {
    const x = await apiFetch<{ modules: ExportModuleRow[]; stepUp: StepUpRow[]; requests: { id: string; kind: string; title: string; requestedBy: string; requestedById: string; status: string; createdAt: number; subject?: string; forbid: string[]; approvals: { by: string }[] }[]; flags?: FlagRow[]; blocks?: FlagBlocksView }>("/ws/export-settings");
    const who = appStore.get().who;
    return { modules: x.modules, stepUp: x.stepUp ?? [], requests: x.requests.map((r) => ({ id: r.id, kind: r.kind === "export.stepup.relax" ? "relax" as const : r.kind === EXPORT_UNBLOCK_KIND ? "unblock" as const : "widen" as const, title: r.title, requestedBy: r.requestedBy, status: r.status, createdAt: r.createdAt, module: String(r.subject ?? ""), mine: r.requestedBy === who,
      block: r.requestedBy === who ? "You asked for this: another company admin decides." : r.forbid?.includes(who ?? "") ? "This block is on your own exports: another company admin decides." : null })),
      flags: x.flags ?? [], blocks: x.blocks ?? { company: null, people: [] } };
  });
}
/** Saves a module's list: a narrowing applies at once, a widening becomes a request for a second company admin (`pending`). `held`: the report
 *  schedules a narrowing holds, because the person who set each up may no longer export its data. */
export function setExportRoles(module: string, roles: string[], reason = ""): Promise<{ roles: string[]; pending: string | null; held: string[] }> {
  return viaApi(() => {
    const a = me(); if (a.base !== "admin") throw new SodError("Only a company admin can change who may export.");
    if (!EXPORT_MODULE_IDS.includes(module)) throw new SodError("Unknown module.");
    const want = exportRolesInput(roles, module)!; const from = exportRolesOf(demoSettings, module); const { added, removed } = exportChange(from, want);
    if (!added.length && !removed.length) throw new SodError("Nothing changed.");
    if (added.length) assertDeciders(["admin"], [], POLICY_WINDOW_NO_SECOND); // before anything is written
    let now = from; let held: string[] = [];
    if (removed.length) {
      const heldNow = () => SCHED_PACKS.filter((p) => p.by && p.byRole && demoScheduleHold(p.name, { name: p.by, role: p.byRole })).map((p) => p.name); const before = heldNow();
      now = from.filter((x) => !removed.includes(x)); demoSettings = { ...demoSettings, [module]: now }; held = heldNow().filter((x) => !before.includes(x));
      wsLog("export.permission.narrowed", `${EXPORT_MODULES.find((m) => m.id === module)?.label}: ${rolesText(from)} → ${rolesText(now)} by ${a.name}${held.length ? `; report schedules held: ${held.join(", ")}` : ""}`, "Security");
    }
    let pending: string | null = null;
    if (added.length) {
      if (reason.trim().length < REASON_MIN) throw new SodError(`Give a reason of at least ${REASON_MIN} characters.`);
      if (demoRequests.some((x) => x.module === module && x.status === "Pending")) throw new SodError("A request to widen who may export this is already waiting.");
      pending = `EXW-${String(demoRequests.length + 1).padStart(3, "0")}`;
      demoRequests.push({ id: pending, kind: "widen", module, added, requestedBy: a.name, at: Date.now(), reason: reason.trim(), status: "Pending" });
      wsLog("approval.export.permission.widen.requested", `Let ${rolesText(added)} export ${EXPORT_MODULES.find((m) => m.id === module)?.label} (${pending})`, "Approval");
    }
    bumpData(); void loadExportAccess(true);
    return { roles: now, pending, held };
  }, () => changed(apiFetch<{ roles: string[]; pending: string | null; held: string[] }>("/ws/export-settings", { method: "POST", body: JSON.stringify({ module, roles, reason }) })));
}
/** A second company admin approves or rejects a widening (with a reason); the requester may withdraw it. */
export function decideExportRequest(id: string, decision: "approve" | "reject" | "withdraw", reason = ""): Promise<unknown> {
  return viaApi<unknown>(() => {
    const a = me(); const x = demoRequests.find((r) => r.id === id); if (!x || x.status !== "Pending") throw new SodError("This request is no longer pending.");
    const kind = x.kind === "unblock" ? EXPORT_UNBLOCK_KIND : x.kind === "relax" ? "export.stepup.relax" : "export.permission.widen";
    if (decision === "withdraw") { if (x.requestedBy !== a.name) throw new SodError("Only the requester can withdraw a request."); x.status = "Withdrawn"; wsLog(`approval.${kind}.withdrawn`, x.id, "Approval"); bumpData(); return true; }
    if (a.base !== "admin") throw new SodError("Only a company admin decides.");
    if (x.requestedBy === a.name) throw new SodError("Segregation of duties: you cannot approve your own request.");
    if (x.kind === "unblock" && isSamePerson(x.person, a.name)) throw new SodError("Segregation of duties: you cannot decide a request about your own exports.");
    if (reason.trim().length < REASON_MIN) throw new SodError(`Give a reason of at least ${REASON_MIN} characters.`);
    return demoDecision({ id, kind }, decision === "approve", null, reason, () => {
    x.status = decision === "approve" ? "Approved" : "Rejected"; x.decidedBy = a.name;
    if (decision === "approve" && x.kind === "unblock") {
      const people = Object.fromEntries(Object.entries(demoBlocks.people).filter(([id]) => x.scope === "company" || id !== x.person));
      demoBlocks = { company: x.scope === "company" ? null : demoBlocks.company, people };
      wsLog("export.secret.unblocked", `Exports with secret-looking values no longer blocked for ${x.scope === "company" ? "the whole company" : x.person}; requested by ${x.requestedBy}, approved by ${a.name} (${x.id})`, "Security");
      if (x.scope === "person" && x.person) notifyDemo(x.person, `Your exports are no longer blocked when they hold secret-looking values: such an export goes to a company admin's review again (lifted by ${a.name}).`, null);
    } else if (decision === "approve" && x.kind === "relax") {
      const from = stepUpListOf(demoStepUp); const off = (x.removed ?? []).filter((id) => from.includes(id));
      demoStepUp = { ...demoStepUp, ...Object.fromEntries(off.map((id) => [id, false])) };
      wsLog("export.stepup.relaxed", `No step-up for ${stepUpLabels(off)}; requested by ${x.requestedBy}, approved by ${a.name} (${x.id})`, "Security");
    } else if (decision === "approve") {
      const from = exportRolesOf(demoSettings, x.module); const to = exportRolesOf({ [x.module]: [...from, ...x.added] }, x.module); demoSettings = { ...demoSettings, [x.module]: to };
      wsLog("export.permission.widened", `${EXPORT_MODULES.find((m) => m.id === x.module)?.label}: ${rolesText(from)} → ${rolesText(to)}; requested by ${x.requestedBy}, approved by ${a.name} (${x.id})`, "Security");
    } else wsLog(`approval.${kind}.rejected`, `${x.id}; reason: ${reason.trim()}`, "Approval");
    bumpData(); void loadExportAccess(true); return true;
    });
  }, () => changed(apiFetch<unknown>(`/ws/four-eyes/${encodeURIComponent(id)}/${decision}`, { method: "POST", body: JSON.stringify({ reason }) })));
}
/** Phase 3c-1: which exports need a step-up (the whole list wanted). Adding applies at once; taking one off becomes a request for a second
 *  company admin (`pending`). */
export function setStepUpList(datasets: string[], reason = ""): Promise<{ stepUp: string[]; pending: string | null }> {
  return viaApi(() => {
    const a = me(); if (a.base !== "admin") throw new SodError("Only a company admin can change which exports need a step-up.");
    const want = stepUpInput(datasets); if ("error" in want) throw new SodError(want.error);
    const from = stepUpListOf(demoStepUp); const { added, removed } = stepUpChange(from, want.list);
    if (!added.length && !removed.length) throw new SodError("Nothing changed.");
    if (removed.length) {
      if (reason.trim().length < REASON_MIN) throw new SodError(`Give a reason of at least ${REASON_MIN} characters.`);
      assertDeciders(["admin"], [], POLICY_WINDOW_NO_SECOND);
      if (demoRequests.some((x) => x.kind === "relax" && x.status === "Pending")) throw new SodError("A request to take exports off the step-up list is already waiting.");
    }
    let now = from;
    if (added.length) {
      demoStepUp = { ...demoStepUp, ...Object.fromEntries(added.map((id) => [id, true])) }; now = stepUpListOf(demoStepUp);
      wsLog("export.stepup.tightened", `Step-up now needed for ${stepUpLabels(added)} by ${a.name}`, "Security");
    }
    let pending: string | null = null;
    if (removed.length) {
      pending = `EXR-${String(demoRequests.length + 1).padStart(3, "0")}`;
      demoRequests.push({ id: pending, kind: "relax", module: "team", added: [], removed, requestedBy: a.name, at: Date.now(), reason: reason.trim(), status: "Pending" });
      wsLog("approval.export.stepup.relax.requested", `No step-up for ${stepUpLabels(removed)} (${pending})`, "Approval");
    }
    bumpData(); void loadExportAccess(true);
    return { stepUp: now, pending };
  }, () => changed(apiFetch<{ stepUp: string[]; pending: string | null }>("/ws/export-settings/step-up", { method: "POST", body: JSON.stringify({ datasets, reason }) })));
}
export const isDemoAdmin = () => baseRoleOf(appStore.get().role) === "admin";
/** The demonstration build's export gate for the audit log's own exports (as server/ws/exportSettings.ts exportGate): the company's export
 *  permission, then, when the company's step-up setting says so for `item`, a step-up token for exactly this export. Throws the same refusals
 *  the server sends. `item` null: a document that never needs one. */
export function demoExportGate(mod: string, item: string | null, token?: string) {
  const purpose = item !== null && needsStepUp(demoStepUp, item) ? exportPurpose(item) : null;
  if (!canExportModule(demoSettings, appStore.get().role, mod)) throw new SodError(`You don't have permission to export ${EXPORT_MODULES.find((m) => m.id === mod)?.label ?? mod}. A company admin decides who may export (Team & Rules › Export permissions).`);
  if (purpose && !takeDemoToken(token, purpose)) throw new ApiError(403, token ? STEP_UP_FAILED_MSG : STEP_UP_NEEDED_MSG, STEP_UP_REQUIRED);
}

/* ---------- reports (packs, their schedules, the board pack, the engagement report): the demonstration's mirror of server/ws/packs.ts ---------- */
export interface DemoPass { areas: PackArea[]; left: PackArea[]; stepUp: boolean }
/** Demonstration: why this persona may not have a report now, or null. */
export const demoPackBlock = (pack: ReportPack): string | null => packBlock(pack, demoSettings, appStore.get().role);
/** Demonstration: why a schedule set up by this person (persona name and role) is held now, or null. */
export const demoScheduleHold = (name: string, saver: { name: string; role: string }): string | null => scheduleHold(name, saver, saver.name, demoSettings);
/** Demonstration: a report's permission and confirmation, as the server's packCheck. Throws the same refusals. */
export function demoPackCheck(pack: ReportPack, token?: string, partial = false): DemoPass {
  const role = appStore.get().role; const bad = partial ? null : demoPackBlock(pack); if (bad) throw new SodError(bad);
  const { may, not } = packAreas(pack, demoSettings, role); const stepUp = areasNeedStepUp(may, demoStepUp);
  if (stepUp && !takeDemoToken(token, exportPurpose(pack.id))) throw new ApiError(403, token ? STEP_UP_FAILED_MSG : STEP_UP_NEEDED_MSG, STEP_UP_REQUIRED);
  return { areas: may, left: not, stepUp };
}
/** Demonstration: the check for secret-looking values, as the server's packDone. Returns what the audit entry says, or throws the refusal. */
export function demoPackDone(pack: ReportPack, pass: DemoPass, rows: readonly PackRow[], filter: ExportFilter = {}, rest?: string): { about: string; security: boolean } {
  const found = packSecrets(rows, { label: pack.label, rest }); const used = found.count ? demoFlagCheck(pack.id, pack.label, filter, found) : null;
  return { about: packAbout(rows.length, pass, used ? { count: found.count, id: used.id } : null), security: pass.stepUp || !!used };
}
/** A document of Controls or Frameworks (lib/reportPacks.ts DOCUMENT_PACKS): the server checks it, builds it and records it (POST ws/exports);
 *  `demo` builds the demonstration's file from its own data, after the same checks. */
export function exportDocument(action: DocumentAction, body: Record<string, unknown>, demo: () => { file: PackFile; target: string; filter?: ExportFilter }, stepUp?: string): Promise<Pick<PackFile, "fileName" | "type" | "content">> {
  return viaApi(() => {
    const pack = DOCUMENT_PACKS[action]; const pass = demoPackCheck(pack, stepUp); const { file, target, filter } = demo();
    const done = demoPackDone(pack, pass, file.rows, filter, file.rest); wsLog(action, `${target}; ${done.about}`, done.security ? "Security" : "Control");
    return file;
  }, () => apiFetch<PackFile>("/ws/exports", { method: "POST", body: JSON.stringify({ ...body, action, ...(stepUp ? { stepUp } : {}) }) }));
}
