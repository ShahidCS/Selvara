/* Server-only. JSON previews of stored files (WS2, phase 1b): what the viewer shows of an email (.eml, .msg), a CSV or a text file. Nothing
   here returns HTML: an email's HTML body is turned into plain text on the server (scripts, styles and comments dropped with their content,
   every tag removed, entities decoded), and the browser shows every value as text. Headers are
   cleaned (control, bidirectional and zero-width characters removed, whitespace collapsed, length capped); attachments are listed by name
   and size only. Angle brackets that entities decode into become ‹ › (so "&lt;script&gt;" reads as text, never as a tag). A CSV is returned as its raw text (the browser lays it out as a table of text cells; nothing is evaluated). The parsers are
   the upload check's own (server/upload: eml.ts, ole.ts with the bounded cfb.ts reader, text.ts). */
import { PREVIEW_LIMITS as L, type FilePreview, type PreviewKind } from "@/lib/fileAccess";
import { readEml, type EmlSummary } from "../upload/eml";
import { readMsg } from "../upload/ole";
import { decodeText } from "../upload/text";

// C0 and C1 controls (tab and newline kept in bodies), bidirectional controls and zero-width characters
const CONTROLS = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f]/g;
const BIDI = /[\u200e\u200f\u202a-\u202e\u2066-\u2069\u061c]/g;
const ZERO_WIDTH = /[\u200b-\u200d\u2060\ufeff\u180e]/g;
/** A header value: one line of plain text, capped. */
export const cleanHeader = (v: string, max: number = L.HEADER_CHARS) =>
  v.replace(/[\r\n\t]+/g, " ").replace(CONTROLS, "").replace(BIDI, "").replace(ZERO_WIDTH, "").replace(/\s{2,}/g, " ").trim().slice(0, max);
/** A body: plain text with line breaks, without controls (other than tab and newline), bidirectional or zero-width characters. */
const cleanBody = (v: string) => v.replace(/\r\n?/g, "\n").replace(CONTROLS, "").replace(BIDI, "").replace(ZERO_WIDTH, "");

const NAMED: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ", ndash: "–", mdash: "—", hellip: "…", rsquo: "’", lsquo: "‘", rdquo: "”", ldquo: "“", copy: "©", reg: "®", trade: "™", euro: "€", pound: "£" };
const entity = (m: string, body: string) => {
  if (body[0] === "#") { const n = body[1] === "x" || body[1] === "X" ? parseInt(body.slice(2), 16) : parseInt(body.slice(1), 10); return Number.isFinite(n) && n > 0 && n <= 0x10ffff ? String.fromCodePoint(n) : ""; }
  return NAMED[body.toLowerCase()] ?? m;
};
const TAG = /<\/?[a-zA-Z!?][^>]*>?/g;
/** HTML to plain text, on the server. The result never contains "<" or ">", so it never contains a tag. */
export function htmlToText(html: string): string {
  const s = html.slice(0, 2 * 1024 * 1024)
    .replace(/<!--[\s\S]*?(-->|$)/g, "")
    .replace(/<(script|style|head|title|template|noscript|iframe|object|svg|math)\b[\s\S]*?(<\/\1\s*>|$)/gi, "")
    .replace(/<(br|hr)\b[^>]*>/gi, "\n")
    .replace(/<\/(p|h[1-6]|table|blockquote|pre)\s*>/gi, "\n\n")
    .replace(/<\/(div|tr|li|section|article|header|footer)\s*>/gi, "\n")
    .replace(/<(td|th)\b[^>]*>/gi, "\t")
    .replace(TAG, "")
    .replace(/&(#x?[0-9a-f]{1,7}|[a-z]{2,8});/gi, entity)
    // text that decoded into angle brackets ("&lt;script&gt;") keeps its words but can never form a tag in anyone's renderer
    .replace(/[<>]/g, (c) => (c === "<" ? "‹" : "›"));
  return s.replace(/[ \t ]+\n/g, "\n").replace(/\n{3,}/g, "\n\n").replace(/[  ]{2,}/g, " ").trim();
}

/** Thrown when a stored file cannot be read for a preview (it is still available for download). */
export class PreviewUnreadable extends Error {}

function emailPreview(name: string, s: EmlSummary): FilePreview {
  const fromHtml = s.text === null && s.html !== null;
  const raw = s.text !== null ? cleanBody(s.text) : s.html !== null ? cleanBody(htmlToText(s.html)) : "";
  return {
    kind: "email", name,
    content: {
      headers: { from: cleanHeader(s.headers.from, L.ADDRESS_CHARS), to: cleanHeader(s.headers.to, L.ADDRESS_CHARS), cc: cleanHeader(s.headers.cc, L.ADDRESS_CHARS), date: cleanHeader(s.headers.date, 100), subject: cleanHeader(s.headers.subject) },
      body: raw.slice(0, L.EMAIL_BODY_CHARS), bodyFrom: s.text !== null ? "text" : fromHtml ? "html" : "none", truncated: raw.length > L.EMAIL_BODY_CHARS || s.attachments.length > L.ATTACHMENTS,
      attachments: s.attachments.slice(0, L.ATTACHMENTS).map((a) => ({ name: cleanHeader(a.name, 200) || "attachment", size: a.size })),
    },
  };
}

/** The JSON preview of a stored file of this kind (email, CSV or text). */
export function buildPreview(kind: PreviewKind, name: string, ext: string, bytes: Uint8Array): FilePreview {
  try {
    if (kind === "email") return emailPreview(name, ext === "msg" ? readMsg(bytes) : readEml(bytes));
    if (kind === "csv" || kind === "text") {
      const t = decodeText(bytes); if (t === null) throw new PreviewUnreadable("not UTF-8 or UTF-16 text");
      return { kind, name, content: { text: t.slice(0, L.TEXT_CHARS), truncated: t.length > L.TEXT_CHARS } };
    }
  } catch (e) { throw e instanceof PreviewUnreadable ? e : new PreviewUnreadable(e instanceof Error ? e.message : "unreadable"); }
  throw new PreviewUnreadable(`no JSON preview for ${kind}`);
}
