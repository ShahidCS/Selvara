/* What the engagement report holds, section by section: the server's file, the demonstration's file and the report on the screen are built from
   this one list, so they say the same. `cell` marks a value a person typed (lib/reportPacks.ts packText), so the file is checked for
   secret-looking values; the screen passes the value through. */
import { auditPeriodText } from "./rulesWs";

export interface ReportSection { title: string; lines: string[] }
type Cell = (ref: string, header: string, v: unknown) => string;
export interface ReportTest { id: string; ctrl: string; procedure?: string; population?: number; sample?: number; seed?: string; picked?: number[]; result?: string; note?: string; by?: string; at?: string; /** who recorded the result, and when */ resultBy?: string; resultAt?: string }
interface ReportVerdict { verdict: string; comment: string; by: string; at: string; ver: number }
export interface ReportSource {
  id: string; fw: string; auditor: string; stage: string; scope: string; type?: string; periodFrom?: string; periodTo?: string; access?: { auditor?: string };
  pbc?: { id: string; item: string; owner: string; status: string }[]; irs?: { id: string; item: string; status: string; response?: string }[]; tests?: ReportTest[];
  verdicts?: Record<string, ReportVerdict & { /** given earlier by other auditors: management's report only */ before?: ReportVerdict[] }>;
  /** the reader is an auditor to whom an earlier auditor's work was not handed over */ earlierHeld?: boolean;
  findings?: { id: string; title: string; sev: string; status: string; rec?: string; issue?: string }[];
}
export const EARLIER_LEFT_OUT = "Left out of this report: an earlier auditor's work that the company did not hand over";
export const RESULT_PENDING = "sample drawn, result not recorded yet";
/** A control test in one line; an older test has no procedure, sample or author. */
const testLine = (x: ReportTest, cell: Cell) => [`${x.id} ${x.ctrl}: ${x.result ?? RESULT_PENDING}`, x.procedure ? `Procedure: ${cell(x.id, "Procedure", x.procedure)}` : "",
  x.population ? `Sample ${x.sample} of ${x.population}, items ${(x.picked ?? []).join(", ")} (seed ${x.seed})` : "", x.note ? `Note: ${cell(x.id, "Note", x.note)}` : "", x.by ? `By ${x.resultBy ?? x.by}, ${x.resultAt ?? x.at}` : ""].filter(Boolean).join(". ");
const verdictLine = (id: string, v: ReportVerdict, cell: Cell) => `${id} (version ${v.ver}): ${v.verdict}${v.comment ? `. Comment: ${cell(id, "Comment", v.comment)}` : ""}. By ${v.by}, ${v.at}`;
/** The sections, over the records the reader sees. Draft findings are left out and counted. */
export function engagementReport(a: ReportSource, cell: Cell): ReportSection[] {
  const findings = a.findings ?? []; const drafts = findings.filter((f) => f.status === "Draft").length; const some = (lines: string[]) => (lines.length ? lines : ["None"]);
  return [
    { title: "Engagement", lines: [`Framework: ${cell(a.id, "Framework", a.fw)}. Auditor: ${cell(a.id, "Auditor", a.auditor)}${a.access?.auditor ? ` (${cell(a.id, "Lead auditor", a.access.auditor)})` : ""}. Stage: ${a.stage}.`,
      `Type and period: ${a.type ? auditPeriodText(a.type, a.periodFrom ?? "", a.periodTo ?? "") : "not set"}`, `Scope: ${cell(a.id, "Scope", a.scope)}`, ...(a.earlierHeld ? [EARLIER_LEFT_OUT] : [])] },
    { title: "Requests (PBC)", lines: some((a.pbc ?? []).map((x) => `${x.id} ${cell(x.id, "Request", x.item)} — ${cell(x.id, "Owner", x.owner)}, ${x.status}`)) },
    { title: "Information requests", lines: some((a.irs ?? []).map((x) => `${x.id} ${cell(x.id, "Information request", x.item)} — ${x.status}${x.response ? `: ${cell(x.id, "Response", x.response)}` : ""}`)) },
    { title: "Control tests", lines: some((a.tests ?? []).map((x) => testLine(x, cell))) },
    { title: "Evidence verdicts", lines: some(Object.entries(a.verdicts ?? {}).flatMap(([id, v]) => [verdictLine(id, v, cell), ...(v.before ?? []).map((y) => `Earlier: ${verdictLine(id, y, cell)}`)])) },
    { title: "Findings", lines: [...some(findings.filter((f) => f.status !== "Draft").map((f) => `${f.id} [${f.sev}] ${cell(f.id, "Finding", f.title)} — ${f.status}${f.issue ? `, issue ${f.issue}` : ""}${f.rec ? `. Recommendation: ${cell(f.id, "Recommendation", f.rec)}` : ""}`)),
      `Draft findings left out of this report: ${drafts}`] },
  ];
}
/** The sections as the lines of the text file. */
export const reportLines = (sections: ReportSection[]): string[] => sections.flatMap((s) => [s.title, ...s.lines.map((l) => `  ${l}`), ""]);
