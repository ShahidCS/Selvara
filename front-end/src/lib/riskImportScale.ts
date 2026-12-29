/* The scale of the scores in a risk import (owner decision 2026-12-29). The person says which scale the file's scores use; one scale applies
 * to the whole file; every score whose stored value differs from what the file says is marked and counted before the import is confirmed,
 * and recorded with it. The wizard, the server (server/ws/risk.ts) and the demonstration use the same conversion, so the server can check
 * each converted score against what was written. Pure, no state. */
export const IMPORT_SCALES = ["1-3", "1-5", "1-10"] as const;
/** "none": the file has no score written as a number (High, Medium and Low have one meaning on every scale). */
export type ImportScale = (typeof IMPORT_SCALES)[number] | "none";
export const isImportScale = (v: unknown): v is ImportScale => v === "none" || (IMPORT_SCALES as readonly unknown[]).includes(v);
export const IMPORT_SCALE_LABEL: Record<ImportScale, string> = { "1-3": "1 to 3", "1-5": "1 to 5", "1-10": "1 to 10", none: "No scores written as numbers" };
const TOP: Record<ImportScale, number> = { "1-3": 3, "1-5": 5, "1-10": 10, none: 0 };

export const SCORE_KEYS = ["l", "i", "rl", "ri"] as const;
export type ScoreKey = (typeof SCORE_KEYS)[number];
const SCORE_LABEL: Record<ScoreKey, string> = { l: "likelihood", i: "impact", rl: "residual likelihood", ri: "residual impact" };
/** The converted scores of one row, each as the file writes it. */
export type WrittenScores = Partial<Record<ScoreKey, string>>;

export const IMPORT_SCALE_MISSING = "Choose the scale of the scores in the file, then import again. If you do not see that choice, reload the page first.";
export const IMPORT_SCALE_MISMATCH = "A converted score does not match the scale chosen for this file. Check the rows again, then import.";

const TEXT_SCORES: Record<string, number> = { "very low": 1, low: 1, minimal: 1, negligible: 1, insignificant: 1, rare: 1, "very unlikely": 1, minor: 2, unlikely: 2, medium: 3, moderate: 3, possible: 3, high: 4, major: 4, likely: 4, "very high": 5, critical: 5, severe: 5, extreme: 5, catastrophic: 5, "almost certain": 5, certain: 5 };
export function textScore(v: unknown): number | null {
  const s = String(v == null ? "" : v).toLowerCase().trim();
  return Object.prototype.hasOwnProperty.call(TEXT_SCORES, s) ? TEXT_SCORES[s] : null;
}
const NUM_RE = /^\s*-?\d+(\.\d+)?\s*$/;
/** The number a score cell holds, or null (a word, empty, anything else). */
export const numberScore = (v: unknown): number | null => { const s = String(v == null ? "" : v); return NUM_RE.test(s) ? parseFloat(s) : null; };
const c15 = (n: number) => Math.max(1, Math.min(5, n));

/** A written score on the 1 to 5 scale: a word by its meaning, a number by the file's scale. Null: not a score, or above the scale. */
export function toFive(v: unknown, scale: ImportScale): number | null {
  const t = textScore(v); if (t != null) return t;
  const n = numberScore(v); if (n == null || n > TOP[scale]) return null;
  if (scale === "1-3") return c15(Math.round(1 + (n - 1) * 2));
  return c15(scale === "1-10" ? Math.ceil(n / 2) : Math.round(n));
}
/** Whether storing `v` as `stored` changes what the file says. */
export const isConverted = (v: unknown, stored: number): boolean => numberScore(v) !== stored;

/** What the file's score cells hold: the highest number, and how many are above `scale` with the first of them. */
export function scoreRange(cells: readonly { v: unknown; row: number }[], scale: ImportScale | ""): { max: number | null; above: number; first: { v: string; row: number } | null } {
  let max: number | null = null, above = 0; let first: { v: string; row: number } | null = null;
  for (const c of cells) {
    const n = numberScore(c.v); if (n == null) continue;
    if (max == null || n > max) max = n;
    if (scale && n > TOP[scale]) { above++; if (!first || c.row < first.row) first = { v: String(c.v).trim(), row: c.row }; }
  }
  return { max, above, first };
}
export const aboveScaleText = (above: number, first: { v: string; row: number }, scale: ImportScale) =>
  `${above === 1 ? "1 score is" : `${above} scores are`} above the ${IMPORT_SCALE_LABEL[scale]} scale (first: ${first.v} in row ${first.row}). Choose another scale, or correct the file and choose it again.`;

/** "Scores converted to the 1 to 5 scale: residual likelihood 2 to 3, residual impact 3 to 5"; "" when none was. */
export function convertedText(was: WrittenScores | undefined, now: Record<ScoreKey, number>): string {
  const parts = SCORE_KEYS.filter((k) => was?.[k] !== undefined).map((k) => `${SCORE_LABEL[k]} ${was![k]} to ${now[k]}`);
  return parts.length ? `Scores converted to the 1 to 5 scale: ${parts.join(", ")}` : "";
}
export const convertedCount = (rows: readonly { was?: WrittenScores }[]): number => rows.reduce((n, r) => n + Object.keys(r.was ?? {}).length, 0);
/** The log's words for the file's scale and how many scores were converted. */
export const scaleLogText = (scale: ImportScale | undefined, converted: number) =>
  !scale ? "" : `; score scale: ${IMPORT_SCALE_LABEL[scale].toLowerCase()}, ${converted} score${converted === 1 ? "" : "s"} converted`;
/** The converted scores a row was sent with, checked: each must give the row's own score on the file's scale. Null: one does not. */
export function checkedWritten(v: unknown, now: Record<ScoreKey, number>, scale: ImportScale): WrittenScores | null {
  const x = v && typeof v === "object" ? (v as Record<string, unknown>) : {}; const out: WrittenScores = {};
  for (const k of SCORE_KEYS) {
    if (x[k] === undefined) continue;
    const s = String(x[k]).trim().slice(0, 40); if (toFive(s, scale) !== now[k]) return null;
    if (isConverted(s, now[k])) out[k] = s;
  }
  return out;
}
/** Why these rows cannot be imported with this scale, or null: a file with scores names its scale, and each converted score matches it. */
export function importScaleBlock(rows: readonly (Partial<Record<ScoreKey, unknown>> & { was?: unknown })[], scale: unknown): string | null {
  if (!isImportScale(scale)) return scale !== undefined || rows.some((r) => SCORE_KEYS.some((k) => r[k] !== undefined)) ? IMPORT_SCALE_MISSING : null;
  return rows.some((r) => !checkedWritten(r.was, { l: Number(r.l), i: Number(r.i), rl: Number(r.rl), ri: Number(r.ri) }, scale)) ? IMPORT_SCALE_MISMATCH : null;
}
