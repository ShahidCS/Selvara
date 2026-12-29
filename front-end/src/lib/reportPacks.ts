/* What each report holds, and so which export permissions it needs: a report pack follows the export permission of the data it holds (owner
   decision of 2026-12-29). Shared by the server (server/ws/packs.ts, which decides) and the browser (which shows why a pack is not offered,
   and the demonstration's service).
   - An area is a module whose records or named items the file contains. The person needs the export permission of every area
     (lib/exportPolicy.ts canExportModule; Team & Rules > Export permissions).
   - Totals that the person's Overview already shows them (counts, percentages) need no extra permission: `totals` says which.
   - A pack asks for one fresh confirmation when the company's step-up list holds any of the table exports it repeats (`exports`). */
import { canExportModule, EXPORT_MODULES, roleOpens, type ExportSettings } from "./exportPolicy";
import { needsStepUp } from "./exportDatasets";
import { FLAG_LOCATIONS_MAX, findSecretCells, type FlagLocation } from "./exportFlags";
import { ISSUE_SEVERITIES, reportRoleBlock } from "./rulesWs";

export interface PackArea { /** the module (lib/exportPolicy.ts EXPORT_MODULES) */ mod: string; /** the table exports whose step-up decision counts for it */ exports: readonly string[]; /** what the file holds of it */ holds: string }
export interface ReportPack { /** its id in a step-up's purpose (`export:<id>`) and on a flagged export */ id: string; label: string; areas: readonly PackArea[]; totals?: string }

const RISK = (holds: string): PackArea => ({ mod: "risk", exports: ["risks"], holds });
const ISSUES = (holds: string): PackArea => ({ mod: "issues", exports: ["issues"], holds });
/** The packs of the Reports page, by their name in the catalogue (lib/rulesWs.ts REPORT_CATALOGUE). */
export const REPORT_PACKS: Readonly<Record<string, ReportPack>> = {
  "Executive security posture": { id: "report-executive-posture", label: "Executive security posture", totals: "controls by status",
    areas: [RISK("up to 10 risks above appetite, with title, score, owner and treatment"), ISSUES("the 10 most severe overdue issues and every critical open one, with title, severity, owner and due date")] },
  "ISO 27001 Statement of Applicability": { id: "report-statement-of-applicability", label: "ISO 27001 Statement of Applicability",
    areas: [{ mod: "frameworks", exports: ["framework-requirements"], holds: "every requirement with its applicability, justification and status" }, { mod: "controls", exports: ["controls"], holds: "the linked controls and their owners" }] },
  "Risk register export": { id: "report-risk-register", label: "Risk register export", areas: [RISK("the whole register")] },
  "Access recertification pack": { id: "report-access-recertification", label: "Access recertification pack", areas: [{ mod: "access", exports: ["access"], holds: "every reviewed account and every active grant, with the person" }] },
  "Vendor risk summary": { id: "report-vendor-risk", label: "Vendor risk summary", areas: [{ mod: "vendors", exports: ["vendors"], holds: "every vendor with its tier, score and gate" }] },
};
/** The board pack (Overview). An area the person may not export stays in the pack as a total, never as named items. */
export const BOARD_PACK: ReportPack = { id: "report-board-pack", label: "Board & executive pack", totals: "readiness, coverage and the counts of the person's Overview",
  areas: [RISK("up to 8 risks above appetite, with title, owner and treatment"), ISSUES("the 8 most severe open issues and every critical one, with title and owner"), { mod: "audits", exports: ["audits"], holds: "the audits in progress, with their auditor" }] };
/** The report of one audit engagement (Audits). */
export const ENGAGEMENT_REPORT: ReportPack = { id: "report-engagement", label: "Engagement report", areas: [{ mod: "audits", exports: ["audits"], holds: "the engagement with its type and period, requests, information requests, control tests, evidence verdicts and findings" }] };
/** The documents of Controls and Frameworks (lib/reportDocs.ts), by the audit action that records each. Each repeats what a table's Export gives,
 *  so it needs the permission of that table's module and is confirmed when the step-up list holds that table's export. */
export const DOCUMENT_PACKS = {
  "controls.soa.exported": { id: "document-control-list", label: "Control list", areas: [{ mod: "controls", exports: ["controls"], holds: "every control with its owner, status and frameworks" }] },
  "controls.matrix.exported": { id: "document-framework-matrix", label: "Cross-framework matrix", areas: [{ mod: "controls", exports: ["controls-matrix"], holds: "the controls mapped to the chosen frameworks, with the requirements" }] },
  "control.workpaper.exported": { id: "document-workpaper", label: "Control workpaper", areas: [{ mod: "controls", exports: ["controls", "control-tests"], holds: "one control with its owner, attestation and tests" }] },
  "framework.gap.exported": { id: "document-gap-assessment", label: "Gap assessment", areas: [{ mod: "frameworks", exports: ["framework-requirements"], holds: "the requirements not met, with their mapped controls and the reasons for not applicable" }] },
} as const satisfies Record<string, ReportPack>;
export type DocumentAction = keyof typeof DOCUMENT_PACKS;
export const packOf = (name: string): ReportPack | null => (Object.hasOwn(REPORT_PACKS, name) ? REPORT_PACKS[name] : null);
const documentPage = (id: string) => { const p = Object.values<ReportPack>(DOCUMENT_PACKS).find((x) => x.id === id); return p ? `/ws/${p.areas[0].mod}` : null; };
/** The page a pack is generated on, by its id (a flagged export's notice links there); null: not a pack. */
export const packPage = (id: string): string | null => (id === BOARD_PACK.id ? "/ws/overview" : id === ENGAGEMENT_REPORT.id ? "/ws/audits" : documentPage(id) ?? (Object.values(REPORT_PACKS).some((p) => p.id === id) ? "/ws/reports" : null));

export const areaLabel = (mod: string) => EXPORT_MODULES.find((m) => m.id === mod)?.label ?? mod;
const list = (xs: readonly string[]) => (xs.length < 2 ? xs.join("") : `${xs.slice(0, -1).join(", ")} and ${xs[xs.length - 1]}`);
export const areasText = (areas: readonly PackArea[]) => list(areas.map((a) => areaLabel(a.mod)));
/** The areas of a pack this role may export now, and those it may not. */
export function packAreas(pack: ReportPack, settings: ExportSettings | null | undefined, role: string, tier?: "standard" | "regulated"): { may: PackArea[]; not: PackArea[] } {
  const may = pack.areas.filter((a) => canExportModule(settings, role, a.mod, tier)); return { may, not: pack.areas.filter((a) => !may.includes(a)) };
}
/** Why this role may not have the pack, or null: the areas of its data they may not export. */
export function packBlock(pack: ReportPack, settings: ExportSettings | null | undefined, role: string, tier?: "standard" | "regulated"): string | null {
  const { not } = packAreas(pack, settings, role, tier);
  return not.length ? `This report holds data from ${areasText(not)}, which you don't have permission to export. A company admin decides who may export (Team & Rules › Export permissions).` : null;
}
/** Whether these areas need a fresh confirmation, by the company's step-up list. */
export const areasNeedStepUp = (areas: readonly PackArea[], stepUp: unknown): boolean => areas.some((a) => a.exports.some((id) => needsStepUp(stepUp, id)));

/** Why a schedule is held (never delivered), or null. A schedule delivers with the rights of the person who set it up, as they are at the time:
 *  they must still be an active member who may generate reports and export every area of the pack. `saver`: null when they left or are suspended. */
export function scheduleHold(name: string, saver: { name: string; role: string } | null, by: string, settings: ExportSettings | null | undefined, tier?: "standard" | "regulated"): string | null {
  const pack = packOf(name); if (!pack) return "This report is no longer available.";
  if (!saver) return `${by} set it up and is no longer an active member.`;
  if (reportRoleBlock(saver.role.replace(/2$/, ""))) return `${saver.name} set it up and can no longer generate reports.`;
  const { not } = packAreas(pack, settings, saver.role, tier);
  return not.length ? `${saver.name} set it up and may no longer export ${areasText(not)}.` : null;
}

/** The records and named items a report holds, as the check for secret-looking values reads them: `ref` is the record a value is in (its id). */
export interface PackRow { ref?: string; cells: Record<string, unknown> }
/** A generated file. `rest`: what a text file holds outside its listed rows (or a table's own heading lines), line by line as in the file. */
export interface PackFile { fileName: string; type: string; content: string; rows: PackRow[]; rest?: string }
/** A table's rows as the check reads them: each record by its reference (the first column unless `ref` says otherwise), its cells by header. */
export const tableRows = (head: string[], rows: unknown[][], ref: (r: unknown[]) => unknown = (r) => r[0]): PackRow[] => rows.map((r) => ({ ref: String(ref(r) ?? ""), cells: Object.fromEntries(head.map((h, i) => [h, r[i]])) }));
/** Builds a text file and the list of its values together, so what is listed for the check is what the file holds. A value a person typed goes
 *  through `cell` (the record it is in, what it is); anything else stays in `rest`, checked as lines of the file. */
export function packText() {
  const values: string[] = []; const rows: PackRow[] = []; const last = new Map<string, PackRow>();
  const fill = (text: string, by: (v: string) => string) => text.replace(/\u0001(\d+)\u0001/g, (m, i) => (Number(i) < values.length ? by(values[Number(i)]) : m));
  return {
    cell(ref: string, header: string, v: unknown): string {
      const s = String(v ?? ""); let row = last.get(ref); if (!row || Object.hasOwn(row.cells, header)) { row = { ref, cells: {} }; rows.push(row); last.set(ref, row); } row.cells[header] = s;
      values.push(s); return `\u0001${values.length - 1}\u0001`;
    },
    file: (fileName: string, text: string, type = "text/plain"): PackFile => ({ fileName, type, content: fill(text, (v) => v), rest: fill(text, (v) => `…${"\n".repeat(v.split("\n").length - 1)}`), rows }),
  };
}
/** The secret-looking values of a report, and where each is: in a listed record, or on a line of the file outside them (`rest`, read a line at a
 *  time, so words on two lines are never read as one value). Both are always checked: an "Allow once" covers only the places it named. */
export function packSecrets(rows: readonly PackRow[], file?: { label: string; rest?: string }): { count: number; locations: FlagLocation[] } {
  const find = (xs: readonly PackRow[]) => findSecretCells([...new Set(xs.flatMap((x) => Object.keys(x.cells)))].map((header) => ({ header, value: () => "" })), xs.map((x) => ({ id: x.ref })), xs.map((x) => x.cells));
  const listed = find(rows); if (!file?.rest) return listed;
  const lines = find([{ ref: file.label, cells: Object.fromEntries(file.rest.split("\n").map((l, i) => [`Line ${i + 1}`, l])) }]);
  return { count: lines.count + listed.count, locations: [...lines.locations, ...listed.locations].slice(0, FLAG_LOCATIONS_MAX) };
}
/** What the audit entry says of a report: its rows, its data areas, and whether a confirmation or an "Allow once" applied. */
export const packAbout = (rows: number, pass: { areas: readonly PackArea[]; left: readonly PackArea[]; stepUp: boolean }, used: { count: number; id: string } | null): string => [
  `${rows} row${rows === 1 ? "" : "s"}`, `data: ${pass.areas.length ? areasText(pass.areas) : "totals only"}`, pass.areas.length && pass.left.length ? `totals only for ${areasText(pass.left)}` : "",
  pass.stepUp ? "step-up confirmed" : "", used ? `${used.count} secret-looking value${used.count === 1 ? "" : "s"} included as allowed once (${used.id})` : ""].filter(Boolean).join("; ");

/** The named items of the board pack; null: that area stays a total, and `left` says why. */
export interface BoardPackItems {
  risks: { id: string; title: string; owner: string; treat: string; score: number }[] | null;
  issues: { id: string; title: string; sev: string; owner: string; due: string }[] | null;
  audits: { name: string; fw: string; auditor: string; stage: string; progress: number }[] | null;
  left: { mod: string; why: string }[];
  /** How many there are in all, of which the pack lists the first BOARD_PACK_ITEMS (every Critical issue always). */
  of?: { risks?: number; issues?: number };
}
export const BOARD_PACK_ITEMS = 8;
/** The issues a report lists out of these: the most severe first, then the earliest due (`due`: a number that orders them, NaN or Infinity last), at
 *  most `max`, but every Critical one always. The report says how many of the total it lists. */
export function listedIssues<T extends { sev: string }>(open: readonly T[], due: (x: T) => number, max: number): T[] {
  const rank = (x: T) => { const i = (ISSUE_SEVERITIES as readonly string[]).indexOf(x.sev); return i < 0 ? ISSUE_SEVERITIES.length : i; };
  const at = (x: T) => { const d = due(x); return Number.isNaN(d) ? Infinity : d; };
  const day = (a: T, b: T) => { const x = at(a), y = at(b); return x === y ? 0 : x < y ? -1 : 1; };
  return [...open].sort((a, b) => rank(a) - rank(b) || day(a, b)).slice(0, Math.max(max, open.filter((x) => x.sev === "Critical").length));
}
export const boardLeft = (left: readonly PackArea[], role: string) => left.map((a) => ({ mod: a.mod, why: roleOpens(role, a.mod) ? "You don't have permission to export this data" : "Your role does not open this module" }));
export const boardRows = (x: BoardPackItems): PackRow[] => [
  ...(x.risks ?? []).map((r) => ({ ref: r.id, cells: { Risk: r.title, Owner: r.owner, Treatment: r.treat } })), ...(x.issues ?? []).map((i) => ({ ref: i.id, cells: { Issue: i.title, Owner: i.owner, Severity: i.sev, Due: i.due } })),
  ...(x.audits ?? []).map((a) => ({ cells: { Audit: a.name, Framework: a.fw, Auditor: a.auditor, Stage: a.stage } }))];
