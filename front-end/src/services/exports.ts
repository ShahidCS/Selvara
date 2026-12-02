/* WS3: a table's Export, the company's export permissions and the step-up for sensitive exports, in the browser. The server decides
   everything in production (server/ws/exports.ts, server/stepup.ts): who may export, the step-up, which rows (from the list's own route) and
   the file; this file only asks it and saves the answer. The demonstration build mirrors the same rules with its in-browser data: the same
   datasets, filters and CSV rule (lib/exportDatasets.ts, lib/format.ts csvCell), the same permission (lib/exportPolicy.ts) kept for this browser
   tab, a second company admin persona to approve a widening, and a demonstration code in place of the authenticator app.
   Phase 3c-1: which exports need the step-up is the company's setting (lib/exportDatasets.ts needsStepUp), in both builds. */
import { wsLog } from "@/lib/audit";
import { csvCell, downloadText } from "@/lib/format";
import {
  applyExportFilter, exportDataset, filterBlock, filterText, needsStepUp, stepUpChange, stepUpInput, stepUpLabels, stepUpListOf, EXPORT_DATASETS, STEP_UP_ITEMS,
  type ExportFilter, type StepUpSettings,
} from "@/lib/exportDatasets";
import {
  EXPORT_MODULES, EXPORT_MODULE_IDS, STEP_UP_FAILED_MSG, STEP_UP_NEEDED_MSG, STEP_UP_REQUIRED, STEP_UP_TTL_MS, baseRoleOf, canExportModule, exportChange, exportFileName, exportPurpose,
  exportRoleChoices, exportRolesInput, exportRolesOf, rolesText, DEFAULT_EXPORT_ROLES, type ExportSettings,
} from "@/lib/exportPolicy";
import { REASON_MIN } from "@/lib/rules";
import { getActor, SodError } from "@/lib/sod";
import { appStore, bumpData, createStore } from "@/lib/store";
import { API_BASE, API_MODE, ApiError, apiFetch, netFetch, viaApi } from "@/services/http";

/* eslint-disable @typescript-eslint/no-explicit-any */
export interface ExportAccess { datasets: Record<string, { allowed: boolean; sensitive: boolean }>; stepUp: { totp: boolean; passkey: boolean } }
/** What the signed-in person may export (production: from the server, once per session and company; reloaded after a settings change). */
export const exportAccess = createStore<{ access: ExportAccess | null; key: string; loading: boolean }>({ access: null, key: "", loading: false });

/* ---------- the demonstration build's state (this browser tab only) ---------- */
let demoSettings: ExportSettings = {};
let demoStepUp: StepUpSettings = {};
/** A request for a second company admin: a widening (`added` roles of a module) or, phase 3c-1, taking exports off the step-up list (`removed`). */
export interface WidenRequest { id: string; kind: "widen" | "relax"; module: string; added: string[]; removed?: string[]; requestedBy: string; at: number; reason: string; status: "Pending" | "Approved" | "Rejected" | "Withdrawn"; decidedBy?: string }
const demoRequests: WidenRequest[] = [];
const demoTokens = new Map<string, { purpose: string; exp: number }>();
/** The demonstration's step-up: the code shown on screen, as at its sign-in (demo accounts have no authenticator app). */
let demoCode: { code: string; purpose: string; exp: number } | null = null;
export function resetExportDemo() { demoSettings = {}; demoStepUp = {}; demoRequests.length = 0; demoTokens.clear(); demoCode = null; }

function demoAccess(): ExportAccess {
  const role = appStore.get().role;
  return { datasets: Object.fromEntries(Object.values(EXPORT_DATASETS).map((ds) => [ds.id, { allowed: canExportModule(demoSettings, role, ds.module), sensitive: needsStepUp(demoStepUp, ds.id) }])), stepUp: { totp: true, passkey: false } };
}
/** Loads (or recomputes) what this person may export. */
export async function loadExportAccess(force = false): Promise<ExportAccess> {
  const s = appStore.get(); const key = `${s.role}|${s.company?.ref ?? ""}|${s.who ?? ""}`;
  return viaApi<ExportAccess>(() => { const a = demoAccess(); exportAccess.set({ access: a, key }); return a; }, async () => {
    const cur = exportAccess.get(); if (!force && cur.access && cur.key === key) return cur.access;
    exportAccess.set({ loading: true });
    try { const a = await apiFetch<ExportAccess>("/ws/exports/access"); exportAccess.set({ access: a, key, loading: false }); return a; }
    catch (e) { exportAccess.set({ loading: false }); throw e; }
  });
}

/* ---------- the step-up ---------- */
export interface StepUpOptions { totp: boolean; passkey: boolean; challenge?: string; rpId?: string; allow?: string[]; /** demonstration only: the code to type */ demoCode?: string }
export function stepUpOptions(purpose: string): Promise<StepUpOptions> {
  return viaApi<StepUpOptions>(() => {
    const code = String(100000 + Math.floor(Math.random() * 900000)); demoCode = { code, purpose, exp: Date.now() + 2 * 60_000 };
    return { totp: true, passkey: false, demoCode: code };
  }, () => apiFetch<StepUpOptions>("/me/step-up/options", { method: "POST", body: JSON.stringify({ purpose }) }));
}
export type StepUpProof = { method: "totp"; password: string; code: string } | { method: "passkey"; assertion: { id: string; authenticatorData: string; clientDataJSON: string; signature: string } };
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
export interface ExportResult { fileName: string; rows: number | null }
/** Exports a table: the server builds the file (production), or the same rules run over `rows`, the rows the table holds (demonstration).
 *  `stepUp` is asked for a token when the export is sensitive; resolving null cancels. Throws ApiError or SodError with the reason. */
export async function exportTable(dataset: string, filter: ExportFilter, rows: readonly any[], stepUp: (purpose: string) => Promise<string | null>, mine: (r: any) => boolean = () => false, format: "csv" | "json" = "csv"): Promise<ExportResult | null> {
  const ds = exportDataset(dataset); if (!ds) throw new SodError("This table cannot be exported.");
  const purpose = exportPurpose(ds.id);
  if (!(API_MODE === "http" && API_BASE)) {
    if (!canExportModule(demoSettings, appStore.get().role, ds.module)) throw new SodError(`You don't have permission to export ${EXPORT_MODULES.find((m) => m.id === ds.module)?.label ?? ds.label}. A company admin decides who may export (Team & Rules › Export permissions).`);
    const bad = filterBlock(ds, filter); if (bad) throw new SodError(bad);
    let token: string | undefined;
    const sensitive = needsStepUp(demoStepUp, ds.id); // the company's step-up setting (phase 3c-1)
    if (sensitive) { const t = await stepUp(purpose); if (!t) return null; token = t; if (!takeDemoToken(token, purpose)) throw new SodError(STEP_UP_FAILED_MSG); }
    const out = applyExportFilter(ds, [...rows], filter, { mine });
    const fileName = exportFileName(appStore.get().company?.ref ?? "demo", ds.id, Date.now(), format);
    const csv = format === "json" ? JSON.stringify(out.map((r) => Object.fromEntries(ds.columns.map((c) => [c.header, c.value(r) ?? ""]))), null, 2) : [ds.columns.map((c) => csvCell(c.header)).join(","), ...out.map((r) => ds.columns.map((c) => csvCell(c.value(r))).join(","))].join("\r\n");
    wsLog("data.exported", `${ds.label}: ${out.length} of ${rows.length} rows, ${format.toUpperCase()}; filters: ${filterText(filter)}; file ${fileName}${sensitive ? "; step-up confirmed" : ""}`, sensitive ? "Security" : "Data");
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

/* ---------- export permissions (Team & Rules) ---------- */
export interface ExportModuleRow { id: string; label: string; roles: string[]; choices: string[]; defaults: string[] }
/** `kind`: a widening of who may export, or (phase 3c-1) taking exports off the step-up list. */
export interface ExportRequestRow { id: string; kind: "widen" | "relax"; title: string; requestedBy: string; status: string; createdAt: number; mine: boolean; block: string | null; module: string }
/** Phase 3c-1: an export and whether it needs a step-up now. */
export interface StepUpRow { id: string; label: string; module: string; moduleLabel: string; on: boolean; byDefault: boolean }
export interface ExportSettingsView { modules: ExportModuleRow[]; stepUp: StepUpRow[]; requests: ExportRequestRow[] }
const me = () => getActor();
const demoView = (): ExportSettingsView => ({
  modules: EXPORT_MODULES.map((m) => ({ id: m.id, label: m.label, roles: exportRolesOf(demoSettings, m.id), choices: exportRoleChoices(m.id), defaults: exportRolesOf({ [m.id]: [...DEFAULT_EXPORT_ROLES] }, m.id) })),
  stepUp: STEP_UP_ITEMS.map((x) => ({ id: x.id, label: x.label, module: x.module, moduleLabel: EXPORT_MODULES.find((m) => m.id === x.module)?.label ?? x.module, on: needsStepUp(demoStepUp, x.id), byDefault: x.byDefault })),
  requests: demoRequests.slice().reverse().map((x) => ({ id: x.id, kind: x.kind, title: x.kind === "relax" ? `No step-up for ${stepUpLabels(x.removed ?? [])}` : `Let ${rolesText(x.added)} export ${EXPORT_MODULES.find((m) => m.id === x.module)?.label}`, requestedBy: x.requestedBy, status: x.status, createdAt: x.at, module: x.module,
    mine: x.requestedBy === me().name, block: x.requestedBy === me().name ? "You asked for this: another company admin decides." : me().base !== "admin" ? "Only a company admin decides." : null })),
});
export function getExportSettings(): Promise<ExportSettingsView> {
  return viaApi<ExportSettingsView>(demoView, async () => {
    const x = await apiFetch<{ modules: ExportModuleRow[]; stepUp: StepUpRow[]; requests: { id: string; kind: string; title: string; requestedBy: string; requestedById: string; status: string; createdAt: number; subject?: string; forbid: string[]; approvals: { by: string }[] }[] }>("/ws/export-settings");
    const who = appStore.get().who;
    return { modules: x.modules, stepUp: x.stepUp ?? [], requests: x.requests.map((r) => ({ id: r.id, kind: r.kind === "export.stepup.relax" ? "relax" as const : "widen" as const, title: r.title, requestedBy: r.requestedBy, status: r.status, createdAt: r.createdAt, module: String(r.subject ?? ""), mine: r.requestedBy === who,
      block: r.requestedBy === who ? "You asked for this: another company admin decides." : null })) };
  });
}
/** Saves a module's list: a narrowing applies at once, a widening becomes a request for a second company admin (`pending`). */
export function setExportRoles(module: string, roles: string[], reason = ""): Promise<{ roles: string[]; pending: string | null }> {
  return viaApi(() => {
    const a = me(); if (a.base !== "admin") throw new SodError("Only a company admin can change who may export.");
    if (!EXPORT_MODULE_IDS.includes(module)) throw new SodError("Unknown module.");
    const want = exportRolesInput(roles, module)!; const from = exportRolesOf(demoSettings, module); const { added, removed } = exportChange(from, want);
    if (!added.length && !removed.length) throw new SodError("Nothing changed.");
    let now = from;
    if (removed.length) { now = from.filter((x) => !removed.includes(x)); demoSettings = { ...demoSettings, [module]: now }; wsLog("export.permission.narrowed", `${EXPORT_MODULES.find((m) => m.id === module)?.label}: ${rolesText(from)} → ${rolesText(now)} by ${a.name}`, "Security"); }
    let pending: string | null = null;
    if (added.length) {
      if (reason.trim().length < REASON_MIN) throw new SodError(`Give a reason of at least ${REASON_MIN} characters.`);
      if (demoRequests.some((x) => x.module === module && x.status === "Pending")) throw new SodError("A request to widen who may export this is already waiting.");
      pending = `EXW-${String(demoRequests.length + 1).padStart(3, "0")}`;
      demoRequests.push({ id: pending, kind: "widen", module, added, requestedBy: a.name, at: Date.now(), reason: reason.trim(), status: "Pending" });
      wsLog("approval.export.permission.widen.requested", `Let ${rolesText(added)} export ${EXPORT_MODULES.find((m) => m.id === module)?.label} (${pending})`, "Approval");
    }
    bumpData(); void loadExportAccess(true);
    return { roles: now, pending };
  }, async () => {
    const out = await apiFetch<{ roles: string[]; pending: string | null }>("/ws/export-settings", { method: "POST", body: JSON.stringify({ module, roles, reason }) });
    await loadExportAccess(true).catch(() => undefined); return out;
  });
}
/** A second company admin approves or rejects a widening (with a reason); the requester may withdraw it. */
export function decideExportRequest(id: string, decision: "approve" | "reject" | "withdraw", reason = ""): Promise<unknown> {
  return viaApi(() => {
    const a = me(); const x = demoRequests.find((r) => r.id === id); if (!x || x.status !== "Pending") throw new SodError("This request is no longer pending.");
    const kind = x.kind === "relax" ? "export.stepup.relax" : "export.permission.widen";
    if (decision === "withdraw") { if (x.requestedBy !== a.name) throw new SodError("Only the requester can withdraw a request."); x.status = "Withdrawn"; wsLog(`approval.${kind}.withdrawn`, x.id, "Approval"); bumpData(); return true; }
    if (a.base !== "admin") throw new SodError("Only a company admin decides.");
    if (x.requestedBy === a.name) throw new SodError("Segregation of duties: you cannot approve your own request.");
    if (reason.trim().length < REASON_MIN) throw new SodError(`Give a reason of at least ${REASON_MIN} characters.`);
    x.status = decision === "approve" ? "Approved" : "Rejected"; x.decidedBy = a.name;
    if (decision === "approve" && x.kind === "relax") {
      const from = stepUpListOf(demoStepUp); const off = (x.removed ?? []).filter((id) => from.includes(id));
      demoStepUp = { ...demoStepUp, ...Object.fromEntries(off.map((id) => [id, false])) };
      wsLog("export.stepup.relaxed", `No step-up for ${stepUpLabels(off)}; requested by ${x.requestedBy}, approved by ${a.name} (${x.id})`, "Security");
    } else if (decision === "approve") {
      const from = exportRolesOf(demoSettings, x.module); const to = exportRolesOf({ [x.module]: [...from, ...x.added] }, x.module); demoSettings = { ...demoSettings, [x.module]: to };
      wsLog("export.permission.widened", `${EXPORT_MODULES.find((m) => m.id === x.module)?.label}: ${rolesText(from)} → ${rolesText(to)}; requested by ${x.requestedBy}, approved by ${a.name} (${x.id})`, "Security");
    } else wsLog(`approval.${kind}.rejected`, `${x.id}; reason: ${reason.trim()}`, "Approval");
    bumpData(); void loadExportAccess(true); return true;
  }, async () => {
    const out = await apiFetch<unknown>(`/ws/four-eyes/${encodeURIComponent(id)}/${decision}`, { method: "POST", body: JSON.stringify({ reason }) });
    await loadExportAccess(true).catch(() => undefined); return out;
  });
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
  }, async () => {
    const out = await apiFetch<{ stepUp: string[]; pending: string | null }>("/ws/export-settings/step-up", { method: "POST", body: JSON.stringify({ datasets, reason }) });
    await loadExportAccess(true).catch(() => undefined); return out;
  });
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
