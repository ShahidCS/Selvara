/* The platform-wide upload policy (WS5, phase 1a), shared by the browser and the server. The server (server/upload) is the control: it applies
   these lists and checks every file's name and content before it is stored. The browser uses the same lists for the file picker's `accept`,
   the hint next to every upload control and a first check that saves a round trip; it never decides anything on its own.

   - Surfaces: where a file is uploaded. Documents, spreadsheets, presentations and email go to every document surface; pictures only to
     evidence; a vendor logo is its own surface (PNG only, its own size limit, lib/logoImage.ts).
   - Deny by default: a type not on the surface's list is refused. BLOCKED_TYPES only chooses a clearer message, and refuses a name that hides
     one of them inside a double extension ("invoice.pdf.exe", "report.exe.pdf").
   - Size: 4 MB at most (Vercel caps a request at 4.5 MB). A company admin may lower its own limit to 1, 2 or 3 MB, never raise it. */

export type UploadSurface = "evidence" | "kb" | "trust" | "vendor-portal" | "logo";
export const UPLOAD_SURFACES: readonly UploadSurface[] = ["evidence", "kb", "trust", "vendor-portal", "logo"];

/** Every type any surface accepts, and the content type it is stored with. */
export const FILE_TYPES: Readonly<Record<string, string>> = {
  // documents
  pdf: "application/pdf", doc: "application/msword", docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  odt: "application/vnd.oasis.opendocument.text", txt: "text/plain",
  // spreadsheets
  xls: "application/vnd.ms-excel", xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", ods: "application/vnd.oasis.opendocument.spreadsheet", csv: "text/csv",
  // presentations
  ppt: "application/vnd.ms-powerpoint", pptx: "application/vnd.openxmlformats-officedocument.presentationml.presentation", odp: "application/vnd.oasis.opendocument.presentation",
  // email
  eml: "message/rfc822", msg: "application/vnd.ms-outlook",
  // pictures (evidence only)
  png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg",
};
export const TYPE_GROUPS: readonly { label: string; exts: readonly string[] }[] = [
  { label: "Documents", exts: ["pdf", "doc", "docx", "odt", "txt"] },
  { label: "Spreadsheets", exts: ["xls", "xlsx", "ods", "csv"] },
  { label: "Presentations", exts: ["ppt", "pptx", "odp"] },
  { label: "Email", exts: ["eml", "msg"] },
  { label: "Pictures", exts: ["png", "jpg", "jpeg"] },
];
const DOCS = ["pdf", "doc", "docx", "odt", "txt", "xls", "xlsx", "ods", "csv", "ppt", "pptx", "odp", "eml", "msg"];
/** What each surface accepts (everything else is refused). */
export const SURFACE_TYPES: Readonly<Record<UploadSurface, readonly string[]>> = {
  evidence: [...DOCS, "png", "jpg", "jpeg"],
  kb: DOCS,
  trust: DOCS,
  "vendor-portal": DOCS,
  logo: ["png"],
};
export const SURFACE_LABEL: Readonly<Record<UploadSurface, string>> = {
  evidence: "Evidence", kb: "Knowledge base", trust: "Trust Center document", "vendor-portal": "Vendor portal", logo: "Vendor logo",
};

/** Types refused for security reasons wherever they appear, also as an inner extension ("invoice.pdf.exe"). */
export const BLOCKED_TYPES: ReadonlySet<string> = new Set([
  // Office with macros, and formats that run code or fetch content
  "docm", "dotm", "xlsm", "xltm", "xlsb", "pptm", "ppsm", "potm", "rtf", "slk", "iqy", "xll", "one",
  // programs and scripts
  "exe", "msi", "dll", "com", "scr", "bat", "cmd", "ps1", "vbs", "vbe", "js", "jse", "wsf", "jar", "sh", "hta", "lnk", "url", "apk", "app", "dmg",
  // disk images and archives
  "iso", "img", "zip", "rar", "7z", "tar", "gz",
  // markup that can carry script
  "html", "htm", "xml", "svg",
  // pictures we do not re-encode
  "gif", "webp", "heic", "bmp", "tiff",
]);

/** The largest file any surface accepts, and the range a company may choose (only downward). */
export const UPLOAD_MAX_MB = 4;
export const UPLOAD_MIN_MB = 1;
export const UPLOAD_MAX_BYTES = UPLOAD_MAX_MB * 1024 * 1024;
export const uploadLimitBytes = (mb: number) => Math.min(UPLOAD_MAX_MB, Math.max(UPLOAD_MIN_MB, Math.trunc(mb))) * 1024 * 1024;
/** A company's stored limit in whole megabytes, or the default (4) when it is missing or out of range. */
export const validLimitMb = (v: unknown): number => (Number.isInteger(v) && (v as number) >= UPLOAD_MIN_MB && (v as number) <= UPLOAD_MAX_MB ? (v as number) : UPLOAD_MAX_MB);

/** Why a file is refused: a stable code (in the audit log) and the sentence the person sees. */
export type RefusalCode = "name" | "type-blocked" | "type-not-allowed" | "empty" | "too-large" | "mismatch" | "active-content" | "encrypted"
  | "unsafe" | "unreadable" | "attachment" | "malware" | "scan-failed" | "storage";
export function refusalMessage(code: RefusalCode, o: { surface?: UploadSurface; maxBytes?: number } = {}): string {
  switch (code) {
    case "name": return "This file name isn't allowed. Rename the file (letters, numbers, spaces and one extension) and try again.";
    case "type-blocked": return "This file type isn't allowed for security reasons.";
    case "type-not-allowed": return `This file type isn't allowed here. Allowed: ${(SURFACE_TYPES[o.surface ?? "evidence"]).join(", ")}.`;
    case "empty": return "This file is empty.";
    case "too-large": return `This file is larger than the ${Math.round((o.maxBytes ?? UPLOAD_MAX_BYTES) / 1024 / 1024)} MB limit.`;
    case "mismatch": return "File contents don't match its extension.";
    case "active-content": return "This file contains macros, scripts, embedded files or links that load content from elsewhere, so it isn't accepted. Save a clean copy (for example as PDF) and upload it again.";
    case "encrypted": return "Encrypted or password-protected files can't be checked, so they aren't accepted.";
    case "unsafe": return "This file is too large or too complex to open safely, so it isn't accepted.";
    case "unreadable": return "This file could not be checked completely, so it isn't accepted. Save a new copy and upload it again.";
    case "attachment": return "This email has an attachment that isn't accepted. Remove the attachment, or upload the email without it.";
    case "malware": return "This file was flagged by the malware scanner.";
    case "scan-failed": return "The file could not be scanned; try again later.";
    case "storage": return "File storage is not set up yet. Ask your administrator to configure it.";
  }
}

/* ---- file names ---- */
// Unicode bidi controls (U+200E, U+200F, U+202A-U+202E, U+2066-U+2069) and zero-width characters (U+200B-U+200D, U+2060, U+FEFF, U+180E)
const BIDI = /[\u200e\u200f\u202a-\u202e\u2066-\u2069]/;
const ZERO_WIDTH = /[\u200b-\u200d\u2060\ufeff\u180e]/;
const CONTROL = /[\u0000-\u001f\u007f-\u009f]/;
const RESERVED = /^(con|prn|aux|nul|com[0-9\u00b9\u00b2\u00b3]|lpt[0-9\u00b9\u00b2\u00b3]|conin\$|conout\$|clock\$)$/i;
export const NAME_MAX = 120;

export type NameCheck = { ok: true; name: string; ext: string } | { ok: false; code: "name" | "type-blocked" | "type-not-allowed"; why: string };
/** The file name, NFC-normalised, or why it is refused. A name is refused (not repaired) when it carries anything that can disguise it. */
export function checkFileName(raw: unknown): NameCheck {
  if (typeof raw !== "string") return { ok: false, code: "name", why: "missing" };
  const name = raw.normalize("NFC");
  if (!name.trim()) return { ok: false, code: "name", why: "missing" };
  if (name.length > NAME_MAX) return { ok: false, code: "name", why: "too long" };
  if (name.includes("\u0000")) return { ok: false, code: "name", why: "null byte" };
  if (CONTROL.test(name)) return { ok: false, code: "name", why: "control character" };
  if (BIDI.test(name)) return { ok: false, code: "name", why: "bidirectional control" };
  if (ZERO_WIDTH.test(name)) return { ok: false, code: "name", why: "zero-width character" };
  if (/[\\/]/.test(name) || name.split(/[\\/]/).includes("..") || name.includes("..")) return { ok: false, code: "name", why: "path" };
  if (/[<>:"|?*]/.test(name)) return { ok: false, code: "name", why: "reserved character" };
  if (/[. ]$/.test(name) || name.startsWith(".")) return { ok: false, code: "name", why: "leading dot, or trailing dot or space" };
  const parts = name.split(".");
  if (parts.length < 2) return { ok: false, code: "type-not-allowed", why: "no extension" };
  if (RESERVED.test(parts[0].trim())) return { ok: false, code: "name", why: "reserved device name" };
  const exts = parts.slice(1).map((p) => p.trim().toLowerCase());
  const ext = exts[exts.length - 1];
  if (exts.some((x) => BLOCKED_TYPES.has(x))) return { ok: false, code: "type-blocked", why: exts.length > 1 && !BLOCKED_TYPES.has(ext) ? "blocked inner extension" : "blocked type" };
  // A double extension that names another allowed type ("report.docx.pdf") is fine; one that names a known type of a different family is not
  // a disguise we can tell from a dotted title ("v1.2 notes.pdf"), so only blocked inner extensions are refused.
  return { ok: true, name, ext };
}

/** The `accept` attribute of a file input on that surface. */
export const acceptFor = (s: UploadSurface): string => SURFACE_TYPES[s].map((x) => `.${x}`).join(",");
/** "pdf, doc, docx, ..." for the hint next to an upload control. */
export const typesText = (s: UploadSurface): string => SURFACE_TYPES[s].join(", ");
/** The size limit in words ("4 MB"). */
export const sizeText = (bytes: number): string => (bytes >= 1024 * 1024 ? `${Math.round((bytes / 1024 / 1024) * 10) / 10} MB` : `${Math.max(1, Math.round(bytes / 1024))} KB`);

/** Browser only, a convenience: the message the server would give for the file's name, type or size, or null. The server checks again, content too. */
export function precheckUpload(file: { name: string; size: number }, surface: UploadSurface, maxBytes: number): string | null {
  const n = checkFileName(file.name);
  if ("code" in n) return refusalMessage(n.code, { surface });
  if (!SURFACE_TYPES[surface].includes(n.ext)) return refusalMessage("type-not-allowed", { surface });
  if (file.size === 0) return refusalMessage("empty");
  if (file.size > maxBytes) return refusalMessage("too-large", { maxBytes });
  return null;
}
