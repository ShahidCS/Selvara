import { describe, expect, it } from "vitest";
import { crc32, deflateSync } from "node:zlib";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import * as jpegjs from "jpeg-js";
import { checkUpload, cleanLogo, HttpScanner, scannerFromEnv, type Scanner } from "@/server/upload";
import { FILE_TYPES, checkFileName, precheckUpload, SURFACE_TYPES, UPLOAD_MAX_BYTES, type UploadSurface } from "@/lib/uploadPolicy";
import {
  EICAR, PLAIN_PDF, biff, boundsheet, doc, docm, docx, enc, encryptedDocx, eml, fib, filepass, jpegWithExif, msg, odf, ole, pdf, png, ppt, pptRec, pptx, streamObj, xls, xlsx, zip,
} from "./uploadFixtures";

/* WS5 (phase 1a): the platform's one upload check, server/upload. Every sample is generated here; none is real malware. */
const check = (name: string, bytes: Uint8Array, surface: UploadSurface = "evidence", scanner: Scanner | null = null, maxBytes = UPLOAD_MAX_BYTES) =>
  checkUpload({ name, bytes, surface, maxBytes }, scanner, 1_800_000_000_000);
const codeOf = async (name: string, bytes: Uint8Array, surface: UploadSurface = "evidence") => { const r = await check(name, bytes, surface); return "code" in r ? r.code : "ok"; };

describe("WS5: the acceptance fixtures are refused with the right reason", () => {
  it("an executable renamed .pdf: contents don't match the extension", async () => {
    const r = await check("invoice.pdf", enc("MZ\x90\x00\x03\x00\x00\x00 synthetic program header"));
    expect(r).toMatchObject({ ok: false, code: "mismatch", message: "File contents don't match its extension." });
  });
  it("a .docm renamed .docx: macros", async () => expect(await check("report.docx", docm())).toMatchObject({ code: "active-content", detail: "macro-enabled content type" }));
  it("an .xlsx carrying vbaProject.bin: macros", async () => expect(await check("budget.xlsx", xlsx({ "xl/vbaProject.bin": "VBA" }))).toMatchObject({ code: "active-content", detail: expect.stringMatching(/vbaProject/) }));
  it("a PDF with JavaScript", async () => expect(await check("policy.pdf", pdf("<< /Type /Catalog /OpenAction << /S /JavaScript /JS (app.alert(1)) >> >>"))).toMatchObject({ code: "active-content", detail: "JavaScript" }));
  it("an encrypted .docx (an OLE container with EncryptionInfo)", async () => {
    expect(await check("secret.docx", encryptedDocx())).toMatchObject({ code: "encrypted", message: "Encrypted or password-protected files can't be checked, so they aren't accepted." });
  });
  it("double extensions with a blocked inner extension", async () => {
    for (const n of ["invoice.pdf.exe", "report.exe.pdf", "notes.js.txt", "scan.html.pdf"]) expect(await codeOf(n, PLAIN_PDF)).toBe("type-blocked");
    expect((await check("report.exe.pdf", PLAIN_PDF)).ok).toBe(false);
    expect(await codeOf("report.v1.2.pdf", PLAIN_PDF)).toBe("ok"); // a dotted title is not a disguise
  });
  it("a name with a right-to-left override (U+202E)", async () => {
    expect(await check("invoice\u202efdp.exe", PLAIN_PDF)).toMatchObject({ code: "name", message: expect.stringMatching(/^This file name isn't allowed/) });
    expect(await codeOf("report\u202ecod.pdf", PLAIN_PDF)).toBe("name");
  });
  it("an SVG", async () => expect(await check("logo.svg", enc("<svg xmlns='http://www.w3.org/2000/svg'><script>alert(1)</script></svg>"))).toMatchObject({ code: "type-blocked", message: "This file type isn't allowed for security reasons." }));
  it("an email carrying an executable", async () => {
    const r = await check("forwarded.eml", eml([{ name: "setup.exe", type: "application/octet-stream", data: enc("MZ synthetic") }]));
    expect(r).toMatchObject({ code: "attachment", detail: expect.stringMatching(/^setup\.exe: type-blocked/) });
  });
  it("the EICAR test file, whatever its type", async () => {
    expect(await check("eicar.txt", enc(EICAR))).toMatchObject({ code: "malware", message: "This file was flagged by the malware scanner." });
    expect(await codeOf("eicar.csv", enc(`a,b\n${EICAR},x\n`))).toBe("malware");
    // hidden in base64 inside an email
    expect(await check("mail.eml", eml([{ name: "notes.txt", type: "text/plain", data: enc(EICAR) }]))).toMatchObject({ code: "attachment", detail: expect.stringMatching(/malware/) });
  });
});

describe("WS5: a valid sample of every allowed type passes", () => {
  const samples: [string, Uint8Array][] = [
    ["policy.pdf", PLAIN_PDF], ["minutes.doc", doc()], ["review.docx", docx()], ["notes.odt", odf("odt")], ["notes.txt", enc("Synthetic notes\n")],
    ["register.xls", xls()], ["budget.xlsx", xlsx()], ["register.ods", odf("ods")], ["controls.csv", enc("control,owner,score\nIAM-1,Jordan,-5\n")],
    ["deck.ppt", ppt()], ["deck.pptx", pptx()], ["deck.odp", odf("odp")],
    ["mail.eml", eml([{ name: "minutes.pdf", type: "application/pdf", data: PLAIN_PDF }])], ["mail.msg", msg([{ name: "minutes.pdf", data: PLAIN_PDF }])],
    ["screen.png", png()], ["photo.jpg", jpegWithExif()], ["photo.jpeg", jpegWithExif(2, 2, 1)],
  ];
  it("covers every type on the evidence list", () => expect(samples.map((s) => s[0].split(".").pop()).sort()).toEqual([...SURFACE_TYPES.evidence].sort()));
  for (const [name, bytes] of samples) it(name, async () => {
    const r = await check(name, bytes);
    expect(r).toMatchObject({ ok: true, name, ext: name.split(".").pop(), scan: { status: "Not scanned" } });
  });
  it("documents keep their bytes; size and hash describe what is stored", async () => {
    const r = await check("review.docx", docx()); if ("code" in r) throw new Error(r.message);
    expect(r.bytes).toEqual(docx()); expect(r.size).toBe(r.bytes.length); expect(r.sha256).toBe(createHash("sha256").update(r.bytes).digest("hex"));
  });
  it("names are NFC-normalised, spaces and dots inside are fine", async () => {
    expect(await check("Re\u0301sume\u0301 Q3 v1.2.pdf", PLAIN_PDF)).toMatchObject({ ok: true, name: "R\u00e9sum\u00e9 Q3 v1.2.pdf" });
  });
});

describe("WS5: pictures are decoded and encoded again", () => {
  it("a JPEG loses its EXIF segment (camera, GPS); the orientation is applied to the pixels first", async () => {
    const original = jpegWithExif(4, 2, 6);
    expect(Buffer.from(original).includes("Exif")).toBe(true); expect(Buffer.from(original).includes("SyntheticCam")).toBe(true);
    const r = await check("photo.jpg", original); if ("code" in r) throw new Error(r.message);
    const out = Buffer.from(r.bytes);
    expect(out.includes("Exif")).toBe(false); expect(out.includes("SyntheticCam")).toBe(false);
    expect([...out.subarray(0, 3)]).toEqual([0xff, 0xd8, 0xff]);
    const img = jpegjs.decode(out, { useTArray: true }); expect([img.width, img.height]).toEqual([2, 4]); // turned 90 degrees, as the EXIF said
    expect(r.size).toBe(out.length); expect(r.sha256).toBe(createHash("sha256").update(out).digest("hex")); expect(r.sha256).not.toBe(createHash("sha256").update(original).digest("hex"));
  });
  it("a PNG loses its text and EXIF chunks and anything glued after it", async () => {
    const withText = png(3, 3, { type: "tEXt", data: enc("Comment\u0000synthetic secret note") });
    const glued = new Uint8Array(Buffer.concat([Buffer.from(png(3, 3, { type: "eXIf", data: enc("MM\u0000*synthetic") })), Buffer.from("PK\x03\x04 trailing archive")]));
    for (const b of [withText, glued]) {
      const r = await check("screen.png", b); if ("code" in r) throw new Error(r.message);
      const out = Buffer.from(r.bytes);
      expect(out.includes("tEXt")).toBe(false); expect(out.includes("eXIf")).toBe(false); expect(out.includes("synthetic")).toBe(false); expect(out.includes("PK")).toBe(false);
    }
  });
  it("broken or oversized pictures are refused", async () => {
    expect(await codeOf("x.png", enc("\x89PNG\r\n\x1a\nnot really"))).toBe("mismatch");
    expect(await codeOf("x.jpg", PLAIN_PDF)).toBe("mismatch");
    const big = Buffer.from(png(2, 2)); big.writeUInt32BE(30_000, 16); // IHDR says 30,000 pixels wide
    expect(await codeOf("x.png", new Uint8Array(big))).toBe("unsafe");
    const cut = jpegWithExif(); expect(await codeOf("x.jpg", cut.subarray(0, cut.length - 40))).toMatch(/unreadable|mismatch/);
  });
  it("a vendor logo (its own surface, PNG only) is encoded again too", () => {
    const url = `data:image/png;base64,${Buffer.from(png(4, 4, { type: "tEXt", data: enc("Comment\u0000synthetic") })).toString("base64")}`;
    const out = cleanLogo(url, 64 * 1024)!; expect(out.startsWith("data:image/png;base64,")).toBe(true);
    expect(Buffer.from(out.slice(22), "base64").includes("synthetic")).toBe(false);
    expect(cleanLogo(`data:image/png;base64,${Buffer.from(enc("\x89PNG\r\n\x1a\nbroken")).toString("base64")}`, 64 * 1024)).toBeNull();
  });
});

describe("WS5: each surface has its own list", () => {
  it("pictures: evidence only", async () => {
    expect(await codeOf("screen.png", png(), "evidence")).toBe("ok");
    for (const s of ["kb", "trust", "vendor-portal"] as UploadSurface[]) {
      expect(await check("screen.png", png(), s)).toMatchObject({ code: "type-not-allowed", message: expect.stringMatching(/^This file type isn't allowed here\. Allowed: pdf, doc, docx/) });
      expect(await codeOf("photo.jpg", jpegWithExif(), s)).toBe("type-not-allowed");
    }
  });
  it("documents, spreadsheets, presentations and email on every document surface", async () => {
    for (const s of ["evidence", "kb", "trust", "vendor-portal"] as UploadSurface[]) for (const [n, b] of [["a.docx", docx()], ["a.ods", odf("ods")], ["a.ppt", ppt()], ["a.msg", msg()]] as [string, Uint8Array][]) expect(await codeOf(n, b, s)).toBe("ok");
  });
  it("Markdown and JSON are no longer accepted anywhere", async () => {
    for (const s of ["evidence", "kb", "trust", "vendor-portal"] as UploadSurface[]) { expect(await codeOf("notes.md", enc("# notes"), s)).toBe("type-not-allowed"); expect(await codeOf("data.json", enc("{}"), s)).toBe("type-not-allowed"); }
  });
  it("pictures inside an email are accepted on every surface (owner decision: inline signature logos), still fully checked", async () => {
    const m = eml([{ name: "image001.png", type: "image/png", data: png() }, { name: "photo.jpg", type: "image/jpeg", data: jpegWithExif() }]);
    for (const s of ["evidence", "kb", "trust", "vendor-portal"] as UploadSurface[]) expect(await codeOf("mail.eml", m, s)).toBe("ok");
    const broken = eml([{ name: "image001.png", type: "image/png", data: enc("\x89PNG\r\n\x1a\nnot really") }]);
    expect(await check("mail.eml", broken, "kb")).toMatchObject({ code: "attachment", detail: expect.stringMatching(/image001\.png: mismatch/) });
    const gif = eml([{ name: "anim.gif", type: "image/gif", data: enc("GIF89a") }]);
    expect(await check("mail.eml", gif, "kb")).toMatchObject({ code: "attachment", detail: expect.stringMatching(/anim\.gif: type-blocked/) });
  });
  it("size: the company's limit, never above 4 MB; empty files are refused", async () => {
    const big = new Uint8Array(Buffer.concat([Buffer.from(PLAIN_PDF), Buffer.alloc(1024 * 1024 + 10, 0x20)]));
    expect(await check("big.pdf", big, "evidence", null, 1024 * 1024)).toMatchObject({ code: "too-large", message: "This file is larger than the 1 MB limit." });
    expect(await codeOf("big.pdf", big)).toBe("ok");
    expect(await check("huge.pdf", new Uint8Array(UPLOAD_MAX_BYTES + 1), "evidence", null, 99 * 1024 * 1024)).toMatchObject({ code: "too-large" }); // capped at 4 MB
    expect(await codeOf("empty.pdf", new Uint8Array(0))).toBe("empty");
  });
});

describe("WS5: file names", () => {
  const bad = ["", " ", "a\u0000.pdf", "../etc/passwd.pdf", "a/b.pdf", "a\\b.pdf", "..pdf", "tab\t.pdf", "c1\u0085.pdf", "zero\u200bwidth.pdf", "lrm\u200e.pdf", "iso\u2066late.pdf",
    "trailing.pdf.", "trailing.pdf ", "CON.pdf", "nul.txt", "com1.docx", "LPT9.pdf", ".hidden.pdf", "what?.pdf", "pipe|.pdf", "x".repeat(121) + ".pdf"];
  for (const n of bad) it(`refuses ${JSON.stringify(n).slice(0, 40)}`, () => expect(checkFileName(n).ok).toBe(false));
  it("accepts ordinary names", () => { for (const n of ["Access review Q3.pdf", "minutes (final).docx", "2026-12-01 board.xlsx", "\u00dcbersicht.odt", "console.log.txt"]) expect(checkFileName(n)).toMatchObject({ ok: true }); });
  it("a name without an extension is a type that isn't allowed", async () => expect(await codeOf("README", enc("x"))).toBe("type-not-allowed"));
  it("the browser's precheck gives the server's words", () => {
    expect(precheckUpload({ name: "invoice.pdf.exe", size: 10 }, "evidence", UPLOAD_MAX_BYTES)).toBe("This file type isn't allowed for security reasons.");
    expect(precheckUpload({ name: "a.png", size: 10 }, "kb", UPLOAD_MAX_BYTES)).toMatch(/isn't allowed here/);
    expect(precheckUpload({ name: "a.pdf", size: 3 * 1024 * 1024 }, "kb", 2 * 1024 * 1024)).toBe("This file is larger than the 2 MB limit.");
    expect(precheckUpload({ name: "a.pdf", size: 10 }, "kb", UPLOAD_MAX_BYTES)).toBeNull();
  });
});

describe("WS5: format checks", () => {
  it("Office Open XML: the main part must match the extension; altChunk, ActiveX, remote templates, DDE are refused", async () => {
    expect(await check("sheet.docx", xlsx())).toMatchObject({ code: "mismatch", detail: "no word/document.xml" });
    expect(await codeOf("deck.xlsx", pptx())).toBe("mismatch");
    expect(await codeOf("a.docx", docx({ "word/document.xml": DOC_ALT }))).toBe("active-content");
    expect(await codeOf("a.docx", docx({ "word/_rels/document.xml.rels": `<Relationships><Relationship Id="r9" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/aFChunk" Target="x.html"/></Relationships>` }))).toBe("active-content");
    expect(await codeOf("a.docx", docx({ "word/activeX/activeX1.xml": "<ax/>" }))).toBe("active-content");
    expect(await codeOf("a.pptx", pptx({ "ppt/embeddings/oleObject1.bin": "x" }))).toBe("active-content");
    expect(await codeOf("a.docx", enc("PK\x03\x04 broken"))).toBe("unreadable");
    expect(await codeOf("a.docx", PLAIN_PDF)).toBe("mismatch");
  });
  it("OpenDocument: a stored mimetype first, matching the extension; macros, scripts and encryption are refused", async () => {
    expect(await check("a.ods", odf("odt"))).toMatchObject({ code: "mismatch", detail: "mimetype does not match the extension" });
    expect(await codeOf("a.odt", zip({ "content.xml": "<x/>", mimetype: "application/vnd.oasis.opendocument.text" }))).toBe("mismatch");
    expect(await codeOf("a.odt", odf("odt", { "Basic/Standard/Module1.xml": "<script/>" }))).toBe("active-content");
    expect(await codeOf("a.odt", odf("odt", {}, `<manifest:file-entry manifest:full-path="Scripts/python/x.py" manifest:media-type=""/>`))).toBe("active-content");
    expect(await codeOf("a.odt", odf("odt", { "content.xml": `<office:document-content><office:event-listeners><script:event-listener script:language="ooo:script" xlink:href="vnd.sun.star.script:Standard.Module1.Main"/></office:event-listeners></office:document-content>` }))).toBe("active-content");
    expect(await codeOf("a.odt", odf("odt", {}, `<manifest:file-entry manifest:full-path="content.xml"><manifest:encryption-data manifest:checksum-type="SHA1"/></manifest:file-entry>`))).toBe("encrypted");
    expect(await codeOf("a.ods", odf("ods", { "Object 1": ole({ "/Ole10Native": "x" }) }))).toBe("active-content");
  });
  it("legacy Office: the main stream must be there; macros, embedded objects and encryption are refused", async () => {
    expect(await check("a.doc", xls())).toMatchObject({ code: "mismatch", detail: "no WordDocument stream" });
    expect(await codeOf("a.xls", doc())).toBe("mismatch");
    expect(await codeOf("a.ppt", doc())).toBe("mismatch");
    expect(await codeOf("a.doc", PLAIN_PDF)).toBe("mismatch");
    expect(await codeOf("a.doc", doc({ "/Macros/VBA/dir": "x", "/Macros/PROJECT": "x" }))).toBe("active-content");
    expect(await codeOf("a.xls", xls([boundsheet(0)], { "/_VBA_PROJECT_CUR/VBA/dir": "x" }))).toBe("active-content");
    expect(await codeOf("a.doc", doc({ "/ObjectPool/_1234/\u0001Ole10Native": "x" }))).toBe("active-content");
    expect(await codeOf("a.doc", doc({}, 0x0100))).toBe("encrypted");
    expect(await codeOf("a.xls", xls([filepass(), boundsheet(0)]))).toBe("encrypted");
    expect(await check("a.xls", xls([boundsheet(1)]))).toMatchObject({ code: "active-content", detail: "Excel 4.0 macro sheet" });
    expect(await codeOf("a.ppt", ppt([pptRec(0x03ff, pptRec(0x0400, new Uint8Array(12)), true)]))).toBe("active-content");
    expect(await codeOf("a.ppt", ppt([pptRec(0x1011, new Uint8Array(8))]))).toBe("active-content");
    expect(await codeOf("a.ppt", ppt([pptRec(0x2f14, new Uint8Array(8), true)]))).toBe("encrypted");
    expect(await codeOf("a.ppt", ppt([], { "/EncryptedSummary": "x" }))).toBe("encrypted");
    expect(await codeOf("a.xls", ole({ "/Workbook": biff(boundsheet(0)).subarray(4) }))).toBe("mismatch"); // no BOF
  });
  it("Outlook messages: attachments checked with the same policy, nested messages too", async () => {
    expect(await check("a.msg", msg([{ name: "setup.exe", data: enc("MZ") }]))).toMatchObject({ code: "attachment", detail: expect.stringMatching(/^setup\.exe: type-blocked/) });
    expect(await codeOf("a.msg", msg([{ name: "budget.xlsx", data: xlsx({ "xl/vbaProject.bin": "x" }) }]))).toBe("attachment");
    expect(await codeOf("a.msg", msg([{ name: "secret.docx", data: encryptedDocx() }]))).toBe("encrypted");
    expect(await codeOf("a.msg", msg([], { name: "Fwd.msg", attachments: [{ name: "minutes.pdf", data: PLAIN_PDF }] }))).toBe("ok");
    expect(await check("a.msg", msg([], { name: "Fwd.msg", attachments: [{ name: "run.js", data: enc("x") }] }))).toMatchObject({ code: "attachment", detail: expect.stringMatching(/run\.js/) });
    expect(await codeOf("a.msg", ole({ "/WordDocument": "x" }))).toBe("mismatch");
  });
  it("emails: MIME walked, nested messages checked, encrypted mail refused, bodies are not attachments", async () => {
    const inner = eml([{ name: "tool.exe", type: "application/octet-stream", data: enc("MZ") }]);
    expect(await check("a.eml", eml([{ type: "message/rfc822", data: inner }]))).toMatchObject({ code: "attachment", detail: expect.stringMatching(/attachment\.eml: attachment/) });
    expect(await codeOf("a.eml", eml([{ type: "message/rfc822", data: eml([{ name: "minutes.pdf", type: "application/pdf", data: PLAIN_PDF }]) }]))).toBe("ok");
    expect(await codeOf("a.eml", enc("From: a@acme.example\r\nSubject: x\r\nContent-Type: application/pkcs7-mime; smime-type=enveloped-data; name=smime.p7m\r\n\r\nMIAG\r\n"))).toBe("encrypted");
    expect(await codeOf("a.eml", enc("From: a@acme.example\r\nContent-Type: multipart/encrypted; boundary=b\r\n\r\n--b\r\n\r\nx\r\n--b--\r\n"))).toBe("encrypted");
    expect(await codeOf("a.eml", enc("From: a@acme.example\r\nContent-Type: text/html\r\n\r\n<p>Synthetic</p>\r\n"))).toBe("ok");
    expect(await codeOf("a.eml", enc("Just some text, not an email\r\n"))).toBe("mismatch");
    expect(await codeOf("a.eml", enc("From: a@acme.example\r\nContent-Type: multipart/mixed; boundary=b\r\n\r\n--b\r\nContent-Type: application/pdf; name=x.pdf\r\nContent-Transfer-Encoding: uuencode\r\n\r\nbegin\r\n--b--\r\n"))).toBe("unreadable");
    // RFC 2231 and RFC 2047 file names are decoded before the name rules apply
    const named = (h: string) => enc(`From: a@acme.example\r\nContent-Type: multipart/mixed; boundary=b\r\n\r\n--b\r\nContent-Type: application/octet-stream\r\nContent-Disposition: attachment; ${h}\r\nContent-Transfer-Encoding: base64\r\n\r\nTVo=\r\n--b--\r\n`);
    expect(await check("a.eml", named("filename*=utf-8''invoice.pdf%2Eexe"))).toMatchObject({ code: "attachment", detail: expect.stringMatching(/invoice\.pdf\.exe: type-blocked/) });
    expect(await check("a.eml", named('filename="=?utf-8?B?cmVwb3J0LmV4ZQ==?="'))).toMatchObject({ code: "attachment", detail: expect.stringMatching(/report\.exe: type-blocked/) });
  });
  it("PDF: additional actions, launch, attached files and encryption are refused; #xx escapes are decoded", async () => {
    expect(await check("a.pdf", pdf("<< /Type /Page /AA << /O 5 0 R >> >>"))).toMatchObject({ code: "active-content", detail: "additional actions (/AA)" });
    expect(await codeOf("a.pdf", pdf("<< /Type /Catalog /OpenAction << /S /Launch /F (cmd.exe) >> >>"))).toBe("active-content");
    expect(await codeOf("a.pdf", pdf("<< /Type /Catalog /Names << /EmbeddedFiles 4 0 R >> >>"))).toBe("active-content");
    expect(await check("a.pdf", pdf("<< /Type /Catalog >>", "<< /Filter /Standard /V 2 >>"), "evidence").then((r) => ("code" in r ? r.code : "ok"))).toBe("ok");
    expect(await codeOf("a.pdf", enc("%PDF-1.7\n1 0 obj << /Type /Catalog >> endobj\ntrailer << /Root 1 0 R /Encrypt 2 0 R >>\n%%EOF\n"))).toBe("encrypted");
    expect(await codeOf("a.pdf", pdf("<< /S /J#61vaScript /J#53 (x) >>"))).toBe("active-content");
    expect(await codeOf("a.pdf", pdf(streamObj(3, "/Type /ObjStm /N 1 /First 4 /Filter /FlateDecode", deflate("4 0 << /S /JavaScript /JS (x) >>"))))).toBe("active-content");
    expect(await codeOf("a.pdf", pdf("<< /Type /Catalog /OpenAction [3 0 R /Fit] >>"))).toBe("ok"); // an open action that only sets the view
  });
  it("text and CSV: UTF-8 or UTF-16 with a byte order mark, no NUL; spreadsheet formulas refused, quote-aware", async () => {
    expect(await codeOf("a.txt", new Uint8Array([0xef, 0xbb, 0xbf, ...enc("with BOM")]))).toBe("ok");
    expect(await codeOf("a.txt", new Uint8Array([0xff, 0xfe, ...Buffer.from("UTF-16 notes", "utf16le")]))).toBe("ok");
    expect(await codeOf("a.txt", new Uint8Array([0xfe, 0xff, ...Buffer.from("UTF-16 notes", "utf16le").swap16()]))).toBe("ok");
    expect(await codeOf("a.txt", new Uint8Array(Buffer.from("UTF-16 without BOM", "utf16le")))).toBe("mismatch"); // NUL bytes
    expect(await codeOf("a.txt", new Uint8Array([0x41, 0xc3, 0x28]))).toBe("mismatch"); // not UTF-8
    expect(await codeOf("a.csv", enc("name,note\n\"Priya, N\",\"=not a formula inside quotes? it is: still refused\"\n"))).toBe("active-content");
    expect(await codeOf("a.csv", enc("name,note\nx,\"a, =b\"\n"))).toBe("ok"); // = after a comma inside a quoted cell is text
    expect(await codeOf("a.csv", enc("a,b\nx,\t=HYPERLINK(1)\n"))).toBe("active-content");
    expect(await codeOf("a.csv", enc("a,b\nx,-2+3+cmd|' /C calc'!A0\n"))).toBe("active-content");
    expect(await codeOf("a.csv", enc("a;b\nx;-IMPORTXML(1)\n"))).toBe("active-content");
    expect(await codeOf("a.csv", enc("handle,phone,delta,item\n@team,+44 20 7946 0000,-5,- bullet\n"))).toBe("ok");
  });
});
const DOC_ALT = `<w:document><w:body><w:altChunk r:id="rId9"/></w:body></w:document>`;
const deflate = (s: string) => new Uint8Array(deflateSync(enc(s)));

describe("WS5: the parsers are bounded (untrusted input)", () => {
  it("a compound file whose sector chain loops is refused at once, not followed forever", async () => {
    const big = new Uint8Array(9000); big.set(fib()); // a WordDocument stream large enough to live in the main FAT
    const b = Buffer.from(ole({ "/WordDocument": big, "/1Table": new Uint8Array(32) }));
    expect((await check("a.doc", new Uint8Array(b))).ok).toBe(true);
    const fat = (b.readUInt32LE(76) + 1) * 512; const dir = (b.readUInt32LE(48) + 1) * 512;
    let start = -1;
    for (let o = dir; o < dir + 512; o += 128) if (b.subarray(o, o + 24).toString("utf16le") === "WordDocument") start = b.readUInt32LE(o + 116);
    const next = b.readUInt32LE(fat + start * 4); expect(next).toBeLessThan(0xfffffffa);
    b.writeUInt32LE(start, fat + next * 4); // the stream's second sector points back to its first: a loop
    const t = Date.now(); const r = await check("a.doc", new Uint8Array(b));
    expect(r).toMatchObject({ ok: false, code: "unreadable", detail: "bad chain" }); expect(Date.now() - t).toBeLessThan(2000);
    // the same loop entered from its second sector (this exhausts the memory of the `cfb` package's own reader, which is why it is not used to read uploads)
    for (let o = dir; o < dir + 512; o += 128) if (b.subarray(o, o + 24).toString("utf16le") === "WordDocument") b.writeUInt32LE(next, o + 116);
    expect(await check("a.doc", new Uint8Array(b))).toMatchObject({ ok: false, code: "unreadable", detail: "bad chain" });
  });
  it("ZIP bombs: declared or real expansion past the bounds", async () => {
    expect(await codeOf("a.docx", docx({}, { fakeSize: { "word/document.xml": 80 * 1024 * 1024 } }))).toBe("unsafe");
    const bomb = docx({ "word/_rels/footer1.xml.rels": "<Relationships>" + " ".repeat(20 * 1024 * 1024) + "</Relationships>" }, { deflate: true });
    expect(bomb.length).toBeLessThan(80 * 1024); expect(await codeOf("a.docx", bomb)).toBe("unsafe");
  });
  it("emails nested deeper than three levels are refused", async () => {
    let m = eml([{ name: "minutes.pdf", type: "application/pdf", data: PLAIN_PDF }]);
    for (let i = 0; i < 4; i++) m = eml([{ name: `fwd${i}.eml`, type: "message/rfc822", data: m }]);
    expect(await check("a.eml", m)).toMatchObject({ ok: false, detail: expect.stringMatching(/nested too deeply/) });
  });
  it("a PNG whose image data expands past its dimensions is refused before decoding", async () => {
    const tiny = Buffer.from(png(1, 1)); // replace the IDAT with 8 MB of zeros compressed
    const idat = deflateSync(Buffer.alloc(8 * 1024 * 1024));
    const head = tiny.subarray(0, 33); const len = Buffer.alloc(4); len.writeUInt32BE(idat.length); const type = Buffer.from("IDAT");
    const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(Buffer.concat([type, idat])));
    const iend = Buffer.from([0, 0, 0, 0, 0x49, 0x45, 0x4e, 0x44, 0xae, 0x42, 0x60, 0x82]);
    expect(await codeOf("a.png", new Uint8Array(Buffer.concat([head, len, type, idat, crc, iend])))).toBe("unsafe");
  });
});

describe("WS5: the malware scanner adapter (fake fetch)", () => {
  type Call = { url: string; init: { method: string; headers: Record<string, string>; body: Uint8Array; signal: AbortSignal } };
  const fake = (answer: (c: Call) => Promise<{ ok: boolean; status: number; json(): Promise<unknown> }>) => { const calls: Call[] = []; return { calls, fetch: (url: string, init: Call["init"]) => { calls.push({ url, init }); return answer({ url, init }); } }; };
  const json = (status: number, body: unknown) => Promise.resolve({ ok: status >= 200 && status < 300, status, json: () => Promise.resolve(body) });
  const env = { SCANNER_URL: "https://scanner.example.test/v1/", SCANNER_API_KEY: "synthetic-test-key" };
  it("clean: the file is accepted and the scan is recorded; the contract is POST {url}/scan with a bearer key and the bytes", async () => {
    const f = fake(() => json(200, { clean: true, engine: "ClamAV (synthetic)" }));
    const { scanner, state } = scannerFromEnv(env, f.fetch as never); expect(state).toBe("configured");
    const r = await check("policy.pdf", PLAIN_PDF, "evidence", scanner);
    expect(r).toMatchObject({ ok: true, scan: { status: "Clean", at: "2027-01-15T08:00:00.000Z", engine: "ClamAV (synthetic)" } });
    expect(f.calls[0].url).toBe("https://scanner.example.test/v1/scan"); expect(f.calls[0].init.method).toBe("POST");
    expect(f.calls[0].init.headers).toMatchObject({ Authorization: "Bearer synthetic-test-key", "Content-Type": "application/octet-stream" });
    expect(f.calls[0].init.body).toEqual(PLAIN_PDF);
  });
  it("infected: refused as flagged by the scanner", async () => {
    const { scanner } = scannerFromEnv(env, fake(() => json(200, { clean: false, signature: "Synthetic.Test.Signature" })).fetch as never);
    expect(await check("policy.pdf", PLAIN_PDF, "evidence", scanner)).toMatchObject({ code: "malware", message: "This file was flagged by the malware scanner.", detail: "scanner: Synthetic.Test.Signature" });
  });
  it("errors: another status, another body or a network error refuse the file (fails closed)", async () => {
    for (const answer of [() => json(500, { clean: true }), () => json(200, { ok: true }), () => json(200, null), () => Promise.reject(new Error("connection refused"))]) {
      const { scanner } = scannerFromEnv(env, fake(answer).fetch as never);
      expect(await check("policy.pdf", PLAIN_PDF, "evidence", scanner)).toMatchObject({ code: "scan-failed", message: "The file could not be scanned; try again later." });
    }
  });
  it("timeout: no answer in time refuses the file", async () => {
    const hang = fake((c) => new Promise((_res, rej) => c.init.signal.addEventListener("abort", () => rej(Object.assign(new Error("aborted"), { name: "AbortError" })))));
    const scanner = new HttpScanner("https://scanner.example.test", "synthetic-test-key", 30, hang.fetch as never);
    expect(await check("policy.pdf", PLAIN_PDF, "evidence", scanner)).toMatchObject({ code: "scan-failed", detail: "timeout" });
  });
  it("not configured: nothing is scanned and the file records it; a URL that cannot be used fails closed", async () => {
    expect(scannerFromEnv({})).toEqual({ scanner: null, state: "not configured" });
    expect(await check("policy.pdf", PLAIN_PDF)).toMatchObject({ ok: true, scan: { status: "Not scanned" } });
    for (const e of [{ SCANNER_URL: "http://scanner.example.test", SCANNER_API_KEY: "k" }, { SCANNER_URL: "https://scanner.example.test" }, { SCANNER_URL: "not a url", SCANNER_API_KEY: "k" }]) {
      const s = scannerFromEnv(e); expect(s.state).toBe("misconfigured");
      expect(await check("policy.pdf", PLAIN_PDF, "evidence", s.scanner)).toMatchObject({ code: "scan-failed" });
    }
    expect(scannerFromEnv({ SCANNER_URL: "http://localhost:3310", SCANNER_API_KEY: "k" }).state).toBe("configured"); // local testing only
  });
  it("refused files are never sent to the scanner", async () => {
    const f = fake(() => json(200, { clean: true }));
    const { scanner } = scannerFromEnv(env, f.fetch as never);
    await check("run.exe", enc("MZ"), "evidence", scanner); await check("a.docx", docm(), "evidence", scanner);
    expect(f.calls).toHaveLength(0);
  });
});

/** A clock the scanner tests above expect: 1_800_000_000_000 ms is 2027-01-15T08:00:00Z. */
describe("WS5: the test clock", () => { it("is what the scan record says", () => expect(new Date(1_800_000_000_000).toISOString()).toBe("2027-01-15T08:00:00.000Z")); });

describe("WS5: the documentation matches the policy", () => {
  it("the storage bucket's allowed MIME types (SUPABASE.md 4d) are exactly the content types Selvara stores", () => {
    const md = readFileSync(resolve(__dirname, "../../../docs/guides/SUPABASE.md"), "utf8");
    const list = md.match(/```text\n(application\/pdf, [^\n]+)\n```/)![1].split(", ");
    // The server also stores the daily signed audit checkpoint (src/server/checkpoint.ts) as application/json under platform/; user uploads
    // of .json are refused by the upload check before they reach the bucket.
    const checkpoint = readFileSync(resolve(__dirname, "../../src/server/checkpoint.ts"), "utf8");
    expect(checkpoint).toContain('"application/json"');
    expect(new Set(list)).toEqual(new Set([...Object.values(FILE_TYPES), "application/json"]));
  });
});
