import type { NextApiRequest, NextApiResponse } from "next";
import { FILE_RESPONSE_HEADERS, handle, queryOf, RESPONSE_HEADERS } from "@/server/core";
import { clientAddress, deps } from "@/server/env";
import { UPLOAD_MAX_BYTES } from "@/lib/uploadPolicy";
import { isQuestionsWrite, QUESTIONS_BODY_MAX } from "@/lib/answerLibrary";
import { isScimGroupWrite, SCIM_GROUP_JSON_MAX } from "@/server/scimGroups";
import { scimError } from "@/lib/scim";
import { COMPANY_HEADER } from "@/lib/companyHeader";
import { VENDOR_PAGE_HEADER } from "@/lib/vendorPage";

/* The production API (/api/...), contract in docs/security/CONTROLS.md. Off (503) unless the Supabase environment is set.
   Bodies are read here, not by Next.js: JSON up to 16 KB everywhere, and the raw bytes of a file (at most 4 MB) only on
   POST /api/ws/evidence/<id>/files, /api/ws/evidence-requests/<id>/files (WS4), /api/ws/kb-docs and /api/ws/trust/resources/<id>/file with Content-Type application/octet-stream and the file name in ?name=, up to 96 KB of JSON to add a framework, and up to 1 MB of JSON to import a risk register (at most 5,000 rows), and up to 2 MB of JSON to verify a signed audit checkpoint (LOG-05), and up to 1 MB of a customer's questions (BP-036), and up to 512 KB of a SCIM group (SSO phase S5: up to 5,000 members), and up to 640 KB of a vendor's answers in the portal and 1.25 MB of a member's answers to a vendor questionnaire (every question at its full length). The handlers check the rest.
   Answers are JSON (SCIM's as application/scim+json, SSO phase S6), except a stored file's bytes from the file routes (core.ts BYTES_ROUTES, WS2): those are sent as they are, with the
   headers server/files/serve.ts sets (content type, disposition, nosniff, the sandbox CSP of inline bytes, private no-store, CORP). */
/** maxDuration: an integration sync needs more than the default time; each sync also stops itself well before this. */
export const config = { api: { bodyParser: false }, maxDuration: 60 };
const JSON_MAX = 16 * 1024;
/** Adding a framework carries up to 300 requirement lines of 200 characters; a risk register import up to 5,000 rows, with the converted
 *  scores as the file writes them. */
const LARGE_JSON: Record<string, number> = { "POST ws/frameworks": 96 * 1024, "POST ws/risks/import": 1280 * 1024, /* a signed audit checkpoint (LOG-05): about 170 bytes a company */ "POST admin/audit/checkpoints/verify": 2 * 1024 * 1024, "POST ws/auditlog/checkpoint": 2 * 1024 * 1024, /* browsers' CSP reports, smaller than the default */ "POST csp-report": 8 * 1024 };
/** Vendor questionnaire answers: at most 90 questions (the full assessment of 40 and 50 of the company's own), a character takes up to 3 bytes in
 *  UTF-8. The portal's draft carries comments of 2,000 characters; a member's draft or submission answers of 4,000. */
const PORTAL_DRAFT_MAX = 640 * 1024; const MEMBER_ANSWERS_MAX = 1280 * 1024;
const answersMax = (method: string | undefined, p: string[]): number | undefined => method !== "POST" ? undefined
  : p.length === 2 && p[0] === "vendor-portal" && p[1] === "draft" ? PORTAL_DRAFT_MAX
  : p.length === 4 && p[0] === "ws" && p[1] === "vendor-questionnaires" && (p[3] === "answers" || p[3] === "submit") ? MEMBER_ANSWERS_MAX : undefined;
const parseCookies = (h: string | undefined) => Object.fromEntries((h || "").split(";").map((c) => c.trim().split("=")).filter((x) => x.length === 2 && x[0]).map(([k, v]) => [k, decodeURIComponent(v)]));
async function readBody(req: NextApiRequest, max: number): Promise<Buffer | null> {
  const parts: Buffer[] = []; let n = 0;
  for await (const chunk of req) { const b = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk); n += b.length; if (n > max) return null; parts.push(b); }
  return Buffer.concat(parts);
}
/** The upload routes (core.ts RAW_ROUTES): evidence files, knowledge-base documents and Trust Center documents. */
const isUpload = (method: string | undefined, p: string[]) => method === "POST" && p[0] === "ws" && (
  (p.length === 4 && (p[1] === "evidence" || p[1] === "evidence-requests") && p[3] === "files") || (p.length === 2 && p[1] === "kb-docs") || (p.length === 5 && p[1] === "trust" && p[2] === "resources" && p[4] === "file")) ||
  (method === "POST" && p.length === 3 && p[0] === "vendor-portal" && p[1] === "files"); // a vendor's evidence in the standalone portal
/** The payment provider's webhook keeps its raw body (its signature covers the exact bytes), up to 512 KB. */
const isWebhook = (method: string | undefined, p: string[]) => method === "POST" && p.length === 3 && p[0] === "billing" && p[1] === "stripe" && p[2] === "webhook";
export default async function api(req: NextApiRequest, res: NextApiResponse) {
  res.setHeader("Cache-Control", "no-store");
  const d = deps(); if (!d) { res.status(503).json({ error: "The server is not configured." }); return; }
  const path = ([] as string[]).concat(req.query.path || []).map(String);
  const upload = isUpload(req.method, path) && req.headers["content-type"] === "application/octet-stream";
  const hook = isWebhook(req.method, path);
  let body: Record<string, unknown> = {}; let raw: Uint8Array | undefined;
  if (req.method !== "GET" && req.method !== "HEAD") {
    const buf = await readBody(req, upload ? UPLOAD_MAX_BYTES : hook ? 512 * 1024 : isScimGroupWrite(req.method, path) ? SCIM_GROUP_JSON_MAX : isQuestionsWrite(req.method, path) ? QUESTIONS_BODY_MAX : answersMax(req.method, path) ?? LARGE_JSON[`${req.method} ${path.join("/")}`] ?? JSON_MAX);
    if (!buf) { send(res, path, 413, { error: upload ? `This file is larger than the ${UPLOAD_MAX_BYTES / 1024 / 1024} MB limit.` : "Request too large." }); return; }
    if (upload) { raw = new Uint8Array(buf); body = { name: String(req.query.name ?? "").slice(0, 200) }; }
    else if (hook) raw = new Uint8Array(buf);
    else if (buf.length) {
      // A JSON array is accepted only from browsers' CSP reports (Reporting API), passed on as { reports: [...] }.
      try { const v = JSON.parse(buf.toString("utf8")); body = Array.isArray(v) ? (path.join("/") === "csp-report" ? { reports: v } : {}) : v && typeof v === "object" ? v : {}; }
      catch { send(res, path, 400, { error: "Send valid JSON." }); return; }
    }
  }
  const headers = Object.fromEntries(Object.entries(req.headers).map(([k, v]) => [k, Array.isArray(v) ? v.join(",") : v]));
  // the company the page was loaded for (lib/companyHeader.ts): null when the request does not say, so the server can refuse a change without it
  const company = headers[COMPANY_HEADER.toLowerCase()] ?? null;
  // the questionnaire a vendor portal page was loaded for, in the same way: "" when the request does not say
  if (path[0] === "vendor-portal") headers[VENDOR_PAGE_HEADER.toLowerCase()] ??= "";
  const out = await handle(d, { method: String(req.method), path, body, raw, headers, company, cookies: parseCookies(req.headers.cookie), ip: clientAddress(req.headers, req.socket.remoteAddress), query: queryOf(req.url) });
  if (out.cookies) res.setHeader("Set-Cookie", out.cookies);
  const file = out.bytes !== undefined; // a file's bytes (core.ts BYTES_ROUTES): its own headers, sent as they are
  for (const [k, v] of Object.entries(out.headers ?? {})) if (RESPONSE_HEADERS.has(k.toLowerCase()) || (file && FILE_RESPONSE_HEADERS.has(k.toLowerCase()))) res.setHeader(k, v);
  res.status(out.status);
  if (file) res.end(Buffer.from(out.bytes!.buffer, out.bytes!.byteOffset, out.bytes!.byteLength));
  else if (out.body === undefined) res.end(); else send(res, path, out.status, out.body);
}
/** JSON, or for SCIM (SSO phase S6) application/scim+json with errors in SCIM's message, as RFC 7644 asks. */
function send(res: NextApiResponse, path: string[], status: number, body: unknown) {
  if (path[0] !== "scim") { res.status(status).json(body); return; }
  const b = body as { error?: unknown; schemas?: unknown };
  const out = status >= 400 && typeof b?.error === "string" && !b.schemas ? scimError(status, b.error) : body;
  res.status(status).setHeader("Content-Type", "application/scim+json; charset=utf-8"); res.end(JSON.stringify(out));
}
