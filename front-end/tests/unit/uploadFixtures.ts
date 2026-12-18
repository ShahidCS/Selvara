/* WS5 test fixtures, built in memory (no binary file is committed, none is real malware; EICAR is the industry's harmless test string).
   Office Open XML and OpenDocument with a small ZIP writer, legacy Office and Outlook files with the `cfb` package (a test-only
   dependency), pictures with pngjs and jpeg-js, emails by hand. */
import { crc32, deflateRawSync } from "node:zlib";
import * as CFB from "cfb";
import { PNG } from "pngjs";
import * as jpeg from "jpeg-js";

export const enc = (s: string) => new TextEncoder().encode(s);
export const EICAR = "X5O!P%@AP[4\\PZX54(P^)7CC)7}$EICAR-STANDARD-ANTIVIRUS-TEST-FILE!$H+H*";

/** A minimal ZIP writer: stored or deflated entries, in the order given (the first is first in the file). */
export function zip(files: Record<string, string | Uint8Array>, opts: { deflate?: boolean; fakeSize?: Record<string, number>; store?: string[] } = {}): Uint8Array {
  const locals: Buffer[] = []; const central: Buffer[] = []; let offset = 0; let n = 0;
  for (const [name, content] of Object.entries(files)) {
    const raw = typeof content === "string" ? enc(content) : content; const deflate = opts.deflate && !opts.store?.includes(name);
    const data = deflate ? deflateRawSync(raw) : Buffer.from(raw); const nm = Buffer.from(name); const size = opts.fakeSize?.[name] ?? raw.length; const crc = crc32(raw);
    const lh = Buffer.alloc(30); lh.writeUInt32LE(0x04034b50, 0); lh.writeUInt16LE(20, 4); lh.writeUInt16LE(deflate ? 8 : 0, 8); lh.writeUInt32LE(crc, 14);
    lh.writeUInt32LE(data.length, 18); lh.writeUInt32LE(size, 22); lh.writeUInt16LE(nm.length, 26);
    const ch = Buffer.alloc(46); ch.writeUInt32LE(0x02014b50, 0); ch.writeUInt16LE(20, 4); ch.writeUInt16LE(20, 6); ch.writeUInt16LE(deflate ? 8 : 0, 10); ch.writeUInt32LE(crc, 16);
    ch.writeUInt32LE(data.length, 20); ch.writeUInt32LE(size, 24); ch.writeUInt16LE(nm.length, 28); ch.writeUInt32LE(offset, 42);
    locals.push(lh, nm, data); central.push(ch, nm); offset += 30 + nm.length + data.length; n++;
  }
  const cd = Buffer.concat(central); const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(n, 8); end.writeUInt16LE(n, 10); end.writeUInt32LE(cd.length, 12); end.writeUInt32LE(offset, 16);
  return new Uint8Array(Buffer.concat([...locals, cd, end]));
}

/* ---- Office Open XML ---- */
const CT = (main: string) => `<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Override PartName="/${main}" ContentType="application/vnd.openxmlformats-officedocument.${main.startsWith("word") ? "wordprocessingml.document" : main.startsWith("xl") ? "spreadsheetml.sheet" : "presentationml.presentation"}.main+xml"/></Types>`;
export const DOC_XML = `<w:document><w:body><w:p><w:r><w:t>Access review, synthetic</w:t></w:r></w:p></w:body></w:document>`;
export const HYPERLINK = `<Relationships><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/hyperlink" Target="https://example.test/policy" TargetMode="External"/></Relationships>`;
export const docx = (extra: Record<string, string | Uint8Array> = {}, opts?: Parameters<typeof zip>[1]) =>
  zip({ "[Content_Types].xml": CT("word/document.xml"), "word/document.xml": DOC_XML, "word/_rels/document.xml.rels": HYPERLINK, ...extra }, opts);
export const xlsx = (extra: Record<string, string | Uint8Array> = {}) => zip({ "[Content_Types].xml": CT("xl/workbook.xml"), "xl/workbook.xml": "<workbook/>", "xl/worksheets/sheet1.xml": "<worksheet/>", ...extra });
export const pptx = (extra: Record<string, string | Uint8Array> = {}) => zip({ "[Content_Types].xml": CT("ppt/presentation.xml"), "ppt/presentation.xml": "<p:presentation/>", "ppt/slides/slide1.xml": "<p:sld/>", ...extra });
/** A .docm: the same package with the macro-enabled content type and its VBA project. */
export const docm = () => zip({ "[Content_Types].xml": CT("word/document.xml").replace("wordprocessingml.document.main", "wordprocessingml.document.macroEnabled.main").replace("openxmlformats-officedocument.wordprocessingml", "ms-word"), "word/document.xml": DOC_XML, "word/vbaProject.bin": "VBA" });

/* ---- OpenDocument ---- */
const ODF_MIME = { odt: "application/vnd.oasis.opendocument.text", ods: "application/vnd.oasis.opendocument.spreadsheet", odp: "application/vnd.oasis.opendocument.presentation" };
export const odf = (ext: keyof typeof ODF_MIME, extra: Record<string, string | Uint8Array> = {}, manifestExtra = "") => zip({
  mimetype: ODF_MIME[ext],
  "META-INF/manifest.xml": `<?xml version="1.0"?><manifest:manifest xmlns:manifest="urn:oasis:names:tc:opendocument:xmlns:manifest:1.0"><manifest:file-entry manifest:full-path="/" manifest:media-type="${ODF_MIME[ext]}"/><manifest:file-entry manifest:full-path="content.xml" manifest:media-type="text/xml"/>${manifestExtra}</manifest:manifest>`,
  "content.xml": `<?xml version="1.0"?><office:document-content xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0"><office:scripts/><office:body><office:text>Synthetic</office:text></office:body></office:document-content>`,
  "styles.xml": "<office:document-styles/>", ...extra,
}, { deflate: true, store: ["mimetype"] });

/* ---- OLE compound files (legacy Office, Outlook) ---- */
export function ole(streams: Record<string, Uint8Array | string>): Uint8Array {
  const c = CFB.utils.cfb_new();
  for (const [path, data] of Object.entries(streams)) CFB.utils.cfb_add(c, path, typeof data === "string" ? Buffer.from(data, "latin1") : Buffer.from(data));
  return new Uint8Array(CFB.write(c, { type: "buffer" }) as Buffer);
}
/** A Word 97 FIB: wIdent 0xA5EC, flags (0x0100: encrypted). */
export const fib = (flags = 0) => { const b = Buffer.alloc(64); b.writeUInt16LE(0xa5ec, 0); b.writeUInt16LE(0x00c1, 2); b.writeUInt16LE(flags, 10); return new Uint8Array(b); };
export const doc = (extra: Record<string, Uint8Array | string> = {}, flags = 0) => ole({ "/WordDocument": fib(flags), "/1Table": new Uint8Array(32), ...extra });
const rec = (type: number, body: Uint8Array = new Uint8Array(0)) => { const b = Buffer.alloc(4 + body.length); b.writeUInt16LE(type, 0); b.writeUInt16LE(body.length, 2); Buffer.from(body).copy(b, 4); return b; };
/** A BIFF8 workbook globals stream: BOF, optional records, EOF. */
export const biff = (...records: Buffer[]) => new Uint8Array(Buffer.concat([rec(0x0809, new Uint8Array(16)), ...records, rec(0x000a)]));
export const boundsheet = (dt: number) => { const body = new Uint8Array(8); body[5] = dt; body[6] = 1; return rec(0x0085, body); };
export const filepass = () => rec(0x002f, new Uint8Array(6));
export const xls = (records: Buffer[] = [boundsheet(0)], extra: Record<string, Uint8Array | string> = {}) => ole({ "/Workbook": biff(...records), ...extra });
/** A PowerPoint record (header: version/instance, type, length). */
export const pptRec = (type: number, body: Uint8Array = new Uint8Array(0), container = false) => { const b = Buffer.alloc(8 + body.length); b.writeUInt16LE(container ? 0x000f : 0, 0); b.writeUInt16LE(type, 2); b.writeUInt32LE(body.length, 4); Buffer.from(body).copy(b, 8); return new Uint8Array(b); };
export const ppt = (inner: Uint8Array[] = [pptRec(0x03e9, new Uint8Array(40))], extra: Record<string, Uint8Array | string> = {}) =>
  ole({ "/PowerPoint Document": pptRec(0x03e8, new Uint8Array(Buffer.concat(inner.map((x) => Buffer.from(x)))), true), "/Current User": new Uint8Array(20), ...extra });
const utf16 = (s: string) => new Uint8Array(Buffer.from(s + "\u0000", "utf16le"));
/** An Outlook message, with attachments (name and bytes) and optionally an attached message. */
export function msg(attachments: { name: string; data: Uint8Array }[] = [], inner?: { name: string; attachments: { name: string; data: Uint8Array }[] }): Uint8Array {
  const s: Record<string, Uint8Array | string> = { "/__properties_version1.0": new Uint8Array(32), "/__substg1.0_0037001F": utf16("Quarterly access review (synthetic)"), "/__substg1.0_1000001F": utf16("See attached.") };
  attachments.forEach((a, i) => {
    const p = `/__attach_version1.0_#${String(i).padStart(8, "0")}`;
    s[`${p}/__properties_version1.0`] = new Uint8Array(16); s[`${p}/__substg1.0_3707001F`] = utf16(a.name); s[`${p}/__substg1.0_37010102`] = a.data;
  });
  if (inner) {
    const p = `/__attach_version1.0_#${String(attachments.length).padStart(8, "0")}`; const m = `${p}/__substg1.0_3701000D`;
    s[`${p}/__properties_version1.0`] = new Uint8Array(16); s[`${p}/__substg1.0_3707001F`] = utf16(inner.name);
    s[`${m}/__properties_version1.0`] = new Uint8Array(24); s[`${m}/__substg1.0_0037001F`] = utf16("Forwarded (synthetic)");
    inner.attachments.forEach((a, i) => { const q = `${m}/__attach_version1.0_#${String(i).padStart(8, "0")}`; s[`${q}/__properties_version1.0`] = new Uint8Array(16); s[`${q}/__substg1.0_3707001F`] = utf16(a.name); s[`${q}/__substg1.0_37010102`] = a.data; });
  }
  return ole(s);
}
/** An encrypted Office Open XML file as Office writes it: an OLE container with EncryptionInfo and EncryptedPackage. */
export const encryptedDocx = () => ole({ "/EncryptionInfo": new Uint8Array(64), "/EncryptedPackage": new Uint8Array(4200), "/\u0006DataSpaces/Version": new Uint8Array(16) });

/* ---- email ---- */
export const b64 = (b: Uint8Array) => Buffer.from(b).toString("base64").replace(/(.{76})/g, "$1\r\n");
export function eml(parts: { name?: string; type: string; data: Uint8Array; inline?: boolean }[] = [], headers = ""): Uint8Array {
  const B = "SYNTHETIC-BOUNDARY-1";
  const head = `From: Jordan Avery <jordan@acme.example>\r\nTo: Priya Nair <priya@acme.example>\r\nSubject: Access review (synthetic)\r\nDate: Tue, 1 Dec 2026 09:00:00 +0000\r\nMessage-ID: <synthetic-1@acme.example>\r\nMIME-Version: 1.0\r\n${headers}`;
  if (!parts.length) return enc(`${head}Content-Type: text/plain; charset=utf-8\r\n\r\nPlease see the review notes.\r\n`);
  const body = parts.map((p) => `--${B}\r\nContent-Type: ${p.type}${p.name ? `; name="${p.name}"` : ""}\r\nContent-Transfer-Encoding: base64\r\n${p.name ? `Content-Disposition: ${p.inline ? "inline" : "attachment"}; filename="${p.name}"\r\n` : ""}\r\n${b64(p.data)}\r\n`).join("");
  return enc(`${head}Content-Type: multipart/mixed; boundary="${B}"\r\n\r\nThis is a multi-part message.\r\n--${B}\r\nContent-Type: text/plain; charset=utf-8\r\nContent-Transfer-Encoding: quoted-printable\r\n\r\nPlease see the attached review=2E\r\n${body}--${B}--\r\n`);
}

/* ---- pictures ---- */
export function png(w = 2, h = 2, extraChunk?: { type: string; data: Uint8Array }): Uint8Array {
  const img = { width: w, height: h, data: Buffer.alloc(w * h * 4, 0x80) };
  const out = PNG.sync.write(img);
  if (!extraChunk) return new Uint8Array(out);
  // insert an ancillary chunk (for example tEXt or eXIf) after IHDR; the CRC is computed so the file stays valid
  const t = Buffer.from(extraChunk.type, "latin1"); const d = Buffer.from(extraChunk.data);
  const chunk = Buffer.alloc(12 + d.length); chunk.writeUInt32BE(d.length, 0); t.copy(chunk, 4); d.copy(chunk, 8); chunk.writeUInt32BE(crc32(Buffer.concat([t, d])), 8 + d.length);
  return new Uint8Array(Buffer.concat([out.subarray(0, 33), chunk, out.subarray(33)]));
}
/** A small JPEG with an EXIF APP1 segment (orientation 6, and a synthetic camera model string) right after SOI. */
export function jpegWithExif(w = 4, h = 2, orientation = 6): Uint8Array {
  const base = jpeg.encode({ width: w, height: h, data: Buffer.alloc(w * h * 4, 0x60) }, 90).data;
  const tiff = Buffer.alloc(8 + 2 + 2 * 12 + 4 + 16); tiff.write("MM", 0, "latin1"); tiff.writeUInt16BE(42, 2); tiff.writeUInt32BE(8, 4); tiff.writeUInt16BE(2, 8);
  tiff.writeUInt16BE(0x0112, 10); tiff.writeUInt16BE(3, 12); tiff.writeUInt32BE(1, 14); tiff.writeUInt16BE(orientation, 18);
  tiff.writeUInt16BE(0x0110, 22); tiff.writeUInt16BE(2, 24); tiff.writeUInt32BE(16, 26); tiff.writeUInt32BE(38, 30); tiff.write("SyntheticCam-01\u0000", 38, "latin1");
  const payload = Buffer.concat([Buffer.from("Exif\u0000\u0000", "latin1"), tiff]);
  const app1 = Buffer.alloc(4); app1.writeUInt16BE(0xffe1, 0); app1.writeUInt16BE(payload.length + 2, 2);
  return new Uint8Array(Buffer.concat([base.subarray(0, 2), app1, payload, base.subarray(2)]));
}

/* ---- PDF ---- */
export const pdf = (...objects: (string | Uint8Array)[]) => {
  const parts = [enc("%PDF-1.7\n%\xe2\xe3\n"), ...objects.map((o, i) => (typeof o === "string" ? enc(`${i + 1} 0 obj\n${o}\nendobj\n`) : o)), enc("trailer\n<< /Root 1 0 R >>\n%%EOF\n")];
  return new Uint8Array(Buffer.concat(parts.map((p) => Buffer.from(p))));
};
export const streamObj = (n: number, dict: string, data: Uint8Array) => new Uint8Array(Buffer.concat([Buffer.from(`${n} 0 obj\n<< ${dict} /Length ${data.length} >>\nstream\n`, "latin1"), Buffer.from(data), Buffer.from("\nendstream\nendobj\n")]));
export const PLAIN_PDF = pdf("<< /Type /Catalog /Pages 2 0 R >>", "<< /Type /Pages /Kids [3 0 R] /Count 1 >>", "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 200] >>"); // one page: protected copies are stamped (phase 3b)
