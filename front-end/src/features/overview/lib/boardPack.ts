/* Board & executive security pack: a standalone printable HTML document (ported 1:1 from the prototype).
 * Every interpolated value goes through esc(). The document is opened in a new tab (or downloaded) and printed to PDF by the user. */
/* eslint-disable @typescript-eslint/no-explicit-any */
import { DATA } from "@/lib/data";
import { esc } from "@/lib/format";
import { longDate } from "@/lib/greeting";
import { getMe } from "@/lib/audit";
import { readinessRows, frameworksInScope } from "@/lib/frameworks";
import { RISK_APPETITE, issueDueDays, metrics, openAudits, openIssues, pctText, risksAboveAppetite, sCur } from "@/lib/metrics";
import { RISK_APPETITE_LABEL, RISK_BOARD_THRESHOLD } from "@/lib/rulesWs";
import { API_ON } from "@/lib/rbac";
import { appStore } from "@/lib/store";
import { wsLog } from "@/lib/audit";
import { BOARD_PACK, BOARD_PACK_ITEMS, boardLeft, boardRows, listedIssues, type BoardPackItems } from "@/lib/reportPacks";
import { apiFetch } from "@/services/http";
import { demoPackCheck, demoPackDone } from "@/services/exports";

const COV_CATS: [string, string[]][] = [["Governance",["Governance","Regulatory","Financial crime","AI governance"]],["Access",["Identity and access"]],["Data & crypto",["Cryptography","Privacy"]],["Operations",["Operations","Change management","Asset management","Incident response","Resilience"]],["Infrastructure",["Network","Endpoint","Physical","Vulnerability management"]],["People & 3P",["People","Third-party risk"]]];
const COV_FW: [string, string][] = [["iso27001","ISO 27001"],["soc2","SOC 2"],["nistcsf","NIST CSF"],["pci","PCI DSS"],["iso42001","ISO 42001"],["gdpr","GDPR"]];
export { COV_CATS, COV_FW };
export function covCell(fwId: string, cats: string[]): { pct: number; n: number; pass: number } | null {
  const inCat = DATA.controls.filter((c) => cats.includes(c.domain) && c.map && c.map[fwId] && c.map[fwId].length);
  if (!inCat.length) return null;
  const pass = inCat.filter((c) => c.status === "Pass").length;
  return { pct: Math.round((pass / inCat.length) * 100), n: inCat.length, pass };
}
/* B2 (B2-12): the pack is built from the portal's own tokens: the workspace colour preset (the --c-brand-* ramp), the status inks with a
   word for every status, and the type family. The raw ramps do not change with the light or dark theme, so the printed pack always uses
   the light values. Every value is checked before it goes into the stylesheet. */
type PackTokens = Record<"b50" | "b100" | "b200" | "b500" | "b700" | "ink" | "mut" | "faint" | "line" | "line2" | "canvas" | "ok" | "warn" | "bad" | "mark", string> & { font: string };
const TOKEN_DEFAULTS: PackTokens = { b50: "#f4f0ff", b100: "#e7deff", b200: "#cfbeff", b500: "#6c3bff", b700: "#4418c4", ink: "#111113", mut: "#55565c", faint: "#909097",
  line: "#e9e9e6", line2: "#f6f6f4", canvas: "#f1f1ef", ok: "#0e7a42", warn: "#8a5000", bad: "#c22427", mark: "#e8653f",
  font: '"Geist", ui-sans-serif, system-ui, -apple-system, "Segoe UI", Roboto, Arial, sans-serif' };
const TOKEN_VARS: Record<keyof PackTokens, string> = { b50: "--c-brand-50", b100: "--c-brand-100", b200: "--c-brand-200", b500: "--c-brand-500", b700: "--c-brand-700",
  ink: "--c-ink", mut: "--c-neutral-700", faint: "--c-neutral-500", line: "--border-default", line2: "--bg-subtle", canvas: "--c-neutral-50", ok: "--c-success-700",
  warn: "--c-warning-800", bad: "--c-danger-700", mark: "--brand-mark", font: "--font" };
export function packTokens(): PackTokens {
  const t = { ...TOKEN_DEFAULTS };
  if (typeof document === "undefined") return t;
  const cs = getComputedStyle(document.documentElement);
  (Object.keys(TOKEN_VARS) as (keyof PackTokens)[]).forEach((k) => {
    const v = cs.getPropertyValue(TOKEN_VARS[k]).trim();
    if (k === "font" ? /^[\w\s,"'-]{1,200}$/.test(v) : /^#[0-9a-f]{6}$/i.test(v)) t[k] = v;
  });
  return t;
}
const hexRgb = (h: string) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16));
function _covShade(pct: number, T: PackTokens = packTokens()) {const f=hexRgb(T.b50),t=hexRgb(T.b200);const r=f.map((x,i)=>Math.round(x+(t[i]-x)*(Math.max(0,Math.min(100,pct))/100)));return "#"+r.map(x=>x.toString(16).padStart(2,"0")).join("");}
/** The named items this person may take out, area by area (lib/reportPacks.ts BOARD_PACK); an area they may not export stays a total.
 *  Production: the server chooses, checks and records them before the pack opens. The demonstration applies the same rules to its own data. */
export async function exportedBoardPack(stepUp?: string): Promise<BoardPackItems> {
  if (API_ON) return apiFetch<BoardPackItems>("/ws/overview/board-pack", { method: "POST", body: JSON.stringify(stepUp ? { stepUp } : {}) });
  const pass = demoPackCheck(BOARD_PACK, stepUp, true); const items = demoBoardItems((m) => pass.areas.some((a) => a.mod === m), boardLeft(pass.left, appStore.get().role));
  const done = demoPackDone(BOARD_PACK, pass, boardRows(items)); wsLog("overview.boardpack.exported", `${BOARD_PACK.label}: ${done.about}`, done.security ? "Security" : "System");
  return items;
}
/** The demonstration's items, from its in-browser data. */
export const demoBoardItems = (may: (mod: string) => boolean, left: BoardPackItems["left"] = []): BoardPackItems => ({
  risks: may("risk") ? risksAboveAppetite().slice(0, BOARD_PACK_ITEMS).map((r) => ({ id: r.id, title: r.title, owner: r.owner, treat: r.treat, score: sCur(r) })) : null,
  issues: may("issues") ? listedIssues(openIssues(), (i) => issueDueDays(i.due), BOARD_PACK_ITEMS).map((i) => ({ id: i.id, title: i.title, sev: i.sev, owner: i.owner, due: i.due })) : null,
  audits: may("audits") ? openAudits().map((a) => ({ name: a.name, fw: a.fw, auditor: a.auditor, stage: a.stage, progress: a.progress })) : null, left,
  of: { ...(may("risk") ? { risks: risksAboveAppetite().length } : {}), ...(may("issues") ? { issues: openIssues().length } : {}) } });
/** "file": a downloaded document, opened from disk without the site's CSP, so it carries its own <style> and print button.
 *  "tab": opened in a new tab from a blob: address, which inherits the site's CSP (no inline style or script). Its markup
 *  has no <style>, style attribute or onclick; the app applies them from its own code once the tab has loaded
 *  (applyBoardPack), through the CSSOM, which CSP allows. */
export type BoardPackKind = "file" | "tab";
let packCss = "";
export function boardPackHTML(kind: BoardPackKind, items: BoardPackItems): string {
  const tab = kind === "tab";
  const ME = getMe();
 const M=metrics();const now=new Date();const T=packTokens();
 const dateStr=longDate(now);
 /* the frameworks in scope, highest readiness first; one nobody has assessed says so */
 const scoped=readinessRows(frameworksInScope());const fwRows=[...scoped.filter(x=>x.assessed).reverse(),...scoped.filter(x=>!x.assessed)];
 const fwBars=fwRows.map(({label,value:r,text})=>`<div class="bp-bar"><span class="bp-bar-l">${esc(label)}</span><span class="bp-track"><span class="bp-fill" ${tab?`data-w="${r}"`:`style="width:${r}%"`}></span></span><span class="bp-bar-v">${esc(text)}</span></div>`).join("")||'<p class="bp-empty">No frameworks in scope.</p>';
 const covHead=`<tr><th class="bp-rowh"></th>${COV_CATS.map(c=>`<th class="bp-covh">${esc(c[0])}</th>`).join("")}</tr>`;
 const covBody=COV_FW.map(([fid,fn])=>`<tr><th class="bp-rowh">${esc(fn)}</th>${COV_CATS.map(([,cats])=>{const r=covCell(fid,cats);return r?`<td class="bp-cov" ${tab?`data-bg="${_covShade(r.pct,T)}"`:`style="background:${_covShade(r.pct,T)}"`}>${r.pct}%</td>`:'<td class="bp-cov bp-na">—</td>';}).join("")}</tr>`).join("");
 /* the detail of the areas this person may export; for the others the pack gives totals only, with the reason */
 const whyLeft=(m: string)=>items.left.find(x=>x.mod===m)?.why??"You don't have permission to export this data";
 const hidden=(m: string,n: number,what: string)=>`<tr><td colspan="5" class="bp-empty">${n} ${what}. ${esc(whyLeft(m))}, so the detail is not included.</td></tr>`;
 /* under a list: how many of the total it shows, and where the rest is */
 const shown=(n: number|undefined,of: number|undefined,what: string,where: string)=>!n?"":`<p class="bp-note">${n} of ${Math.max(n,of??n)} ${what} listed.${(of??n)>n?` The full list is in ${where}.`:""}</p>`;
 const riskRows=!items.risks?hidden("risk",M.aboveAppetite,"risks above appetite (watch level)"):items.risks.length?items.risks.map(r=>`<tr><td class="bp-id">${esc(r.id)}</td><td>${esc(r.title)}</td><td>${esc(r.owner)}</td><td>${esc(r.treat)}</td><td class="bp-ctr"><span class="bp-score">${Number(r.score)}</span></td></tr>`).join(""):`<tr><td colspan="5" class="bp-empty">No risks currently above appetite (watch level).</td></tr>`;
 const issRows=!items.issues?hidden("issues",M.openIssues,"open issues"):items.issues.length?items.issues.map(i=>`<tr><td class="bp-id">${esc(i.id)}</td><td>${esc(i.title)}</td><td><span class="bp-sev bp-sev-${String(i.sev||'').toLowerCase().replace(/[^a-z]/g,'')}">${esc(i.sev)}</span></td><td>${esc(i.owner)}</td><td>${esc(i.due)}</td></tr>`).join(""):`<tr><td colspan="5" class="bp-empty">No open issues.</td></tr>`;
 const audRows=!items.audits?hidden("audits",openAudits().length,"audits in progress"):items.audits.length?items.audits.map(a=>`<tr><td>${esc(a.name)}</td><td>${esc(a.fw)}</td><td>${esc(a.auditor)}</td><td>${esc(a.stage)}</td><td class="bp-ctr">${Number(a.progress)}%</td></tr>`).join(""):`<tr><td colspan="5" class="bp-empty">No audits in progress.</td></tr>`;
 const WORD: Record<string,string>={bad:"Needs action",warn:"Watch",good:"On track"};
 const kpi=(v: any,l: any,tone?: string)=>`<div class="bp-kpi${tone?' bp-kpi-'+tone:''}"><div class="bp-kpi-v">${v}</div><div class="bp-kpi-l">${l}</div>${tone&&WORD[tone]?`<div class="bp-kpi-s">${WORD[tone]}</div>`:""}</div>`;
 const css=`*{box-sizing:border-box;margin:0;padding:0}
  :root{--t:${T.b500};--t-d:${T.b700};--t-w:${T.b50};--ink:${T.ink};--mut:${T.mut};--line:${T.line};--line2:${T.line2};--ok:${T.ok};--warn:${T.warn};--bad:${T.bad}}
  html,body{background:${T.canvas};color:var(--ink);font-family:${T.font};font-size:13px;line-height:1.5;-webkit-font-smoothing:antialiased}
  .bp-toolbar{position:fixed;top:16px;right:16px;display:flex;gap:8px;z-index:50}
  .bp-btn{font:inherit;font-weight:600;font-size:13px;border:1px solid var(--line);background:#fff;color:var(--ink);border-radius:8px;padding:9px 14px;cursor:pointer;box-shadow:0 2px 8px rgba(16,24,40,.12)}
  .bp-btn.pri{background:var(--t);border-color:var(--t);color:#fff}
  .bp-sheet{max-width:860px;margin:22px auto;background:#fff;border-radius:14px;overflow:hidden;box-shadow:0 10px 40px rgba(16,24,40,.14)}
  .bp-cover{background:var(--t-d);color:#fff;padding:40px 44px 34px;-webkit-print-color-adjust:exact;print-color-adjust:exact}
  .bp-brand{display:flex;align-items:center;gap:11px;margin-bottom:26px}
  .bp-brand svg{width:30px;height:30px;flex:0 0 auto}
  .bp-brand b{font-size:16px;font-weight:600;letter-spacing:-.01em}
  .bp-cover h1{font-family:inherit;font-size:30px;font-weight:300;letter-spacing:-.02em;line-height:1.15;margin-bottom:8px}
  .bp-cover .bp-sub{font-size:14px;opacity:.9}
  .bp-chips{display:flex;gap:8px;margin-top:20px;flex-wrap:wrap}
  .bp-chip{font-size:12px;font-weight:600;background:rgba(255,255,255,.16);border:1px solid rgba(255,255,255,.28);border-radius:999px;padding:4px 11px}
  .bp-body{padding:34px 44px 40px}
  .bp-section{margin-bottom:26px;break-inside:avoid}
  .bp-h{display:flex;align-items:baseline;gap:9px;border-bottom:1.5px solid var(--t);padding-bottom:7px;margin-bottom:14px}
  .bp-h .n{font-family:inherit;font-size:13px;font-weight:600;color:var(--t)}
  .bp-h h2{font-family:inherit;font-size:16px;font-weight:600;letter-spacing:-.01em}
  .bp-lede{color:var(--mut);font-size:13px;margin-bottom:14px}
  .bp-kpis{display:grid;grid-template-columns:repeat(3,1fr);gap:10px}
  .bp-kpi{border:1px solid var(--line);border-radius:10px;padding:13px 15px;background:var(--line2)}
  .bp-kpi-v{font-family:inherit;font-size:26px;line-height:28px;font-weight:300;letter-spacing:-.02em}
  .bp-kpi-l{font-size:12px;color:var(--mut);margin-top:2px}
  .bp-kpi-bad .bp-kpi-v,.bp-kpi-bad .bp-kpi-s{color:var(--bad)}.bp-kpi-warn .bp-kpi-v,.bp-kpi-warn .bp-kpi-s{color:var(--warn)}.bp-kpi-good .bp-kpi-v,.bp-kpi-good .bp-kpi-s{color:var(--ok)}.bp-kpi-accent .bp-kpi-v{color:var(--t-d)}
  .bp-kpi-s{font-size:12px;font-weight:600;margin-top:4px}
  .bp-bar{display:flex;align-items:center;gap:12px;margin-bottom:9px}
  .bp-bar-l{flex:0 0 200px;font-size:13px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
  .bp-track{flex:1 1 auto;height:8px;background:var(--line2);border-radius:999px;overflow:hidden}
  .bp-fill{display:block;height:100%;background:var(--t);-webkit-print-color-adjust:exact;print-color-adjust:exact}
  .bp-bar-v{flex:0 0 90px;white-space:nowrap;text-align:right;font-weight:600;font-variant-numeric:tabular-nums;font-size:13px}
  table{border-collapse:collapse;width:100%;font-size:13px}
  .bp-table th{text-align:left;font-size:12px;font-weight:600;color:var(--mut);padding:7px 9px;border-bottom:1.5px solid var(--line)}
  .bp-table td{padding:8px 9px;border-bottom:1px solid var(--line2);vertical-align:top}
  .bp-id{font-weight:600;font-variant-numeric:tabular-nums;white-space:nowrap}
  .bp-ctr{text-align:center}
  .bp-score{display:inline-block;min-width:26px;text-align:center;font-weight:600;color:var(--bad)}
  .bp-empty{color:var(--mut);text-align:center;padding:14px}
  .bp-cov-table{border:1px solid var(--line);border-radius:10px;overflow:hidden}
  .bp-cov-table th,.bp-cov-table td{text-align:center}
  .bp-covh{font-size:12px!important;padding:8px 4px!important}
  .bp-rowh{text-align:left!important;font-size:12px!important;text-transform:none!important;letter-spacing:0!important;color:var(--ink)!important;font-weight:600;background:var(--line2);white-space:nowrap;padding:8px 10px!important;border-bottom:1px solid #fff}
  .bp-cov{font-weight:600;color:var(--t-d);padding:9px 4px;border:1px solid #fff;font-variant-numeric:tabular-nums;-webkit-print-color-adjust:exact;print-color-adjust:exact}
  .bp-na{background:var(--line2);color:var(--mut);font-weight:500}
  .bp-sev{font-weight:600;font-size:12px}.bp-sev-critical,.bp-sev-high{color:var(--bad)}.bp-sev-medium{color:var(--warn)}.bp-sev-low{color:var(--mut)}
  .bp-note{font-size:12px;color:var(--mut);margin-top:8px}
  .bp-foot{border-top:1px solid var(--line);margin-top:8px;padding-top:14px;font-size:12px;color:var(--mut)}
  .bp-foot b{color:var(--warn)}
  @media print{html,body{background:#fff}.bp-toolbar{display:none}.bp-sheet{box-shadow:none;border-radius:0;margin:0;max-width:none}.bp-section{break-inside:avoid}.bp-cover{break-after:avoid}@page{size:A4;margin:14mm}}`;
 packCss = css;
 const mark=`<svg viewBox="0 0 30 30" fill="none" aria-hidden="true"><rect x="2" y="2" width="20" height="20" rx="6" stroke="#fff" stroke-width="2.4"/><rect x="14" y="14" width="13" height="13" rx="4" fill="${T.mark}"/></svg>`;
 return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Selvara — Board &amp; Executive Security Pack</title>${tab?"":`<style>${css}</style>`}</head><body>
  <div class="bp-toolbar"><button class="bp-btn pri"${tab?"":` onclick="window.print()"`}>Print / Save as PDF</button></div>
  <div class="bp-sheet">
   <div class="bp-cover"><div class="bp-brand">${mark}<b>Selvara</b></div>
     <h1>Board &amp; Executive Security Pack</h1>
     <div class="bp-sub">Overall security, risk &amp; compliance posture</div>
     <div class="bp-chips"><span class="bp-chip">Draft for review</span><span class="bp-chip">Confidential</span><span class="bp-chip">Prepared by ${esc(ME.name)}</span><span class="bp-chip">${esc(dateStr)}</span></div>
   </div>
   <div class="bp-body">
     <div class="bp-section"><div class="bp-h"><span class="n">1</span><h2>Executive summary</h2></div>
       <p class="bp-lede">${M.overdueControls} control${M.overdueControls===1?'':'s'} failing and ${M.openIssues} open issue${M.openIssues===1?'':'s'} need attention; ${M.aboveAppetite} risk${M.aboveAppetite===1?'':'s'} sit above the risk appetite (watch level). ${M.compliance===null?`Weighted compliance is not available: ${M.complianceAbout.toLowerCase()}`:`Weighted compliance stands at ${M.compliance}%`}.</p>
       <div class="bp-kpis">${kpi(pctText(M.compliance),'Weighted compliance. '+M.complianceAbout,'accent')}${kpi(M.openRisks,'Open risks, '+M.aboveAppetite+' above appetite (watch level)',M.aboveAppetite?'warn':undefined)}${kpi(M.overdueControls,'Controls failing',M.overdueControls?'bad':undefined)}${kpi(M.openIssues,'Open issues')}${kpi(M.upcomingAudits,'Upcoming audits','accent')}${kpi(M.vendorDue,'Vendor reviews due',M.vendorDue?'warn':undefined)}</div>
     </div>
     <div class="bp-section"><div class="bp-h"><span class="n">2</span><h2>Framework readiness</h2></div>${fwBars}</div>
     <div class="bp-section"><div class="bp-h"><span class="n">3</span><h2>Control coverage</h2></div>
       <p class="bp-lede">Implemented %, framework × control category. Each cell is controls passing ÷ controls mapped to that framework in that category; “—” means no mapped controls.</p>
       <div class="bp-cov-table"><table><thead>${covHead}</thead><tbody>${covBody}</tbody></table></div>
     </div>
     <div class="bp-section"><div class="bp-h"><span class="n">4</span><h2>Risks above appetite (watch level)</h2></div>
       <p class="bp-lede">${RISK_APPETITE_LABEL}: ${RISK_APPETITE}. An open risk whose current score is ${RISK_APPETITE} or more needs treatment. Separately, Board approval is needed to accept a residual score above ${RISK_BOARD_THRESHOLD}: that is the most that can be accepted without the Board.</p>
       <table class="bp-table"><thead><tr><th>ID</th><th>Risk</th><th>Owner</th><th>Treatment</th><th class="bp-ctr">Current</th></tr></thead><tbody>${riskRows}</tbody></table>${shown(items.risks?.length,items.of?.risks,'risks above appetite','Risk register')}</div>
     <div class="bp-section"><div class="bp-h"><span class="n">5</span><h2>Open issues</h2></div>
       <table class="bp-table"><thead><tr><th>ID</th><th>Issue</th><th>Severity</th><th>Owner</th><th>Due</th></tr></thead><tbody>${issRows}</tbody></table>${shown(items.issues?.length,items.of?.issues,'open issues','Issues')}</div>
     <div class="bp-section"><div class="bp-h"><span class="n">6</span><h2>Audits in motion</h2></div>
       <table class="bp-table"><thead><tr><th>Audit</th><th>Framework</th><th>Auditor</th><th>Stage</th><th class="bp-ctr">Progress</th></tr></thead><tbody>${audRows}</tbody></table></div>
     <div class="bp-foot"><b>Draft only.</b> This pack is generated from the current Selvara workspace${API_ON?"":" and contains sample data"}. Compliance and risk outputs require review and approval by qualified compliance, legal or risk personnel before use or distribution. Generated ${esc(dateStr)} · Information Security — Confidential.</div>
   </div>
  </div></body></html>`;
}

/** The tab variant: give the opened board pack its styles, the bar widths and cell shades, and the print button. Runs in the
 *  app (same origin as the blob: tab), so nothing in the tab is inline script or inline style. Returns false if the tab is
 *  not ready or not reachable. */
export function applyBoardPack(w: Window): boolean {
  let doc: Document;
  try { doc = w.document; if (!doc?.body || !doc.querySelector(".bp-sheet")) return false; } catch { return false; }
  const Sheet = (w as unknown as { CSSStyleSheet: typeof CSSStyleSheet }).CSSStyleSheet;
  const sheet = new Sheet(); sheet.replaceSync(packCss); doc.adoptedStyleSheets = [sheet];
  doc.querySelectorAll<HTMLElement>("[data-w]").forEach((el) => { const v = Number(el.dataset.w); if (v >= 0 && v <= 100) el.style.width = `${v}%`; });
  doc.querySelectorAll<HTMLElement>("[data-bg]").forEach((el) => { const v = el.dataset.bg || ""; if (/^#[0-9a-f]{6}$/i.test(v)) el.style.background = v; });
  doc.querySelector(".bp-btn")?.addEventListener("click", () => w.print());
  return true;
}
