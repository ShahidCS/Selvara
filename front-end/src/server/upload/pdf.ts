/* Server-only. PDF, moved from server/scan.ts (SEC-18) and extended for WS5.
   - The file starts with %PDF-.
   - Refused as encrypted, always: /Encrypt (an encrypted file cannot be checked).
   - Refused as active content: JavaScript (/JavaScript, /JS; an /OpenAction that runs script or launches a program is caught by these and
     /Launch), additional actions (/AA: run on open, close, page view, ...), launch actions, attached files (/EmbeddedFile, /EmbeddedFiles),
     rich media (Flash) and XFA forms.
   - Names written with #xx escapes are decoded first, and compressed object streams (/ObjStm, FlateDecode) are expanded and checked the same
     way; a stream hidden behind escapes or another compression is refused. Stream bodies are not searched (binary data would match by chance). */
import { inflateSync } from "node:zlib";
import { MAX_PART, latin1 } from "./limits";
import { refuse, type CheckCtx, type Verdict } from "./types";

const ACTIVE: [RegExp, string][] = [
  [/\/(JavaScript|JS)\b/, "JavaScript"],
  [/\/AA\b/, "additional actions (/AA)"],
  [/\/Launch\b/, "launch action"],
  [/\/EmbeddedFiles?\b/, "attached files"],
  [/\/RichMedia\b/, "rich media (Flash)"],
  [/\/XFA\b/, "XFA forms"],
];
/** PDF names may spell letters as #xx (/J#61vaScript); decode them so the checks see the real name. */
const names = (s: string) => s.replace(/\/[^\s/<>[\]()%]+/g, (n) => n.replace(/#([0-9a-fA-F]{2})/g, (_m, h) => String.fromCharCode(parseInt(h, 16))));
function flags(s: string): Verdict {
  const t = names(s);
  for (const [re, why] of ACTIVE) if (re.test(t)) return refuse("active-content", why);
  return null;
}
const isPdf = (b: Uint8Array) => b.length >= 5 && b[0] === 0x25 && b[1] === 0x50 && b[2] === 0x44 && b[3] === 0x46 && b[4] === 0x2d;

export function checkPdf(b: Uint8Array, ctx: CheckCtx): Verdict {
  if (!isPdf(b)) return refuse("mismatch", "no %PDF- header");
  const s = latin1(b);
  // Dictionaries outside streams (stream bodies are binary and would match by chance).
  const outside = s.replace(/stream\r?\n[\s\S]*?endstream/g, "stream endstream");
  if (/\/Encrypt\b/.test(names(outside))) return refuse("encrypted", "/Encrypt");
  const top = flags(outside); if (top) return top;
  // Object streams hold more dictionaries in compressed form: expand each and check it too.
  const named = names(s);
  const objStms = s.match(/\/ObjStm\b/g)?.length ?? 0;
  if ((named.match(/\/ObjStm\b/g)?.length ?? 0) !== objStms) return refuse("unreadable", "object stream hidden behind #xx escapes");
  for (let at = s.indexOf("/ObjStm"); at >= 0; at = s.indexOf("/ObjStm", at + 7)) {
    const kw = /stream\r?\n/g; kw.lastIndex = at; const m = kw.exec(s);
    if (!m) return refuse("unreadable", "object stream without data");
    const dict = s.slice(Math.max(0, s.lastIndexOf(" obj", at)), m.index);
    const filters = (dict.match(/\/Filter\s*(\[[^\]]*\]|\/\w+)/)?.[1] ?? "").trim();
    const len = Number(dict.match(/\/Length\s+(\d+)(?!\s+\d+\s+R)/)?.[1] ?? NaN);
    const start = m.index + m[0].length; const end = Number.isFinite(len) ? start + len : s.indexOf("endstream", start);
    if (end < start || end > s.length) return refuse("unreadable", "object stream length");
    const raw = b.subarray(start, end);
    let body: Uint8Array;
    if (!filters) body = raw;
    else if (/^(\/FlateDecode|\[\s*\/FlateDecode\s*\])$/.test(filters)) body = inflateSync(raw, { maxOutputLength: MAX_PART });
    else return refuse("unreadable", `object stream compression ${filters.slice(0, 40)}`);
    ctx.budget.take(body.length);
    const inner = latin1(body);
    if (/\/Encrypt\b/.test(names(inner))) return refuse("encrypted", "/Encrypt");
    const v = flags(inner); if (v) return v;
  }
  return null;
}
