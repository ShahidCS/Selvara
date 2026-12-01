/* Server-only. Legacy Office (.doc, .xls, .ppt) and Outlook (.msg) files: OLE compound files read with the bounded reader in cfb.ts.
   - The container must hold the main stream of its type (doc: WordDocument; xls: Workbook or Book; ppt: PowerPoint Document; msg: the
     property stream and message streams), otherwise the content does not match the extension.
   - Refused as encrypted: an EncryptionInfo or EncryptedPackage stream (also how an encrypted .docx/.xlsx/.pptx is stored), a Word file
     whose header says it is encrypted or obfuscated, a workbook with a FILEPASS record, a presentation with an encrypted summary or a
     CryptSession container.
   - Refused as active content: VBA projects (Macros, _VBA_PROJECT_CUR, VBA storages, a presentation's VBA info), Excel 4.0 macro sheets and
     VBA module sheets, embedded OLE objects (Word's ObjectPool, Excel's MBD storages, PowerPoint's ExOleObjStg) and packaged files
     (Ole10Native).
   - msg: every attachment (__attach_version1.0_#*) is checked with the same policy as the email itself (its file name from 3707 or 3704,
     its data from 37010102); an attached message (3701000D) is checked as a message, one level deeper; anything else (an OLE object, a
     link to a file elsewhere) is refused. */
import { isCfb, readCfb, type Cfb } from "./cfb";
import { Budget, MAX_DEPTH } from "./limits";
import type { EmlSummary } from "./eml";
import { refuse, type CheckCtx, type Verdict } from "./types";

const ENCRYPTED = /^(EncryptionInfo|EncryptedPackage|EncryptedSummary)$/i;
const MACROS = /^(Macros|_VBA_PROJECT_CUR|VBA|_VBA_PROJECT)$/i;
const OBJECTS = /^(\u0001Ole10Native|MBD[0-9A-F]{8})$/i;

/** An encrypted Office Open XML file is an OLE container: "encrypted" when it is one, otherwise the content does not match. */
export function cfbInsteadOfZip(bytes: Uint8Array, ctx: CheckCtx): Verdict {
  const c = readCfb(bytes, ctx.budget);
  return c.entries.some((e) => ENCRYPTED.test(e.name)) ? refuse("encrypted", "encrypted Office document (EncryptionInfo)") : refuse("mismatch", "OLE container, not ZIP");
}

export function checkOle(ext: string, bytes: Uint8Array, ctx: CheckCtx): Verdict {
  if (!isCfb(bytes)) return refuse("mismatch", "no OLE signature");
  const c = readCfb(bytes, ctx.budget);
  if (c.entries.some((e) => ENCRYPTED.test(e.name))) return refuse("encrypted", "EncryptionInfo or EncryptedPackage");
  if (ext === "msg") return checkMsg(c, "", ctx, 0);
  if (c.entries.some((e) => MACROS.test(e.name))) return refuse("active-content", "VBA macros");
  if (c.entries.some((e) => OBJECTS.test(e.name))) return refuse("active-content", "embedded OLE object");
  const stream = (p: string) => { const e = c.find(p); return e?.type === "stream" ? e : undefined; };
  if (ext === "doc") {
    const wd = stream("/WordDocument"); if (!wd) return refuse("mismatch", "no WordDocument stream");
    const fib = c.read(wd); if (fib.length < 12 || (fib[0] | (fib[1] << 8)) !== 0xa5ec) return refuse("mismatch", "no Word header");
    if ((fib[10] | (fib[11] << 8)) & 0x0100) return refuse("encrypted", "Word header: encrypted");
    if (c.children("/ObjectPool").length) return refuse("active-content", "embedded OLE object (ObjectPool)");
    return null;
  }
  if (ext === "xls") {
    const wb = stream("/Workbook") ?? stream("/Book"); if (!wb) return refuse("mismatch", "no Workbook stream");
    return biff(c.read(wb));
  }
  if (ext === "ppt") {
    const pd = stream("/PowerPoint Document"); if (!pd) return refuse("mismatch", "no PowerPoint Document stream");
    return pptRecords(c.read(pd));
  }
  return refuse("mismatch", "unknown OLE type");
}

/** The workbook globals (BIFF8): FILEPASS means encrypted; a BOUNDSHEET of an Excel 4.0 macro sheet or a VBA module is active content. */
function biff(b: Uint8Array): Verdict {
  let p = 0; let n = 0;
  while (p + 4 <= b.length && n++ < 100_000) {
    const type = b[p] | (b[p + 1] << 8), len = b[p + 2] | (b[p + 3] << 8);
    if (n === 1 && type !== 0x0809) return refuse("mismatch", "no BIFF BOF record");
    const body = b.subarray(p + 4, p + 4 + len);
    if (type === 0x002f) return refuse("encrypted", "FILEPASS record");
    if (type === 0x0085 && body.length >= 6 && (body[5] === 0x01 || body[5] === 0x06)) return refuse("active-content", body[5] === 1 ? "Excel 4.0 macro sheet" : "VBA module sheet");
    if (type === 0x000a) return null; // the end of the globals
    p += 4 + len;
  }
  return refuse("unreadable", "workbook globals without an end");
}

/** PowerPoint records: VBA info (0x03FF, 0x0400) and embedded OLE storage (0x1011) are active content; a CryptSession10 container (0x2F14) is encryption. */
function pptRecords(b: Uint8Array): Verdict {
  const stack: [number, number][] = [[0, b.length]]; let n = 0;
  while (stack.length) {
    const [from, to] = stack.pop()!;
    for (let p = from; p + 8 <= to; ) {
      if (++n > 200_000) throw new RangeError("records");
      const ver = b[p] & 0x0f, type = b[p + 2] | (b[p + 3] << 8);
      const len = (b[p + 4] | (b[p + 5] << 8) | (b[p + 6] << 16) | (b[p + 7] << 24)) >>> 0;
      if (p + 8 + len > to) return refuse("unreadable", "presentation record outside its container");
      if (type === 0x03ff || type === 0x0400) return refuse("active-content", "VBA project");
      if (type === 0x1011) return refuse("active-content", "embedded OLE object");
      if (type === 0x2f14) return refuse("encrypted", "CryptSession10 container");
      if (ver === 0x0f) stack.push([p + 8, p + 8 + len]);
      p += 8 + len;
    }
  }
  return null;
}

/* ---- Outlook messages ---- */
const text = (c: Cfb, storage: string, id: string): string => {
  const u = c.find(`${storage}/__substg1.0_${id}001F`); if (u?.type === "stream") return Buffer.from(c.read(u)).toString("utf16le").replace(/\u0000+$/, "");
  const a = c.find(`${storage}/__substg1.0_${id}001E`); if (a?.type === "stream") return Buffer.from(c.read(a)).toString("latin1").replace(/\u0000+$/, "");
  return "";
};
function checkMsg(c: Cfb, storage: string, ctx: CheckCtx, level: number): Verdict {
  const here = c.children(storage);
  if (!here.some((e) => e.type === "stream" && e.name.toLowerCase() === "__properties_version1.0") || !here.some((e) => /^__substg1\.0_/i.test(e.name))) return refuse("mismatch", "no message property streams");
  for (const a of here.filter((e) => e.type === "storage" && /^__attach_version1\.0_#[0-9a-f]{8}$/i.test(e.name))) {
    const data = c.find(`${a.path}/__substg1.0_37010102`);
    const inner = c.find(`${a.path}/__substg1.0_3701000D`);
    const name = text(c, a.path, "3707") || text(c, a.path, "3704");
    if (data?.type === "stream") {
      if (ctx.depth + 1 > MAX_DEPTH) return refuse("unsafe", "attachments nested too deeply");
      const v = ctx.nested(name, c.read(data), { ...ctx, depth: ctx.depth + 1 });
      if (v) return v.code === "encrypted" ? v : refuse("attachment", `${name || "unnamed attachment"}: ${v.code} (${v.detail})`);
    } else if (inner?.type === "storage") {
      if (ctx.depth + 1 > MAX_DEPTH || level >= MAX_DEPTH) return refuse("unsafe", "messages nested too deeply");
      if (!c.children(inner.path).some((e) => e.name.toLowerCase() === "__properties_version1.0")) return refuse("attachment", `${name || "unnamed attachment"}: embedded OLE object`);
      const v = checkMsg(c, inner.path, { ...ctx, depth: ctx.depth + 1 }, level + 1);
      if (v) return v.code === "encrypted" || v.code === "attachment" ? v : refuse("attachment", `${name || "attached message"}: ${v.code} (${v.detail})`);
    } else return refuse("attachment", `${name || "unnamed attachment"}: no attached data (a link or an object)`);
  }
  return null;
}

/* ---- reading an Outlook message for its preview (WS2, phase 1b; server/files/preview.ts) ---- */
/** The time a message was sent (PR_CLIENT_SUBMIT_TIME 0x0039, else PR_MESSAGE_DELIVERY_TIME 0x0E06), from the fixed-length properties of the
 *  top-level property stream (a 32-byte header, then 16-byte entries: type, id, flags, value; PT_SYSTIME is a FILETIME). "" when absent. */
function sentAt(c: Cfb): string {
  const e = c.find("/__properties_version1.0"); if (e?.type !== "stream") return "";
  const p = c.read(e); const v = new DataView(p.buffer, p.byteOffset, p.byteLength); const found: Record<number, number> = {};
  for (let o = 32; o + 16 <= p.length && o < 32 + 16 * 4096; o += 16) {
    if (v.getUint16(o, true) !== 0x0040) continue;
    const ms = Number(v.getBigUint64(o + 8, true) / 10_000n) - 11_644_473_600_000;
    found[v.getUint16(o + 2, true)] = ms;
  }
  const ms = found[0x0039] ?? found[0x0e06];
  return ms && Number.isFinite(ms) && ms > 0 && ms < 8.64e15 ? new Date(ms).toUTCString() : "";
}
/** What the viewer shows of an Outlook message: sender, recipients as Outlook displays them, subject, time sent, the plain text body (or
 *  the HTML body when there is no text), and each attachment's name and size (an attached message counts as one attachment, not opened). */
export function readMsg(bytes: Uint8Array): EmlSummary {
  const c = readCfb(bytes, new Budget());
  const name = text(c, "", "0C1A") || text(c, "", "0042"); const addr = text(c, "", "5D01") || text(c, "", "0C1F");
  const htmlBin = c.find("/__substg1.0_10130102");
  const html = htmlBin?.type === "stream" ? new TextDecoder("utf-8").decode(c.read(htmlBin)) : text(c, "", "1013");
  const attachments = c.children("").filter((e) => e.type === "storage" && /^__attach_version1\.0_#[0-9a-f]{8}$/i.test(e.name)).map((a) => {
    const data = c.find(`${a.path}/__substg1.0_37010102`);
    return { name: text(c, a.path, "3707") || text(c, a.path, "3704") || "attachment", size: data?.type === "stream" ? data.size : 0 };
  });
  return {
    headers: { from: name && addr && name !== addr ? `${name} <${addr}>` : name || addr, to: text(c, "", "0E04"), cc: text(c, "", "0E03"), date: sentAt(c), subject: text(c, "", "0037") },
    text: text(c, "", "1000") || null, html: html || null, attachments,
  };
}
