/* Risk data layer (UI review v0.4 B1, finding C2-36): the scores, rating bands and appetite that every count uses, and the normaliser that runs
 * when risks load (lib/data.ts for the demonstration seed, services/ws.ts for the server's rows) instead of when the Risk module renders. A count
 * of risks above appetite is therefore the same on the Overview, Reports, the board pack and the Risk dashboard, whichever page was opened first.
 * No app state is imported here, so the data loader can use it without an import cycle. lib/risk.ts re-exports everything for the modules. */
import refs from "@/data/riskRef.json";
import { nowStamp } from "./format";
import { riskStatusNow, type RiskAcceptRules, type RiskAwaits } from "./rulesWs";

/* eslint-disable @typescript-eslint/no-explicit-any */
const clone = <T,>(x: T): T => JSON.parse(JSON.stringify(x));
const PRODUCTION = (process.env.NEXT_PUBLIC_API_MODE || "mock") === "http"; // production fills RISK_ENT from the server (services/ws.ts)

/** The fields the scoring helpers read (the risk register rows themselves are untyped seed data). */
type RiskRow = { status?: string; cat?: string; l: number; i: number; cl?: number; ci?: number; rl: number; ri: number };
/** Open: not Accepted or Closed. An Expired risk (its acceptance ran out, GAP-033) is open again. */
export const riskOpen = (r: RiskRow) => r.status !== "Accepted" && r.status !== "Closed";
export const sInh = (r: RiskRow) => r.l * r.i;
export const sCur = (r: RiskRow) => (r.cl || r.l) * (r.ci || r.i);
export const sRes = (r: RiskRow) => r.rl * r.ri;

export const RISK_APPETITE = 11;
/** Phase 4d (review item 8): the company's appetite per risk category (governance settings `risk.appetite.*`), filled from GET ws/data/risk
 *  in production; Moderate (11) for a category it does not name and in the demonstration. */
const APPETITE_BY_CAT: Record<string, number> = {};
export function setAppetite(m: Record<string, unknown> | null | undefined) {
  for (const k of Object.keys(APPETITE_BY_CAT)) delete APPETITE_BY_CAT[k];
  for (const [k, v] of Object.entries(m ?? {})) if (typeof v === "number" && Number.isInteger(v) && v >= 1 && v <= 25) APPETITE_BY_CAT[k] = v;
}
export const appetiteFor = (cat?: string) => (cat && APPETITE_BY_CAT[cat]) || RISK_APPETITE;
/** The company's acceptance settings, as GET ws/data/risk sends them in production; null in the demonstration, which keeps its own rules. */
let ACCEPT_RULES: RiskAcceptRules | null = null;
export const setAcceptRules = (m: RiskAcceptRules | null | undefined) => { ACCEPT_RULES = m ?? null; };
export const acceptRules = () => ACCEPT_RULES;
/** Whether a risk's own owner may accept it, and for how long an acceptance lasts at most: the company's settings, or the demonstration's rule. */
export const ownerMayAccept = (): RiskAcceptRules["ownerMay"] => ACCEPT_RULES?.ownerMay ?? "never";
export const acceptMonths = () => ACCEPT_RULES?.months ?? 12;
/** What the person who recorded an acceptance is told: whose decision it waits for. */
export const riskAcceptRecordedText = (k: RiskAwaits | undefined): string => (k === "board" ? "Board evidence recorded. Someone else now verifies it."
  : `Acceptance recorded. It waits for ${k === "committee" ? "the Risk Committee" : k === "concurrence" ? "the second line to concur" : "a second person's approval"}.`);
/** One definition everywhere (Risk dashboard, Overview, Reports, board pack, posture brief): an open risk whose current score is at or above
 *  the appetite of its category. */
export const aboveAppetite = (r: RiskRow) => riskOpen(r) && sCur(r) >= appetiteFor(r.cat);

/** What a waiting acceptance waits for, by its kind: the Risk Committee, a second person, the second line's concurrence, or the check of the
 *  Board evidence. The one wording for the risk's page, its lists and the export. */
export const riskAcceptWaits = (p: any): string => (p.second ? (p.second === "committee" ? "Awaiting the Risk Committee" : "Awaiting a second approval") : p.ownerAccepted === "concurrence" ? "Awaiting second-line concurrence" : "Awaiting evidence verification");
/** What riskAcceptWaits says while an acceptance waits, "Effective" for one in force, or "". For display. */
export const riskAcceptState = (r: any): string => (r.pendingAcceptance ? riskAcceptWaits(r.pendingAcceptance) : r.acceptance ? "Effective" : "");

export type BandName = "Low" | "Medium" | "High" | "Extreme";
export interface RBand { name: BandName; lo: number; hi: number; col: string; pill: string }
/* ISO 27005 rating bands on a 5x5 scale: Low <=5, Medium 6-10, High 11-19, Extreme 20-25 */
export const RBANDS: RBand[] = [
  { name: "Low", lo: 1, hi: 5, col: "#217A4A", pill: "ok" },
  { name: "Medium", lo: 6, hi: 10, col: "#846200", pill: "warn" },
  { name: "High", lo: 11, hi: 19, col: "#A34708", pill: "high" },
  { name: "Extreme", lo: 20, hi: 25, col: "#B4231E", pill: "bad" },
];
export const rband = (score: number): RBand => RBANDS.find((b) => score >= b.lo && score <= b.hi) || RBANDS[0];

export const ACCEPT_AUTH = refs.ACCEPT_AUTH as Record<string, string>;

export interface RiskEnt { id: string; title: string; owner: string; kids: string[] }
export const RISK_ENT: RiskEnt[] = PRODUCTION ? [] : clone(refs.RISK_ENT);

export const todayIso = () => nowStamp().slice(0, 10);

/** Fill defaults the prototype derived lazily (idempotent: `_n` marks a normalised risk). Also used by the import wizard. */
export function riskNorm(r: any) {
  if (r._n) return;
  if (r.cl == null) r.cl = Math.max(r.rl, r.l - 1);
  if (r.ci == null) r.ci = Math.max(r.ri, r.i - 1);
  if (!r.register) r.register = "Information Security";
  if (!r.review) r.review = r.status === "In review" ? "Submitted" : "Approved";
  const ent = RISK_ENT.find((e) => e.kids.includes(r.id));
  if (ent && !r.parent) r.parent = { id: ent.id, title: ent.title };
  if (!r.history) r.history = [{ ts: r.identified || todayIso(), by: r.owner, a: "Risk identified and entered" }, { ts: r.reviewed || todayIso(), by: r.owner, a: "Reviewed; scores confirmed" }];
  if (r.status === "Accepted" && !r.acceptance) {
    const need = ACCEPT_AUTH[rband(sRes(r)).name];
    const t = new Date(r.reviewed || todayIso()).getTime();
    /* source threw RangeError on an unparsable date; fall back to today instead */
    const base = Number.isNaN(t) ? Date.now() : t;
    const until = new Date(base + 300 * 864e5).toISOString().slice(0, 10);
    r.acceptance = { by: need, at: r.reviewed || todayIso(), until, note: "Residual within appetite; accepted by management pending next annual review.", comp: "Monitored under continuity and third-party controls.", required: need };
  }
  /* GAP-033: an acceptance past its date makes the risk Expired (the server's sweep does the same and audits it) */
  if (riskStatusNow(r, todayIso()) === "Expired") {
    r.status = "Expired"; if (r.acceptance) r.acceptance.expiredLogged = true;
    r.history.push({ ts: todayIso(), by: "System", a: `Acceptance expired on ${r.acceptance?.until}; the risk is Expired: accept it again or reopen it` });
  }
  r._n = true;
}
/** Normalises a freshly loaded list of risks in place and returns it (the loaders call this; adding a risk calls riskNorm itself). */
export const riskNormRows = <T,>(rows: T[]): T[] => { rows.forEach(riskNorm); return rows; };
