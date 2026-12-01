/* Server-only. Email messages (.eml, RFC 5322 with MIME, RFC 2045-2049), parsed here (no dependency).
   - The file must start with a header block (field: value lines, folded lines allowed, ending at an empty line) holding at least one
     message header (From, To, Subject, Date, Message-ID, MIME-Version, Received, Return-Path), and must not contain NUL bytes.
   - MIME is walked: multipart bodies by boundary, base64 and quoted-printable decoded (any other transfer encoding is refused), nested
     messages (message/rfc822) checked as emails one level deeper. At most MAX_PARTS parts and MULTIPART_NESTING multipart levels; every
     decoded part counts against the upload's budget.
   - Every attachment (any part that is not the text or HTML body) is checked with the SAME policy as an upload to that surface: its file
     name (Content-Disposition filename, Content-Type name, RFC 2231 and RFC 2047 encodings decoded; a part without one is named from its
     type), the surface's allowlist and its content. One refused attachment refuses the whole email.
   - Refused as encrypted: S/MIME or PGP encrypted messages (multipart/encrypted, application/pkcs7-mime, application/pgp-encrypted), and any
     attachment refused as encrypted. A signature of a signed message (multipart/signed) is not an attachment. */
import { MAX_DEPTH, MAX_PART, latin1 } from "./limits";
import { refuse, type CheckCtx, type Verdict } from "./types";

const MAX_PARTS = 500, MULTIPART_NESTING = 10, MAX_HEADER = 256 * 1024;
const MESSAGE_HEADERS = new Set(["from", "to", "subject", "date", "message-id", "mime-version", "received", "return-path"]);
const TYPE_EXT: Record<string, string> = {
  "text/plain": "txt", "text/csv": "csv", "application/pdf": "pdf", "image/png": "png", "image/jpeg": "jpg", "message/rfc822": "eml",
  "application/msword": "doc", "application/vnd.ms-excel": "xls", "application/vnd.ms-powerpoint": "ppt", "application/vnd.ms-outlook": "msg",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document": "docx", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet": "xlsx",
  "application/vnd.openxmlformats-officedocument.presentationml.presentation": "pptx", "application/vnd.oasis.opendocument.text": "odt",
  "application/vnd.oasis.opendocument.spreadsheet": "ods", "application/vnd.oasis.opendocument.presentation": "odp",
};

interface Headers { [name: string]: string }
/** Splits a message (or a MIME part) into its headers and body; null when the header block is not valid. */
function split(s: string, strict: boolean): { headers: Headers; body: string } | null {
  const m = /\r?\n\r?\n/.exec(s);
  const head = m ? s.slice(0, m.index) : s; const body = m ? s.slice(m.index + m[0].length) : "";
  if (head.length > MAX_HEADER) return null;
  const headers: Headers = {}; let last = "";
  for (const line of head.split(/\r?\n/)) {
    if (!line) continue;
    if (/^[ \t]/.test(line)) { if (!last) return null; headers[last] += " " + line.trim(); continue; }
    const f = /^([!-9;-~]+):[ \t]*(.*)$/.exec(line);
    if (!f) { if (strict) return null; continue; }
    last = f[1].toLowerCase(); headers[last] = headers[last] === undefined ? f[2] : `${headers[last]}, ${f[2]}`;
  }
  return { headers, body };
}
/** "type/subtype; a=b; c=\"d\"" -> value and parameters (RFC 2231 continuations and charsets decoded). */
function params(v: string | undefined): { value: string; p: Record<string, string> } {
  const out: Record<string, string> = {}; const parts: Record<string, { val: string; encoded: boolean }[]> = {};
  const s = v ?? ""; const value = s.split(";")[0].trim().toLowerCase();
  for (const m of s.slice(s.indexOf(";") + 1 || s.length).matchAll(/([^\s=;]+)\s*=\s*("(?:[^"\\]|\\.)*"|[^;]*)/g)) {
    const k = m[1].toLowerCase(); const raw = m[2].trim(); const val = raw.startsWith('"') ? raw.slice(1, -1).replace(/\\(.)/g, "$1") : raw;
    const c = /^([^*]+)\*(?:(\d{1,3})\*?)?$/.exec(k); // name* (encoded), name*0, name*0* (continuations)
    if (c) (parts[c[1]] ??= [])[Number(c[2] ?? 0)] = { val, encoded: k.endsWith("*") };
    else out[k] = val;
  }
  for (const [k, segs] of Object.entries(parts)) {
    let charset = "utf-8"; let first = true; const chunks: Buffer[] = [];
    for (const seg of segs) {
      if (!seg) continue;
      let t = seg.val;
      if (seg.encoded && first) { const m = /^([^']*)'[^']*'(.*)$/.exec(t); if (m) { charset = m[1] || charset; t = m[2]; } }
      first = false;
      chunks.push(Buffer.from(seg.encoded ? t.replace(/%([0-9a-f]{2})/gi, (_m, h) => String.fromCharCode(parseInt(h, 16))) : t, "latin1"));
    }
    out[k] = decodeCharset(Buffer.concat(chunks), charset);
  }
  return { value, p: out };
}
function decodeCharset(b: Uint8Array, charset: string): string { try { return new TextDecoder(/^(utf-?8|us-ascii|ascii)$/i.test(charset) ? "utf-8" : charset.toLowerCase()).decode(b); } catch { return Buffer.from(b).toString("latin1"); } }
/** RFC 2047 encoded words (=?utf-8?B?...?= and =?utf-8?Q?...?=). */
const words = (s: string) => s.replace(/=\?([^?]+)\?([bq])\?([^?]*)\?=/gi, (_m, cs, enc, text) =>
  decodeCharset(enc.toLowerCase() === "b" ? Buffer.from(text, "base64") : Buffer.from(text.replace(/_/g, " ").replace(/=([0-9a-f]{2})/gi, (_x: string, h: string) => String.fromCharCode(parseInt(h, 16))), "latin1"), cs));

function decodeBody(body: string, cte: string): Uint8Array | null {
  const e = (cte || "7bit").trim().toLowerCase();
  if (e === "7bit" || e === "8bit" || e === "binary") return Buffer.from(body, "latin1");
  if (e === "base64") { const clean = body.replace(/[\r\n\t ]/g, ""); if (!/^[A-Za-z0-9+/]*={0,2}$/.test(clean)) return null; return Buffer.from(clean, "base64"); }
  if (e === "quoted-printable") return Buffer.from(body.replace(/=\r?\n/g, "").replace(/=([0-9A-Fa-f]{2})/g, (_m, h) => String.fromCharCode(parseInt(h, 16))), "latin1");
  return null;
}

export function checkEml(b: Uint8Array, ctx: CheckCtx): Verdict {
  if (b.includes(0)) return refuse("mismatch", "NUL bytes in an email");
  const msg = split(latin1(b), true);
  if (!msg || !Object.keys(msg.headers).some((h) => MESSAGE_HEADERS.has(h))) return refuse("mismatch", "no RFC 5322 header block");
  const state = { parts: 0 };
  return entity(msg.headers, msg.body, ctx, state, 0, false);
}

function entity(h: Headers, body: string, ctx: CheckCtx, state: { parts: number }, nesting: number, inSigned: boolean): Verdict {
  if (++state.parts > MAX_PARTS) throw new RangeError("parts");
  const ct = params(h["content-type"] || "text/plain"); const cd = params(h["content-disposition"]);
  const smime = /^application\/(x-)?pkcs7-mime$/.test(ct.value) && !/signed-data/i.test(ct.p["smime-type"] ?? "");
  if (ct.value === "multipart/encrypted" || smime || ct.value === "application/pgp-encrypted") return refuse("encrypted", `encrypted email (${ct.value})`);
  if (ct.value.startsWith("multipart/")) {
    if (nesting >= MULTIPART_NESTING) throw new RangeError("multipart nesting");
    const boundary = ct.p.boundary; if (!boundary || boundary.length > 200) return refuse("unreadable", "multipart without a boundary");
    const delim = `--${boundary}`; const lines = body.split(/\r?\n/);
    let cur: string[] | null = null; let closed = false; const parts: string[] = [];
    for (const line of lines) {
      if (line.startsWith(delim)) {
        const rest = line.slice(delim.length);
        if (rest.startsWith("--")) { if (cur) parts.push(cur.join("\r\n")); closed = true; break; }
        if (/^[ \t]*$/.test(rest)) { if (cur) parts.push(cur.join("\r\n")); cur = []; continue; }
      }
      if (cur) cur.push(line);
    }
    if (!closed && cur) parts.push(cur.join("\r\n")); // tolerate a missing close delimiter, but check what is there
    const signed = ct.value === "multipart/signed";
    for (const part of parts) {
      const sp = split(part, false); if (!sp) return refuse("unreadable", "MIME part headers");
      const v = entity(sp.headers, sp.body, ctx, state, nesting + 1, signed); if (v) return v;
    }
    return null;
  }
  const data = decodeBody(body, h["content-transfer-encoding"] ?? "");
  if (!data) return refuse("unreadable", `transfer encoding ${(h["content-transfer-encoding"] ?? "").slice(0, 30)}`);
  if (data.length > MAX_PART) throw new RangeError("part");
  ctx.budget.take(data.length);
  if (inSigned && /^application\/(x-)?(pkcs7-signature|pgp-signature)$/.test(ct.value)) return null; // the signature of a signed message
  const named = words(cd.p.filename || ct.p.name || "");
  const isBody = !named && cd.value !== "attachment" && (ct.value === "text/plain" || ct.value === "text/html");
  // the text or HTML body is not an attachment: only the local threat check applies (the EICAR test string, possibly hidden by base64)
  if (isBody) return ctx.local(data);
  if (ctx.depth + 1 > MAX_DEPTH) return refuse("unsafe", "attachments nested too deeply");
  const name = named || (TYPE_EXT[ct.value] ? `attachment.${TYPE_EXT[ct.value]}` : "attachment");
  const v = ctx.nested(name, data, { ...ctx, depth: ctx.depth + 1 });
  return !v ? null : v.code === "encrypted" ? v : refuse("attachment", `${name.slice(0, 80)}: ${v.code} (${v.detail})`);
}

/* ---- reading an email for its preview (WS2, phase 1b; server/files/preview.ts) ---- */
/** What the viewer shows of an email: its headers (decoded, not yet cleaned), the first text and HTML bodies, and its attachments (name and
 *  decoded size only; their content is never returned). The same bounds as the check: at most MAX_PARTS parts, MULTIPART_NESTING levels,
 *  MAX_PART a part. Throws on anything it cannot read (a stored email passed the check, so that means it changed or predates it). */
export interface EmlSummary { headers: Record<"from" | "to" | "cc" | "date" | "subject", string>; text: string | null; html: string | null; attachments: { name: string; size: number }[] }
export function readEml(b: Uint8Array): EmlSummary {
  const msg = split(latin1(b), true); if (!msg) throw new Error("no header block");
  const head = (k: string) => words(msg.headers[k] ?? "");
  const out: EmlSummary = { headers: { from: head("from"), to: head("to"), cc: head("cc"), date: head("date"), subject: head("subject") }, text: null, html: null, attachments: [] };
  const state = { parts: 0 };
  const walk = (h: Headers, body: string, nesting: number) => {
    if (++state.parts > MAX_PARTS) throw new RangeError("parts");
    const ct = params(h["content-type"] || "text/plain"); const cd = params(h["content-disposition"]);
    if (ct.value.startsWith("multipart/")) {
      if (nesting >= MULTIPART_NESTING) throw new RangeError("multipart nesting");
      const boundary = ct.p.boundary; if (!boundary || boundary.length > 200) throw new Error("boundary");
      const delim = `--${boundary}`; let cur: string[] | null = null; const parts: string[] = [];
      for (const line of body.split(/\r?\n/)) {
        if (line.startsWith(delim)) {
          const rest = line.slice(delim.length);
          if (rest.startsWith("--")) { if (cur) parts.push(cur.join("\r\n")); cur = null; break; }
          if (/^[ \t]*$/.test(rest)) { if (cur) parts.push(cur.join("\r\n")); cur = []; continue; }
        }
        if (cur) cur.push(line);
      }
      if (cur) parts.push(cur.join("\r\n"));
      for (const part of parts) { const sp = split(part, false); if (sp) walk(sp.headers, sp.body, nesting + 1); }
      return;
    }
    const data = decodeBody(body, h["content-transfer-encoding"] ?? ""); if (!data) throw new Error("transfer encoding");
    if (data.length > MAX_PART) throw new RangeError("part");
    if (/^application\/(x-)?(pkcs7-signature|pgp-signature)$/.test(ct.value)) return; // a signature is not shown
    const named = words(cd.p.filename || ct.p.name || "");
    if (!named && cd.value !== "attachment" && (ct.value === "text/plain" || ct.value === "text/html")) {
      const text = decodeCharset(data, ct.p.charset || "utf-8");
      if (ct.value === "text/plain") out.text ??= text; else out.html ??= text;
      return;
    }
    out.attachments.push({ name: named || (TYPE_EXT[ct.value] ? `attachment.${TYPE_EXT[ct.value]}` : "attachment"), size: data.length });
  };
  walk(msg.headers, msg.body, 0);
  return out;
}
