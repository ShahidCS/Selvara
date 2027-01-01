/* Framework scoring + requirement mapping (ported 1:1 from the prototype's "Frameworks" helpers). */
import { DATA, FRAMEWORK_REQS } from "./data";
import { appStore, createStore, useModState } from "./store";
import { fwCanAdmin as canAdmin } from "./rbac";
import { gapsOf, type Gaps } from "./reqGaps";

export const REQ_ST = ["Met", "Partially met", "Not met", "Not assessed", "Not applicable"] as const;
export type ReqStatus = (typeof REQ_ST)[number];
export const REQ_ST_COL: Record<string, string> = {
  Met: "var(--ok-ink)", "Partially met": "var(--warn-ink)", "Not met": "var(--bad-ink)", "Not assessed": "var(--line-2)", "Not applicable": "var(--surface-3)",
};
export const REQ_ST_PILL: Record<string, [string, string]> = {
  Met: ["ok", "check"], "Partially met": ["warn", "clock"], "Not met": ["bad", "x"], "Not assessed": ["neutral", "dot"], "Not applicable": ["neutral", "dot"],
};
export const REQ_PAGE = 50;

/* admin-editable state (FW_NA, FW_MOD, FW_SCOPE, FW_SNOOZE) lives here; persists for the session like the prototype */
export interface FwEdits {
  NA: Record<string, Record<string, { reason: string; by: string; date: string }>>;
  MOD: Record<string, Record<string, { by: string; date: string }>>;
  SCOPE: Record<string, boolean>;
  SNOOZE: Record<string, boolean>;
  REQ_CTRL: Record<string, Record<string, string[]>> | null;
}
export const fwEdits = createStore<FwEdits>({ NA: {}, MOD: {}, SCOPE: {}, SNOOZE: {}, REQ_CTRL: null });

export const fwCanAdmin = () => canAdmin(appStore.get().role);
const reqHash = (s: string) => { let h = 5381; for (let i = 0; i < s.length; i++) h = ((h << 5) + h + s.charCodeAt(i)) >>> 0; return h % 100; };
const fwPool = (fwId: string) => { const id = fwId === "iso27002" ? "iso27001" : fwId; return DATA.controls.filter((c) => c.map && c.map[id]); };

export function seedReqCtrlFw(fwId: string) {
  const E = fwEdits.get(); const RC = E.REQ_CTRL as Record<string, Record<string, string[]>>;
  const cat = FRAMEWORK_REQS[fwId]; if (!cat) { RC[fwId] = {}; return; }
  const base = fwId === "iso27002" ? "iso27001" : fwId;
  const f = DATA.frameworks.find((x) => x.id === fwId); const t = f ? f.pct : 70;
  const pool = fwPool(fwId); const pass = pool.filter((c) => c.status === "Pass"); const weak = pool.filter((c) => c.status !== "Pass");
  const pick = (arr: { id: string }[], s: number) => (arr.length ? arr[s % arr.length].id : null);
  const m: Record<string, string[]> = {};
  cat.r.forEach((r) => {
    const reqId = r[0];
    const explicit = pool.filter((c) => (c.map[base] || []).includes(reqId)).map((c) => c.id);
    if (explicit.length) { m[reqId] = explicit; return; }
    const h = reqHash(fwId + "::" + reqId); const ids: string[] = [];
    if (h < t - 14) { const a = pick(pass, h); if (a) ids.push(a); const b = pick(pass, h + 7); if (b && b !== a) ids.push(b); }
    else if (h < t) { const a = pick(pass, h); if (a) ids.push(a); const w = pick(weak, h); if (w && w !== a) ids.push(w); }
    else if (h < Math.min(100, t + 16)) { const w = pick(weak, h); if (w) ids.push(w); }
    if (ids.length) m[reqId] = ids;
  });
  RC[fwId] = m;
}
export function seedReqCtrl() {
  fwEdits.get().REQ_CTRL = {};
  Object.keys(FRAMEWORK_REQS).forEach(seedReqCtrlFw);
}
export function reqCtrl() { if (!fwEdits.get().REQ_CTRL) seedReqCtrl(); return fwEdits.get().REQ_CTRL as Record<string, Record<string, string[]>>; }
export function fwReqControls(fwId: string, reqId: string) {
  const ids = (reqCtrl()[fwId] || {})[reqId] || [];
  return ids.map((id) => DATA.controls.find((c) => c.id === id)).filter(Boolean) as typeof DATA.controls;
}
export function reqStatus(fwId: string, reqId: string): ReqStatus {
  const NA = fwEdits.get().NA;
  if (NA[fwId] && NA[fwId][reqId]) return "Not applicable";
  const ss = fwReqControls(fwId, reqId).map((c) => c.status);
  if (!ss.length) return "Not assessed";
  if (ss.every((x) => x === "Pass")) return "Met";
  if (ss.some((x) => x === "Pass")) return "Partially met";
  return "Not met";
}
export function fwScore(fwId: string) {
  const cat = FRAMEWORK_REQS[fwId]; if (!cat) return null;
  const cnt: Record<string, number> = { Met: 0, "Partially met": 0, "Not met": 0, "Not assessed": 0, "Not applicable": 0 };
  cat.r.forEach((r) => { cnt[reqStatus(fwId, r[0])]++; });
  const total = cat.r.length - cnt["Not applicable"];
  return { cnt, total, impl: cnt.Met, pct: total ? Math.round((cnt.Met / total) * 100) : 0 };
}
/** The framework's open gaps (lib/reqGaps.ts), or null without a requirement catalogue. */
export const fwGaps = (fwId: string): Gaps | null => { const sc = fwScore(fwId); return sc && gapsOf(sc.cnt); };
export function fwReadiness(fwId: string): number {
  const sc = fwScore(fwId); return sc ? sc.pct : (DATA.frameworks.find((x) => x.id === fwId) || ({} as { pct?: number })).pct || 0;
}
/** E5: whether anything in this framework has been assessed (a requirement met, partly met or not met). Nothing assessed is shown as
 *  "Not assessed" in neutral colour, never as a red 0%: red is for assessed and failing. Without a requirement catalogue, the stored
 *  percentage counts as assessed when it is above zero. */
export function fwAssessed(fwId: string): boolean {
  const sc = fwScore(fwId);
  if (!sc) return ((DATA.frameworks.find((x) => x.id === fwId) || ({} as { pct?: number })).pct || 0) > 0;
  return sc.cnt.Met + sc.cnt["Partially met"] + sc.cnt["Not met"] > 0;
}
export const NOT_ASSESSED = "Not assessed";
/** A readiness bar row for HBarList: assessed frameworks first, furthest from target first; then those not yet assessed, in neutral colour. */
export function readinessRows(fws: { id: string; name: string }[], limit?: number) {
  const rows = fws.map((f) => ({ f, ok: fwAssessed(f.id), r: fwReadiness(f.id) }))
    .sort((a, b) => (a.ok === b.ok ? a.r - b.r : a.ok ? -1 : 1));
  return (limit ? rows.slice(0, limit) : rows).map(({ f, ok, r }) => {
    const b = fwBandOf(r);
    return { id: f.id, label: f.name, value: ok ? r : 0, text: ok ? r + "%" : NOT_ASSESSED, tone: (ok ? b.tone : "muted") as FwBandTone | "muted", status: ok ? { label: b.label, icon: b.icon } : undefined, assessed: ok };
  });
}
/** Compliance status bands (owner decision 2026-12-06, the overview board's five bands), highest first: the lowest whole percentage of each
 *  band, its label, its ink and chart tone, its chip class and icon (status is never colour alone: show the label, or the icon with the label).
 *  Five bands on the four status inks: Compliant and Largely compliant share the success ink (both count as satisfactory, as in FATF ratings)
 *  and differ by label; Non-compliant uses the High ink (`--high-ink`) between warning and danger. Every compliance colour comes from here. */
export type FwBandTone = "ok" | "warn" | "high" | "bad";
export interface FwBandDef { min: number; label: string; range: string; ink: string; tone: FwBandTone; chip: "ok" | "warn" | "bad"; icon: string; kpi: "good" | "ok" | "watch" | "bad" }
export const FW_BANDS: readonly FwBandDef[] = [
  { min: 85, label: "Compliant", range: "85% and above", ink: "var(--ok-ink)", tone: "ok", chip: "ok", icon: "check", kpi: "good" },
  { min: 75, label: "Largely compliant", range: "75% to 84%", ink: "var(--ok-ink)", tone: "ok", chip: "ok", icon: "check", kpi: "ok" },
  { min: 65, label: "Partially compliant", range: "65% to 74%", ink: "var(--warn-ink)", tone: "warn", chip: "warn", icon: "clock", kpi: "watch" },
  { min: 50, label: "Non-compliant", range: "50% to 64%", ink: "var(--high-ink)", tone: "high", chip: "bad", icon: "alert", kpi: "bad" },
  { min: 0, label: "Critically non-compliant", range: "under 50%", ink: "var(--bad-ink)", tone: "bad", chip: "bad", icon: "x", kpi: "bad" },
];
/** The band of a compliance or readiness percentage (a fraction such as 84.6 is in the 75-84 band: only a whole 85 is Compliant). */
export const fwBandOf = (p: number): FwBandDef => FW_BANDS.find((b) => p >= b.min) ?? FW_BANDS[FW_BANDS.length - 1];
/** The band's ink (a CSS variable), for a bar or a percentage. Pair it with `fwBandLabel`. */
export const fwBand = (p: number) => fwBandOf(p).ink;
/** The band's label: Compliant, Largely compliant, Partially compliant, Non-compliant or Critically non-compliant. */
export const fwBandLabel = (p: number) => fwBandOf(p).label;
export function fwGroupMap(fwId: string): Record<string, string> {
  const m: Record<string, string> = {}; (FRAMEWORK_REQS[fwId] || { g: [] }).g.forEach((g) => (m[g[0]] = g[1])); return m;
}
export function fwGroupStat(fwId: string, gid: string) {
  const cat = FRAMEWORK_REQS[fwId]; let met = 0, tot = 0;
  cat.r.forEach((r) => { if (r[2] !== gid) return; const st = reqStatus(fwId, r[0]); if (st === "Not applicable") return; tot++; if (st === "Met") met++; });
  return { met, tot };
}
export const fwScopeIn = (fwId: string) => fwEdits.get().SCOPE[fwId] !== false;
/** The frameworks a readiness or compliance figure counts and lists: those in scope, a snoozed one included. Overview, Reports and the board
 *  pack read this list; one nobody has assessed stays in the list as "Not assessed" and out of the percentage (lib/metrics.ts). */
export const frameworksInScope = () => DATA.frameworks.filter((f) => fwScopeIn(f.id));
export const fwSnoozed = (fwId: string) => !!fwEdits.get().SNOOZE[fwId];
export function fwLegend(fwId: string): string {
  const sc = fwScore(fwId); if (!sc) return "";
  const parts = fwLegendParts(fwId).map((p) => p[0] + " " + p[1]);
  return parts.length ? parts.join(", ") : "No requirements scored";
}
/** C1 (B2-61): the readiness counts as labelled pairs (shown with the shared Facts list). */
export function fwLegendParts(fwId: string): [string, number][] {
  const sc = fwScore(fwId); if (!sc) return [];
  return ([["Met", sc.cnt.Met], ["Partly met", sc.cnt["Partially met"]], ["Not met", sc.cnt["Not met"]], ["Not assessed", sc.cnt["Not assessed"]], ["Not applicable", sc.cnt["Not applicable"]]] as [string, number][])
    .filter((p) => p[1] > 0);
}
export { useModState };

import { useSyncExternalStore } from "react";
/** Subscribe a component to framework edits (scope, snooze, mappings, N/A). */
export function useFwEdits() { return useSyncExternalStore(fwEdits.subscribe, fwEdits.get, fwEdits.get); }
/** Call after mutating fwEdits in place so subscribers re-render. */
export const touchFw = () => fwEdits.set({});

/** Registers the requirement catalogue of a newly added framework. */
export function registerFrameworkReqs(fwId: string, reqs: string[][]) { FRAMEWORK_REQS[fwId] = { g: [["", "General"]], r: reqs }; }

/** Maps or unmaps a control on a requirement and records who edited it. Returns what happened. */
export function toggleReqControl(fwId: string, reqId: string, ctrlId: string, by: string, date: string): "mapped" | "unmapped" {
  const RC = reqCtrl(); RC[fwId] = RC[fwId] || {};
  const arr = (RC[fwId][reqId] = RC[fwId][reqId] || []); const i = arr.indexOf(ctrlId);
  let res: "mapped" | "unmapped";
  if (i >= 0) { arr.splice(i, 1); res = "unmapped"; } else { arr.push(ctrlId); res = "mapped"; }
  const E = fwEdits.get(); E.MOD[fwId] = E.MOD[fwId] || {}; E.MOD[fwId][reqId] = { by, date };
  return res;
}

/** Puts a requirement back in scope. Returns true if it was marked not applicable. */
export function clearReqNA(fwId: string, reqId: string): boolean {
  const E = fwEdits.get(); E.NA[fwId] = E.NA[fwId] || {};
  if (!E.NA[fwId][reqId]) return false;
  delete E.NA[fwId][reqId]; return true;
}

/** Marks a requirement not applicable, with the justification and who recorded it. */
export function setReqNA(fwId: string, reqId: string, reason: string, by: string, date: string) {
  const E = fwEdits.get(); E.NA[fwId] = E.NA[fwId] || {}; E.NA[fwId][reqId] = { reason, by, date };
}
