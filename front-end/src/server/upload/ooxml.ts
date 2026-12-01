/* Server-only. Office Open XML (.docx, .xlsx, .pptx), moved from server/scan.ts (SEC-18) and extended for WS5.
   - A ZIP with [Content_Types].xml and the main part of its extension (word/document.xml, xl/workbook.xml, ppt/presentation.xml); a .docx
     that is really a workbook does not match its extension.
   - Refused: macros (vbaProject.bin, vbaData.xml, a macro-enabled content type: a .docm renamed .docx), ActiveX controls, OLE objects and
     embedded files other than Office documents and pictures (embedded Office documents are checked the same way, two levels deep),
     relationships to outside resources other than hyperlinks (remote templates, external pictures and frames, external workbook links),
     DDE fields and DDE links, alternative-format chunks (altChunk: a whole HTML, RTF or other document imported when it is opened),
     encrypted ZIP entries, and ZIP bombs (zip.ts). */
import { zipEntries, zipRead, zipText, type ZipEntry } from "./zip";
import { refuse, type CheckCtx, type Verdict } from "./types";

const MAIN: Record<string, string> = { docx: "word/document.xml", xlsx: "xl/workbook.xml", pptx: "ppt/presentation.xml" };
const OFFICE_DOC = /\.(docx|xlsx|pptx)$/i;
const PICTURE = /\.(png|jpe?g|gif|bmp|tiff?|emf|wmf|svg)$/i;
const OFFICE_NESTING = 2;

export function checkOoxml(ext: string, bytes: Uint8Array, ctx: CheckCtx): Verdict {
  const list = zipEntries(bytes);
  const v = office(bytes, list, 0, ctx); if (v) return v;
  const main = MAIN[ext];
  if (!list.some((e) => e.name === main)) return refuse("mismatch", `no ${main}`);
  return null;
}

function office(b: Uint8Array, list: ZipEntry[], depth: number, ctx: CheckCtx): Verdict {
  const text = (e: ZipEntry) => zipText(b, e, ctx.budget);
  if (list.some((e) => e.encrypted)) return refuse("encrypted", "encrypted ZIP entries");
  const types = list.find((e) => e.name === "[Content_Types].xml");
  if (!types) return refuse("mismatch", "no [Content_Types].xml");
  if (/macroEnabled/i.test(text(types))) return refuse("active-content", "macro-enabled content type");
  for (const e of list) {
    const n = e.name.toLowerCase();
    if (/vbaproject\.bin$|vbadata\.xml$/.test(n)) return refuse("active-content", "macros (vbaProject.bin)");
    if (/(^|\/)activex\//.test(n)) return refuse("active-content", "ActiveX controls");
    if (/oleobject\d*\.bin$/.test(n)) return refuse("active-content", "embedded OLE objects");
    if (/(^|\/)embeddings\//.test(n) && !n.endsWith("/")) {
      if (OFFICE_DOC.test(n)) {
        if (depth >= OFFICE_NESTING) return refuse("unsafe", "documents nested too deeply");
        const inner = zipRead(b, e, ctx.budget);
        const v = office(inner, zipEntries(inner), depth + 1, ctx); if (v) return v;
      } else if (!PICTURE.test(n)) return refuse("active-content", "an embedded file that is not a document or picture");
    }
    if (n.endsWith(".rels")) {
      const xml = text(e);
      for (const rel of xml.match(/<Relationship\b[^>]*>/g) ?? []) {
        if (/Type\s*=\s*["'][^"']*\/aFChunk["']/i.test(rel)) return refuse("active-content", "altChunk (imported document)");
        if (!/TargetMode\s*=\s*["']External["']/i.test(rel)) continue;
        if (!/Type\s*=\s*["'][^"']*\/hyperlink["']/i.test(rel)) return refuse("active-content", "loads content from outside the file (remote template or linked file)");
      }
    }
    if (/^xl\/externallinks\/[^/]+\.xml$/.test(n) && /<ddeLink\b/i.test(text(e))) return refuse("active-content", "DDE link");
    if (/^word\/(document|header\d*|footer\d*|footnotes|endnotes|glossary\/document)\.xml$/.test(n)) {
      const xml = text(e);
      if (/<w:altChunk\b/i.test(xml)) return refuse("active-content", "altChunk (imported document)");
      const fields = [...xml.matchAll(/<w:instrText\b[^>]*>([^<]*)</g)].map((m) => m[1]).join(" ") + " " + [...xml.matchAll(/w:instr\s*=\s*"([^"]*)"/g)].map((m) => m[1]).join(" ");
      if (/\bDDE(AUTO)?\b/i.test(fields)) return refuse("active-content", "DDE field");
    }
  }
  return null;
}
