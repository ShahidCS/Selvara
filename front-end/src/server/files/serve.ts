/* Server-only. Serving a stored file (WS2, phase 1b), implemented once for every surface: the member routes (server/files/routes.ts), the
   public Trust Center (server/trustpublic.ts) and the vendor contact in the portal (server/vendorportal.ts). Each surface first checks who
   may open the file exactly as for its parent record; this module then:
   - reads the bytes from the private bucket on the server (the browser never receives a storage address) and, when the record keeps the
     file's SHA-256, refuses bytes that do not match it (logged as file.integrity.failed);
   - answers one of three ways: `download` (the bytes as an attachment), `view` (the bytes inline, only for PDF and pictures: the viewer
     draws them), `preview` (JSON built on the server for email, CSV and TXT, server/files/preview.ts). Office documents have no preview
     (owner decision D4): view and preview answer 415 "Preview isn't available...";
   - sets the response headers: the stored allow-listed content type (lib/uploadPolicy.ts FILE_TYPES, from the stored name's extension, never
     the browser's), `X-Content-Type-Options: nosniff`, `Content-Disposition` (attachment or inline, with a cleaned UTF-8 file name),
     `Cache-Control: private, no-store`, `Cross-Origin-Resource-Policy: same-origin`, and on inline bytes `Content-Security-Policy: sandbox;
     default-src 'none'` (nothing in a served file can run or load anything, even opened directly in a tab);
   - writes the audit entry in the same unit of work, when the bytes are served (never when a link is issued, as before): file.downloaded,
     or file.viewed for inline bytes and previews, with who (the member, or the masked visitor or vendor contact), the surface, the record
     and its version, the file id, name and SHA-256; the entry's time is the server's. A failure before the answer is built writes nothing. */
import { FILE_TYPES } from "@/lib/uploadPolicy";
import { BYTES_KINDS, extOfName, JSON_KINDS, PREVIEW_UNAVAILABLE, previewKind, type FileAs, type FileSurface } from "@/lib/fileAccess";
import type { Req, Res } from "../core";
import type { Deps } from "../types";
import { logSecurityEvent } from "../errors";
import { createHash } from "node:crypto";
import type { WsTx } from "../ws/store";
import { buildPreview, PreviewUnreadable } from "./preview";

/** A file a surface found and the person may open (the surface's own checks already passed). */
export interface ServedFile {
  surface: FileSurface; recordId: string; /** the record's stored version (row version) */ recordVersion: number; /** e.g. "v3" for evidence */ recordLabel?: string;
  fileId: string; name: string; path: string; sha256?: string;
  /** the audit category the surface uses for its other entries */ cat: string;
  /** anything else the surface records when the file is served (the Trust Center's activity line) */ onServed?: (t: WsTx, as: FileAs) => Promise<void>;
}
/** WS7: the record kind each surface's files belong to (the entry names that record, so it shows on the record's Activity). */
export const SURFACE_KIND: Record<FileSurface, string> = {
  evidence: "evidence", kb: "kb-doc", trust: "trust-resource", "vendor-q": "vendor-questionnaire", "evidence-request": "evidence-request", "trust-public": "trust-resource", "vendor-portal": "vendor-questionnaire",
};
export const SURFACE_LABEL: Record<FileSurface, string> = {
  evidence: "Evidence", kb: "Knowledge base", trust: "Trust Center", "vendor-q": "Vendor questionnaire", "evidence-request": "Evidence request", "trust-public": "Public Trust Center", "vendor-portal": "Vendor portal",
};
/** Inline bytes may not run or load anything, wherever they are opened. */
export const VIEW_CSP = "sandbox; default-src 'none'; frame-ancestors 'none'";
const err = (status: number, error: string): Res => ({ status, body: { error } });

/** The file name for Content-Disposition: control, bidirectional, zero-width and path characters removed; an ASCII fallback and the
 *  RFC 5987 UTF-8 form (RFC 6266). */
export function disposition(kind: "attachment" | "inline", name: string): string {
  const clean = name.normalize("NFC").replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2060-\u2069\ufeff\u180e]/g, "").replace(/[\\/"]/g, "_").trim().slice(0, 150) || "file";
  const ascii = clean.replace(/[^\x20-\x7e]/g, "_").replace(/[%;]/g, "_");
  const utf8 = encodeURIComponent(clean).replace(/['()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
  return `${kind}; filename="${ascii}"; filename*=UTF-8''${utf8}`;
}

/** Serves `f` as `as`, inside the surface's unit of work `t` (so the audit entry commits with the answer). */
export async function serveFile(d: Deps, r: Req, t: WsTx, f: ServedFile, as: FileAs): Promise<Res> {
  const ext = extOfName(f.name); const kind = previewKind(f.name);
  if (as === "view" && !BYTES_KINDS.has(kind)) return err(415, PREVIEW_UNAVAILABLE);
  if (as === "preview" && !JSON_KINDS.has(kind)) return err(415, PREVIEW_UNAVAILABLE);
  if (!d.files.configured) return err(409, "File storage is not configured yet.");
  // a second line: a company's records only ever name files under that company's folder (never another company's, never "platform/")
  if (!f.path.startsWith(`${t.actor.tenantId}/`) || f.path.includes("..")) { logSecurityEvent({ event: "file.path.refused", route: r.route, ip: r.ip, requestId: r.headers["x-vercel-id"] }, d.now()); return err(404, "File not found."); }
  const bytes = await d.files.read(f.path);
  if (!bytes) return err(404, "File not found.");
  const sha = createHash("sha256").update(bytes).digest("hex");
  if (f.sha256 && sha !== f.sha256) {
    logSecurityEvent({ event: "file.integrity.failed", route: r.route, ip: r.ip, requestId: r.headers["x-vercel-id"] }, d.now());
    return err(409, "This file does not match what was stored. It was not opened. Ask your administrator to check the file storage.");
  }
  let preview: unknown;
  if (as === "preview") {
    try { preview = buildPreview(kind, f.name, ext, bytes); }
    catch (e) { if (e instanceof PreviewUnreadable) return err(422, "This file could not be read for a preview. Download it to open it."); throw e; }
  }
  const what = `${SURFACE_LABEL[f.surface]} ${f.recordId}${f.recordLabel ? ` ${f.recordLabel}` : ""} (record version ${f.recordVersion}): ${f.name} [file ${f.fileId}, sha256 ${f.sha256 || sha}]${as === "preview" ? " (preview)" : ""}`;
  await t.audit(as === "download" ? "file.downloaded" : "file.viewed", what, f.cat, false,
    { record: { kind: SURFACE_KIND[f.surface], id: f.recordId }, changes: { fileId: { from: null, to: f.fileId }, file: { from: null, to: f.name } } });
  if (f.onServed) await f.onServed(t, as);
  if (as === "preview") return { status: 200, body: preview }; // JSON: no-store, as every API answer
  const type = FILE_TYPES[ext] ?? "application/octet-stream";
  const headers: Record<string, string> = {
    "content-type": type, "content-length": String(bytes.length), "x-content-type-options": "nosniff", "cache-control": "private, no-store",
    "cross-origin-resource-policy": "same-origin", "content-disposition": disposition(as === "download" ? "attachment" : "inline", f.name),
  };
  if (as === "view") headers["content-security-policy"] = VIEW_CSP;
  return { status: 200, bytes, headers };
}
