/* Server-only. WS5: the ONE upload check every upload route uses (evidence files, knowledge-base documents, Trust Center documents, vendor
   portal files; vendor logos through cleanLogo). Lists and messages: lib/uploadPolicy.ts. Every step must pass; the first refusal wins:
     1. file name (NFC; no NUL, path, control, bidi or zero-width characters, trailing dot or space, Windows device name, blocked inner
        extension), 2. the surface's allowlist, 3. not empty and within the company's size limit (checked before any parsing, to bound
        the work), 4. content matches the extension, with no active content and no encryption (format checkers in this folder, nested files
        checked with the same policy), and the EICAR test string, 5. pictures decoded and encoded again (only the new bytes are stored),
     6. the malware scanner, when one is configured (scanner.ts).
   The checks fail closed: a file that cannot be read completely, or that is too large or too deep to read safely, is refused. */
import { createHash } from "node:crypto";
import { FILE_TYPES, SURFACE_TYPES, UPLOAD_MAX_BYTES, checkFileName, refusalMessage, type RefusalCode, type UploadSurface } from "@/lib/uploadPolicy";
import { isCfb } from "./cfb";
import { checkEml } from "./eml";
import { checkImage, reencode } from "./image";
import { Budget, hasEicar } from "./limits";
import { checkOdf } from "./odf";
import { cfbInsteadOfZip, checkOle } from "./ole";
import { checkOoxml } from "./ooxml";
import { checkPdf } from "./pdf";
import type { ScanRecord, Scanner } from "./scanner";
import { checkText } from "./text";
import { refuse, type CheckCtx, type Verdict } from "./types";
import { isZip } from "./zip";

export interface Accepted { ok: true; name: string; ext: string; type: string; bytes: Uint8Array; size: number; sha256: string; scan: ScanRecord }
export interface Refused { ok: false; code: RefusalCode; message: string; detail: string; name: string }
export type UploadResult = Accepted | Refused;

const local = (b: Uint8Array): Verdict => (hasEicar(b) ? refuse("malware", "EICAR test file") : null);

/** The content check of one file whose extension is already allowed (used for nested files too). */
export function checkContent(ext: string, b: Uint8Array, ctx: CheckCtx): Verdict {
  try {
    const threat = local(b); if (threat) return threat;
    switch (ext) {
      case "pdf": return checkPdf(b, ctx);
      case "docx": case "xlsx": case "pptx":
        return isCfb(b) ? cfbInsteadOfZip(b, ctx) : isZip(b) ? checkOoxml(ext, b, ctx) : refuse("mismatch", "not a ZIP container");
      case "odt": case "ods": case "odp":
        return isCfb(b) ? refuse("mismatch", "OLE container, not ZIP") : isZip(b) ? checkOdf(ext, b, ctx) : refuse("mismatch", "not a ZIP container");
      case "doc": case "xls": case "ppt": case "msg": return checkOle(ext, b, ctx);
      case "eml": return checkEml(b, ctx);
      case "txt": case "csv": return checkText(ext, b);
      case "png": case "jpg": case "jpeg": return checkImage(ext === "png" ? "png" : "jpg", b);
      default: return refuse("type-not-allowed", `no checker for .${ext}`);
    }
  } catch (e) {
    return e instanceof RangeError ? refuse("unsafe", String(e.message).slice(0, 60) || "too large") : refuse("unreadable", String((e as Error)?.message ?? "").slice(0, 60) || "could not be read");
  }
}

/** Pictures allowed INSIDE an email on every surface (owner decision: an inline signature logo such as image001.png is common in
 *  Outlook mail). They are not standalone uploads: they still pass the full picture check (signature, dimensions, decode), the
 *  scanner sees the whole email, and they are never stored or served on their own. */
const EMAIL_PICTURES = ["png", "jpg", "jpeg"];

/** A file found inside another (an email attachment): name, allowlist and content, as for an upload to the same surface, plus pictures. */
function nested(name: string, bytes: Uint8Array, ctx: CheckCtx): Verdict {
  const n = checkFileName(name);
  if ("code" in n) return refuse(n.code, `attachment name: ${n.why}`);
  if (!SURFACE_TYPES[ctx.surface].includes(n.ext) && !EMAIL_PICTURES.includes(n.ext)) return refuse("type-not-allowed", `.${n.ext.slice(0, 10)} attachment`);
  if (!bytes.length) return null; // an empty attachment carries nothing
  return checkContent(n.ext, bytes, ctx);
}

export interface UploadInput { name: unknown; bytes: Uint8Array; surface: UploadSurface; maxBytes: number }
/** Checks one upload. `scanner` null: not configured (the result records "Not scanned"). */
export async function checkUpload(input: UploadInput, scanner: Scanner | null, now: number): Promise<UploadResult> {
  const { bytes, surface } = input; const maxBytes = Math.min(UPLOAD_MAX_BYTES, input.maxBytes);
  const shown = typeof input.name === "string" ? input.name.slice(0, 120) : "";
  const no = (code: RefusalCode, detail: string): Refused => ({ ok: false, code, detail, name: shown, message: refusalMessage(code, { surface, maxBytes }) });
  const n = checkFileName(input.name);
  if ("code" in n) return no(n.code, n.why);
  if (!SURFACE_TYPES[surface].includes(n.ext)) return no("type-not-allowed", `.${n.ext.slice(0, 10)} on ${surface}`);
  if (!bytes.length) return no("empty", "0 bytes");
  if (bytes.length > maxBytes) return no("too-large", `${bytes.length} bytes, limit ${maxBytes}`);
  const ctx: CheckCtx = { surface, depth: 0, budget: new Budget(), nested, local };
  const v = checkContent(n.ext, bytes, ctx); if (v) return no(v.code, v.detail);
  let stored = bytes;
  if (n.ext === "png" || n.ext === "jpg" || n.ext === "jpeg") {
    const r = reencode(n.ext === "png" ? "png" : "jpg", bytes);
    if ("refused" in r) return no(r.refused.code, r.refused.detail);
    stored = r.bytes;
  }
  let scan: ScanRecord = { status: "Not scanned" };
  if (scanner) {
    try {
      const s = await scanner.scan(bytes); // the file as it was uploaded: what a scanner can recognise
      if ("signature" in s) return no("malware", `scanner: ${s.signature}`);
      scan = { status: "Clean", at: new Date(now).toISOString(), ...(s.engine ? { engine: s.engine } : {}) };
    } catch (e) { return no("scan-failed", String((e as Error)?.name === "AbortError" ? "timeout" : (e as Error)?.message ?? "error").slice(0, 80)); }
  }
  return { ok: true, name: n.name, ext: n.ext, type: FILE_TYPES[n.ext], bytes: stored, size: stored.length, sha256: createHash("sha256").update(stored).digest("hex"), scan };
}

/** WS5: a vendor logo (a PNG data URL the browser already redrew at 128 px) decoded and encoded again here, so only pixels are stored;
 *  null when it is not a PNG the decoder accepts, larger than 1,024 pixels a side, or over `maxBytes` once encoded. */
export function cleanLogo(dataUrl: string, maxBytes: number): string | null {
  const prefix = "data:image/png;base64,"; if (!dataUrl.startsWith(prefix)) return null;
  const raw = Buffer.from(dataUrl.slice(prefix.length), "base64");
  if (hasEicar(raw)) return null;
  const v = new DataView(raw.buffer, raw.byteOffset, raw.byteLength);
  if (raw.length < 24 || v.getUint32(16) > 1024 || v.getUint32(20) > 1024) return null;
  const r = reencode("png", raw);
  if ("refused" in r || r.bytes.length > maxBytes) return null;
  return prefix + Buffer.from(r.bytes).toString("base64");
}
