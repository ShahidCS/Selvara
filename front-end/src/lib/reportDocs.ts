/* The documents of Controls and Frameworks (the Control list, the cross-framework matrix, a control's workpaper, a framework's gap assessment),
   as files. One definition for the server, which builds them from its own records (server/ws/routes.ts POST ws/exports), and the demonstration
   build, which builds them from its in-browser data. Their data areas and checks are in lib/reportPacks.ts. */
import SHORT from "@/data/fwShort.json";
import { csvCell } from "./format";
import { isGap } from "./reqGaps";
import { packText, tableRows, type PackFile } from "./reportPacks";

/* eslint-disable @typescript-eslint/no-explicit-any */
type Row = any;
const short = (fw: string) => (SHORT as Record<string, string>)[fw] || fw;
const sheet = (fileName: string, head: string[], rows: unknown[][], ref: (r: unknown[]) => unknown, eol = "\n"): PackFile =>
  ({ fileName, type: "text/csv;charset=utf-8", content: [head, ...rows].map((r) => r.map(csvCell).join(",")).join(eol), rows: tableRows(head, rows, ref) });
const refs = (c: Row, fw: string): string[] => (Array.isArray(c.map?.[fw]) ? c.map[fw] : []);
/** The frameworks a control maps to, among the library's (`known`). */
const mapped = (c: Row, known: readonly string[]) => Object.keys(c.map || {}).filter((k) => known.includes(k) && refs(c, k).length);

/** BP-006: the list of controls. The Statement of Applicability is a report (Reports), built from the requirements. */
export const controlListFile = (controls: readonly Row[], known: readonly string[]): PackFile =>
  sheet("control-list.csv", ["Doc", "Control", "Title", "Domain", "Owner", "Status", "Frameworks"], controls.map((c) => ["Control list", c.id, c.title, c.domain, c.owner, c.status, mapped(c, known).map(short).join("|")]), (r) => r[1]);
/** The cross-framework matrix as shown: one row per control mapped to a chosen framework, the requirement codes per framework. */
export const matrixFile = (controls: readonly Row[], fws: readonly string[]): PackFile =>
  sheet("cross-framework-matrix.csv", ["Control", "Title", "Domain", "Status", ...fws.map(short)], controls.filter((c) => fws.some((f) => refs(c, f).length)).map((c) => [c.id, c.title, c.domain, c.status, ...fws.map((f) => refs(c, f).join("|"))]), (r) => r[0]);
/** A framework's open gaps (lib/reqGaps.ts; `rows`: lib/exportDatasets.ts requirementRows). */
export const gapFile = (fwId: string, rows: readonly Row[]): PackFile =>
  sheet(`gap-assessment-${fwId}.csv`, ["Framework", "Requirement ID", "Requirement title", "Group", "Status", "Mapped controls"],
    rows.filter((r) => isGap(r.status)).map((r) => [r.fwName, r.ref, r.title, r.groupName, r.status, r.controls]), (r) => r[1], "\r\n");
/** A control's workpaper: the control, its attestation and the tests that support it. */
export function workpaperFile(c: Row, tests: readonly Row[], known: readonly string[]): PackFile {
  const p = packText(); const id = String(c.id);
  return p.file(`${id}-workpaper.txt`, `LOCKED WORKPAPER — ${id} ${p.cell(id, "Title", c.title)}\nDomain: ${p.cell(id, "Domain", c.domain)}\nOwner: ${p.cell(id, "Owner", c.owner)}\nStatus: ${c.status}`
    + `${c.archived ? ` (archived ${c.archived.at.slice(0, 10)} by ${p.cell(id, "Archived by", c.archived.by)}: ${p.cell(id, "Archive reason", c.archived.reason)})` : ""}`
    + `\nMappings: ${mapped(c, known).map((k) => `${short(k)} ${refs(c, k).join("/")}`).join("; ")}\nAttestation: ${c.attestation ? `${p.cell(id, "Attested by", c.attestation.by)} on ${c.attestation.at}` : "none"}`
    + `\nTests:\n${tests.map((t) => ` - ${t.id} ${p.cell(String(t.id), "Test", t.name)} [${t.result}]`).join("\n") || " none"}\n\nDraft workpaper for audit support. Requires reviewer sign-off.`);
}
