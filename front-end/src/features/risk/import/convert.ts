/* Risk import: compute preview (scores by lib/riskImportScale.ts), commit to DATA. Source lines 2884-2934.
 * All imported strings are clamped; numerics are range-checked after conversion; new rows can never reuse an existing id. */
import { DATA } from "@/lib/data";
import { hashStr } from "@/lib/audit";
import { nowStamp, } from "@/lib/format";
import { clampText } from "@/lib/security";
import { personKey } from "@/lib/sod";
import { tellDemo } from "@/lib/demoTell";
import { acceptanceEndedText, acceptancesEndedText } from "@/lib/riskReview";
import { riskAcceptPendingBlock, riskReviewResets } from "@/lib/rulesWs";
import { IMPORT_WAITING_NOTE, importChanges, type ImportDiffRow, type ImportDiffSince, type ImportDiffValues } from "@/lib/riskImportDiff";
import { SCORE_KEYS, convertedCount, convertedText, isConverted, scaleLogText, toFive, type ImportScale, type ScoreKey, type WrittenScores } from "@/lib/riskImportScale";
import type { Grid } from "./parse";
import { riskLog as riskLogShared, riskNorm, riskOpenActions, riskResetReview, riskRevalidateAcceptance, riskScoreEffect, riskScoresOf } from "@/lib/risk";
const riskLog = riskLogShared;

export const CATS = ["Technology", "People", "Third party", "AI", "Operational", "Compliance", "AML"];
export const MAX_FIELD = 500; // clampText cap for imported strings
const ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,39}$/;

export function treatOf(v: unknown): string {
  const s = String(v == null ? "" : v).toLowerCase();
  if (/accept|toler/.test(s)) return "Accept"; if (/transfer|insur|share/.test(s)) return "Transfer"; if (/avoid|elimin|stop|terminat/.test(s)) return "Avoid"; return "Mitigate";
}
export function statusOf(v: unknown): string {
  const s = String(v == null ? "" : v).toLowerCase().trim();
  if (!s) return "Open"; if (/clos|done|complete|resolv/.test(s)) return "Closed"; if (/accept/.test(s)) return "Accepted"; if (/review|pending|submit|await/.test(s)) return "In review"; return "Open";
}
const okYear = (iso: string) => { const y = +iso.slice(0, 4); return y >= 1900 && y <= 2200; };
export function dateOf(v: unknown): string {
  const s = String(v == null ? "" : v).trim().slice(0, 64); if (!s) return "";
  let out = "";
  if (/^\d+(\.\d+)?$/.test(s)) {
    const n = parseFloat(s);
    if (n > 20000 && n < 80000) out = new Date(Date.UTC(1899, 11, 30) + Math.round(n) * 864e5).toISOString().slice(0, 10); // Excel serial
  }
  if (!out) {
    const m = s.match(/^(\d{4})[-/](\d{1,2})[-/](\d{1,2})/);
    if (m) out = m[1] + "-" + String(m[2]).padStart(2, "0") + "-" + String(m[3]).padStart(2, "0");
    else { const d = new Date(s); out = isNaN(d.getTime()) ? "" : d.toISOString().slice(0, 10); }
  }
  // positive validation: real calendar date in a sane range, otherwise dropped (source accepted any parseable string)
  return /^\d{4}-\d{2}-\d{2}$/.test(out) && !Number.isNaN(Date.parse(out)) && okYear(out) ? out : "";
}
/** Source impNeutral: a leading = + - @ tab CR gets an apostrophe so a formula is only ever plain text. */
export const neutral = (s: unknown) => { const x = String(s == null ? "" : s); return /^[=+\-@\t\r]/.test(x) ? "'" + x : x; };

/* ---- compute preview ---- */
export interface Apply { id: string; mode: "New" | "Update"; title: string; cat: string; owner: string; l: number; i: number; rl: number; ri: number; treat: string; status: string; due: string; controls: string; /** the converted scores, as the file writes them */ was?: WrittenScores }
export interface Parsed { row: number; result: "New" | "Update" | "Skip"; title: string; id: string; cat: string; owner: string; inh: number | ""; res: number | ""; notes: string; _apply?: Apply }
export interface Counts { total: number; nNew: number; nUpd: number; nWarn: number; nErr: number; /** scores converted, and the rows that hold them */ nConv: number; nConvRows: number }
/** The mapped score cells of the file, with their row numbers. */
export const scoreCells = (g: Grid, map: Record<string, number>): { v: unknown; row: number }[] =>
  SCORE_KEYS.flatMap((k) => { const ci = map[k]; return ci == null || ci < 0 ? [] : g.rows.map((r, n) => ({ v: r[ci], row: n + 2 })); });

export function compute(g: Grid, map: Record<string, number>, conflict: "update" | "new", scale: ImportScale): { parsed: Parsed[]; counts: Counts } {
  const col = (k: string) => map[k];
  const existing = new Set<string>(DATA.risks.map((r) => r.id)); const usedNew = new Set<string>(); let nextN = DATA.risks.length;
  const genId = () => { let id: string; do { nextN++; id = "RK-" + String(nextN).padStart(2, "0"); } while (existing.has(id) || usedNew.has(id)); usedNew.add(id); return id; };
  const out: Parsed[] = []; const counts: Counts = { total: 0, nNew: 0, nUpd: 0, nWarn: 0, nErr: 0, nConv: 0, nConvRows: 0 };
  g.rows.forEach((r, ri0) => {
    counts.total++;
    const get = (k: string) => { const c = col(k); return c == null || c < 0 ? "" : neutral(r[c]); };
    const title = clampText(get("title"), MAX_FIELD);
    if (!title) { out.push({ row: ri0 + 2, result: "Skip", title: "(no title)", id: "", cat: "", owner: "", inh: "", res: "", notes: "No risk title — row skipped" }); counts.nErr++; return; }
    const warns: string[] = []; let mode: "New" | "Update"; let id: string;
    let rawId = clampText(get("id"), 80);
    if (rawId && !ID_RE.test(rawId)) { warns.push("ID not valid (letters, digits, . _ - only), new ID assigned"); rawId = ""; }
    if (rawId && existing.has(rawId)) {
      if (conflict === "update") { mode = "Update"; id = rawId; }
      else { mode = "New"; id = genId(); warns.push("ID " + rawId + " exists; added as " + id); }
    } else if (rawId) { mode = "New"; id = rawId; existing.add(rawId); }
    else { mode = "New"; id = genId(); }
    let l = toFive(get("l"), scale), i = toFive(get("i"), scale); const was: WrittenScores = {};
    const mark = (k: ScoreKey, stored: number | null) => { if (stored != null && isConverted(get(k), stored)) was[k] = get(k).trim().slice(0, 40); };
    mark("l", l); mark("i", i);
    if (l == null) { l = 3; warns.push(col("l") >= 0 ? "likelihood not recognised, set 3" : "no likelihood, set 3"); }
    if (i == null) { i = 3; warns.push(col("i") >= 0 ? "impact not recognised, set 3" : "no impact, set 3"); }
    let rl = toFive(get("rl"), scale), riv = toFive(get("ri"), scale); mark("rl", rl); mark("ri", riv);
    if (rl == null) { rl = Math.max(1, l - 1); if (get("rl").trim()) warns.push("residual likelihood not recognised, set " + rl); }
    if (riv == null) { riv = Math.max(1, i - 1); if (get("ri").trim()) warns.push("residual impact not recognised, set " + riv); }
    if (rl > l || riv > i) warns.push("residual above inherent");
    let cat = clampText(get("cat"), MAX_FIELD); const catN = CATS.find((c) => c.toLowerCase() === cat.toLowerCase());
    if (cat && !catN) warns.push('category "' + cat.slice(0, 60) + '" kept as Operational'); cat = catN || "Operational";
    const treat = treatOf(get("treat")), status = statusOf(get("status")), owner = clampText(get("owner"), MAX_FIELD) || "Unassigned", due = dateOf(get("due")), controls = clampText(get("controls"), MAX_FIELD);
    if (warns.length) counts.nWarn++; if (mode === "New") counts.nNew++; else counts.nUpd++;
    const conv = convertedCount([{ was }]); if (conv) { counts.nConv += conv; counts.nConvRows++; }
    out.push({ row: ri0 + 2, result: mode, id, title, cat, owner, inh: l * i, res: rl * riv, notes: warns.join("; "), _apply: { id, mode, title, cat, owner, l, i, rl, ri: riv, treat, status, due, controls, ...(conv ? { was } : {}) } });
  });
  return { parsed: out, counts };
}

/* ---- run import (mutates DATA; caller does wsLog is done here, then toast/bumpData) ---- */
/* eslint-disable @typescript-eslint/no-explicit-any -- the demonstration's risks are untyped records (lib/risk.ts) */
/** The values an Update row sets on `r`, with its history lines. Used on the risk itself (applyImport) and, for the approver's diff, on a copy
 *  (importDiffRows), so the diff shows what approving does. */
function importInto(r: any, a: Apply, editor: string | undefined, today: string): void {
  const conv = convertedText(a.was, a); if (conv) riskLog(r, conv);
  r.title = a.title; r.cat = a.cat; r.owner = a.owner; r.l = a.l; r.i = a.i; r.rl = a.rl; r.ri = a.ri;
  r.cl = Math.max(a.rl, a.l - 1); r.ci = Math.max(a.ri, a.i - 1);
  /* an import never closes a risk that has open actions, never changes an accepted or expired risk's status, and never records an
     acceptance (own workflow): it never sets status Accepted or treatment Accept (GAP-031) */
  const held = r.status === "Accepted" || r.status === "Expired";
  if (held) { /* keep: acceptance is re-checked below against the new scores */ }
  else if (a.status === "Closed" && riskOpenActions(r).length) { riskLog(r, "Import tried to close this risk but treatment actions are still open; status kept"); }
  else if (a.status !== "Accepted") r.status = a.status;
  if (!held) { if (a.treat !== "Accept") r.treat = a.treat; else if (r.treat !== "Accept") riskLog(r, "Import asked for treatment Accept; treatment kept (record an acceptance through the workflow)"); }
  if (editor) r.lastEditedBy = editor;
  if (a.due) r.planned = a.due;
  if (a.controls) r.desc = clampText((r.desc ? r.desc + " · " : "") + "Existing controls: " + a.controls, 2000);
  r.reviewed = today;
}
/** The new risk a New row makes (not yet in the register). */
function importedRisk(a: Apply, editor: string | undefined, fn: string, today: string): Record<string, unknown> {
  const st = a.status === "Accepted" ? "Open" : a.status;
  const r: Record<string, unknown> = { id: a.id, title: a.title, desc: a.controls ? "Existing controls: " + a.controls : "", cat: a.cat, owner: a.owner, l: a.l, i: a.i, cl: Math.max(a.rl, a.l - 1), ci: Math.max(a.ri, a.i - 1), rl: a.rl, ri: a.ri, treat: a.treat === "Accept" ? "Mitigate" : a.treat, status: st, review: "Draft", linked: [], imported: true, planned: a.due || "", identified: today, reviewed: today };
  if (editor) r.lastEditedBy = editor; riskNorm(r); r.review = "Draft"; r.status = st; riskLog(r, "Imported from " + fn); const conv = convertedText(a.was, a); if (conv) riskLog(r, conv);
  return r;
}
export function applyImport(parsed: Parsed[], fileName: string, wsLog: (a: string, t: string, c?: string) => unknown, editor?: string, scale?: ImportScale): { nNew: number; nUpd: number; nWaiting?: number } {
  let nNew = 0, nUpd = 0, nClosed = 0, nWaiting = 0; const fn = clampText(fileName, 120);
  const ended: { id: string; title: string; why: string; who: string[] }[] = []; // acceptances this import ends: each person is told once
  const today = () => nowStamp().slice(0, 10);
  parsed.filter((p) => p.result !== "Skip").forEach((p) => {
    const a = p._apply as Apply;
    const found = DATA.risks.find((x) => x.id === a.id);
    if (a.mode === "Update") {
      const r = found; if (!r) return; // source: silently skipped when the id is gone
      if (r.status === "Closed") { nClosed++; return; } // GAP-030: a closed risk is final, an import leaves it as it is
      if (riskAcceptPendingBlock(r)) { nWaiting++; return; } // left as it is until the acceptance is decided
      importInto(r, a, editor, today());
      riskLog(r, "Updated by import (" + fn + ")"); nUpd++;
      riskResetReview(r, "content (import " + fn + ")");
      const by = r.acceptance?.recordedBy; const why = riskRevalidateAcceptance(r, false); if (why) ended.push({ id: r.id, title: r.title, why, who: [r.owner, by] });
    } else {
      if (found) return; // never overwrite or duplicate an id that appeared after the preview was computed
      DATA.risks.push(importedRisk(a, editor, fn, today())); nNew++;
    }
  });
  for (const n of new Set(ended.flatMap((x) => x.who).filter(Boolean))) { const theirs = ended.filter((x) => x.who.includes(n)); tellDemo([n], "risk", theirs.length === 1 ? `/ws/risk/${theirs[0].id}` : "/ws/risk", theirs.length === 1 ? acceptanceEndedText(theirs[0], theirs[0].why) : acceptancesEndedText(theirs.map((x) => x.id))); }
  wsLog("risk.register.imported", nNew + " new, " + nUpd + " updated (" + fn + ")" + (nClosed ? "; " + nClosed + " closed risk" + (nClosed === 1 ? "" : "s") + " left unchanged" : "") + (nWaiting ? "; " + nWaiting + " risk" + (nWaiting === 1 ? "" : "s") + " with an acceptance awaiting a decision left unchanged" : "") + scaleLogText(scale, convertedCount(parsed.flatMap((p) => (p.result !== "Skip" && p._apply ? [p._apply] : [])))), "Risk");
  return { nNew, nUpd, ...(nWaiting ? { nWaiting } : {}) };
}

/** A risk's fingerprint, the demonstration's stand-in for the server's record version: staged with an import (`before`), compared by its diff. */
export const riskVersion = (r: unknown): string => hashStr(JSON.stringify(r ?? null));
/** Owner decision 2026-12-06 (item 5): what approving a staged import does, row by row, from its staged rows and the register as it is now,
 *  with applyImport's own rules on copies (importInto, importedRisk, the review reset, the acceptance check): nothing changes. An updated
 *  risk shows the fields that change, from its current values to the imported ones; a new risk every value; a closed risk, or a row
 *  applyImport would skip, nothing. `before`: each updated risk's fingerprint when the import was staged. */
export function importDiffRows(parsed: Parsed[], before: Record<string, string> | undefined, editor: string | undefined, fileName: string): ImportDiffRow[] {
  const fn = clampText(fileName, 120); const today = nowStamp().slice(0, 10);
  const work = new Map<string, any>(); // the risks as the earlier rows of this file leave them
  const shown = (r: any): ImportDiffValues => {
    const s = riskScoresOf(r);
    return { ownerKey: personKey(r.owner), values: { title: String(r.title ?? ""), desc: String(r.desc ?? ""), cat: String(r.cat ?? ""), owner: String(r.owner || "Unassigned"),
      l: String(s.l), i: String(s.i), cl: String(s.cl), ci: String(s.ci), rl: String(s.rl), ri: String(s.ri), treat: String(r.treat ?? ""), planned: String(r.planned ?? ""), status: String(r.status ?? ""), review: String(r.review ?? "") } };
  };
  return parsed.filter((p) => p.result !== "Skip" && p._apply).map((p, k): ImportDiffRow => {
    const a = p._apply as Apply; const real = DATA.risks.find((x) => x.id === a.id); const earlier = work.get(a.id); const cur = earlier ?? real;
    const since: ImportDiffSince = earlier ? null : a.mode === "Update" ? (!real ? "removed" : !before?.[a.id] ? "unknown" : riskVersion(real) !== before[a.id] ? "changed" : "same") : real ? "created" : null;
    const row = { n: k + 1, id: a.id, since, unchanged: 0, changes: [] };
    if (a.mode === "New" && real) return { ...row, title: a.title, kind: "skipped", notes: ["The row is skipped: an import never replaces an existing risk with a new one."] };
    if (a.mode === "Update" && !cur) return { ...row, title: a.title, kind: "skipped", notes: ["The row is skipped."] };
    if (a.mode === "Update" && cur.status === "Closed") return { ...row, title: String(cur.title ?? ""), kind: "closed", notes: ["Closed risks are final: the import leaves this one unchanged."] };
    if (a.mode === "Update" && riskAcceptPendingBlock(cur)) return { ...row, title: String(cur.title ?? ""), kind: "waiting", notes: [IMPORT_WAITING_NOTE] };
    if (a.mode === "Update") { // a repeated id (compute() makes it an update) changes the risk as the earlier row leaves it
      const next = JSON.parse(JSON.stringify(cur)); const h0 = (next.history ?? []).length;
      importInto(next, a, editor, today);
      const notes: string[] = [...(earlier ? ["An earlier row of this file also changes this risk; this row applies after it."] : []), ...(next.history ?? []).slice(h0).map((x: { a: string }) => String(x.a))];
      if (riskReviewResets(next.review)) next.review = "Draft"; // GAP-030 (riskResetReview): shown as the Review field's change
      const eff = riskScoreEffect(next, riskScoresOf(next));
      if (eff.withdraws) { next.status = "Open"; next.treat = "Mitigate"; notes.push(`The acceptance no longer holds (${eff.withdraws}), so the risk becomes Open.`); }
      work.set(a.id, next);
      return { ...row, title: a.title, kind: "update", ...importChanges(shown(cur), shown(next)), notes };
    }
    const r = importedRisk(a, editor, fn, today); work.set(a.id, r);
    const conv = convertedText(a.was, a); const notes: string[] = conv ? [conv] : [];
    if (a.treat === "Accept") notes.push("The file asks for treatment Accept; a new risk starts as Mitigate (record an acceptance through the workflow).");
    if (a.status === "Accepted") notes.push("The file asks for status Accepted; a new risk is never accepted, so it starts Open.");
    return { ...row, title: a.title, kind: "new", ...importChanges(null, shown(r)), notes };
  });
}
