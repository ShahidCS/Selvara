/* Server-only. Stamping a protected download (phase 3b; ROLE_JOURNEYS_REVIEW.md section 13.6; pdf-lib, owner-approved 2026-12-18).
   - Stamped on the server, at the moment the file is served, for one person and one download: a stamp applied in the browser can be
     bypassed, and PDF "no copy / no print" flags are removed in seconds, so they are not used.
   - Every page gets a diagonal line at about 18% opacity and a footer:
       CONFIDENTIAL · {name} · {email} · {organisation} · {UTC date and time} · Ref {download id}
     It survives printing and screenshots and tells the recipient they are identifiable (the main deterrent).
   - The address, the time and the reference are always printed whole. A name and an organisation are shortened, cannot hold the separator or
     an "@", and are marked "(stated)" when the person only stated them (BP-038): nobody can push the reference off their own copy, or
     print another address on it. The line is drawn small enough to fit the page.
   - The download id also goes in the document's metadata (Subject and Keywords). The SHA-256 of the exact bytes served is recorded with
     the download id in the audit entry (file.downloaded / file.viewed), so a leaked copy can be matched to one download.
   - PNG and JPEG pictures become a one-page PDF and are stamped the same way. A PDF that cannot be read or is encrypted is refused, never
     served unstamped (deny by default). Forensic, crop-proof marking is a later option.
   Nothing here reads or keeps the document's text. */
import { randomBytes } from "node:crypto";
import { degrees, PDFDocument, rgb, StandardFonts } from "pdf-lib";

/** `stated`: the name and organisation are what a visitor said about themselves; only the address is verified. */
export interface StampFor { name: string; email: string; org: string; stated?: boolean }
export class StampFailed extends Error {}

/** A download id: "DL-" and 12 hex characters, unique enough to name one download in a company's log. */
export const downloadRef = () => `DL-${randomBytes(6).toString("hex").toUpperCase()}`;
/** The standard fonts draw Latin-1 only: anything else becomes "?" (never a failure on a name in another script). */
const latin1 = (v: string) => v.normalize("NFC").replace(/[^\x20-\x7e\xa0-\xff]/g, "?").replace(/\s+/g, " ").trim();
/** The most of a name or an organisation the stamp prints. */
export const STAMP_NAME_MAX = 40;
/** A name or organisation as the stamp prints it: without the separator or "@", and shortened. */
const named = (v: string, stated?: boolean) => {
  const x = latin1(latin1(v).replace(/[@\u00b7]/g, " ")); if (!x) return "";
  return `${x.length > STAMP_NAME_MAX ? `${x.slice(0, STAMP_NAME_MAX - 3).trimEnd()}...` : x}${stated ? " (stated)" : ""}`;
};
/** The stamp's line (review section 13.6). */
export function stampLine(f: StampFor, at: number, ref: string): string {
  const when = new Date(at).toISOString().slice(0, 16).replace("T", " ") + " UTC";
  return ["CONFIDENTIAL", named(f.name, f.stated), latin1(f.email), named(f.org, f.stated), when, `Ref ${ref}`].filter(Boolean).join(" \u00b7 ");
}

async function stampDoc(doc: PDFDocument, line: string, ref: string, at: number): Promise<Uint8Array> {
  const font = await doc.embedFont(StandardFonts.Helvetica);
  for (const page of doc.getPages()) {
    const { width, height } = page.getSize();
    // the diagonal: as large as fits along the page's diagonal, 28 points at most
    const diag = Math.hypot(width, height) * 0.85; const unit = font.widthOfTextAtSize(line, 1);
    const size = Math.min(28, diag / Math.max(unit, 1));
    const angle = Math.atan2(height, width); const w = unit * size;
    page.drawText(line, { x: width / 2 - (Math.cos(angle) * w) / 2 + (Math.sin(angle) * size) / 2, y: height / 2 - (Math.sin(angle) * w) / 2 - (Math.cos(angle) * size) / 2,
      size, font, color: rgb(0.45, 0.45, 0.45), opacity: 0.18, rotate: degrees((angle * 180) / Math.PI) });
    // the footer: small, on every page, within the margin
    const fsize = Math.max(1, Math.min(7, (width - 24) / Math.max(unit, 1)));
    page.drawText(line, { x: 12, y: 8, size: fsize, font, color: rgb(0.3, 0.3, 0.3), opacity: 0.7 });
  }
  doc.setSubject(`Selvara protected download ${ref}`); doc.setKeywords([`selvara-download:${ref}`]); doc.setModificationDate(new Date(at));
  return doc.save();
}

/** The PDF stamped for one person and one download. Throws StampFailed for a PDF that cannot be read or is encrypted. */
export async function stampPdf(bytes: Uint8Array, f: StampFor, at: number, ref: string): Promise<Uint8Array> {
  // anything that goes wrong while reading or stamping refuses the file: it is never served unstamped
  try {
    const doc = await PDFDocument.load(bytes, { updateMetadata: false });
    if (!doc.getPageCount()) throw new StampFailed("no pages");
    return await stampDoc(doc, stampLine(f, at, ref), ref, at);
  } catch (e) { throw e instanceof StampFailed ? e : new StampFailed("unreadable or encrypted PDF"); }
}

/** A PNG or JPEG picture as a one-page PDF, stamped. Throws StampFailed when the picture cannot be read. */
export async function stampImage(bytes: Uint8Array, ext: string, f: StampFor, at: number, ref: string): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  try {
    const img = ext === "png" ? await doc.embedPng(bytes) : await doc.embedJpg(bytes);
    const scale = Math.min(1, 1600 / Math.max(img.width, img.height)); const w = Math.max(200, img.width * scale); const h = Math.max(200, img.height * scale);
    const page = doc.addPage([w, h]); page.drawImage(img, { x: 0, y: 0, width: w, height: h });
    return await stampDoc(doc, stampLine(f, at, ref), ref, at);
  } catch { throw new StampFailed("unreadable picture"); }
}
