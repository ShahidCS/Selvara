/* WS6: the changes between two versions of a text, line by line (the policy viewer shows an approver what changed since the previous
   version). A longest-common-subsequence diff over lines; a pair of texts too large for it is shown as every old line removed and every new
   line added, which is still exact. */
export type DiffOp = "same" | "add" | "del";
export interface DiffLine { op: DiffOp; text: string }

/** Lines compared at most (the table is old x new cells). */
const MAX_CELLS = 4_000_000;
const linesOf = (s: string) => (s === "" ? [] : s.replace(/\r\n?/g, "\n").split("\n"));

export function lineDiff(before: string, after: string): DiffLine[] {
  const a = linesOf(before), b = linesOf(after);
  if (a.length * b.length > MAX_CELLS) return [...a.map((text) => ({ op: "del" as const, text })), ...b.map((text) => ({ op: "add" as const, text }))];
  // lcs[i][j]: the longest common subsequence of a[i..] and b[j..]
  const w = b.length + 1; const lcs = new Uint32Array((a.length + 1) * w);
  for (let i = a.length - 1; i >= 0; i--) for (let j = b.length - 1; j >= 0; j--) {
    lcs[i * w + j] = a[i] === b[j] ? lcs[(i + 1) * w + j + 1] + 1 : Math.max(lcs[(i + 1) * w + j], lcs[i * w + j + 1]);
  }
  const out: DiffLine[] = []; let i = 0, j = 0;
  while (i < a.length && j < b.length) {
    if (a[i] === b[j]) { out.push({ op: "same", text: a[i] }); i++; j++; }
    else if (lcs[(i + 1) * w + j] >= lcs[i * w + j + 1]) out.push({ op: "del", text: a[i++] });
    else out.push({ op: "add", text: b[j++] });
  }
  while (i < a.length) out.push({ op: "del", text: a[i++] });
  while (j < b.length) out.push({ op: "add", text: b[j++] });
  return out;
}
/** How many lines were added and removed. */
export function diffCounts(d: DiffLine[]): { added: number; removed: number } {
  let added = 0, removed = 0; for (const x of d) { if (x.op === "add") added++; else if (x.op === "del") removed++; }
  return { added, removed };
}
