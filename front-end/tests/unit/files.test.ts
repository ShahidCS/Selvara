import { beforeEach, afterEach, describe, expect, it, vi } from "vitest";
import { createHash } from "node:crypto";
import { COOKIE, handle, type Req, type Res } from "@/server/core";
import { MemoryAuth, MemoryStore } from "@/server/memory";
import { MemoryDirectory } from "@/server/directory";
import { MemoryPlatform } from "@/server/platform";
import { MemorySupport } from "@/server/support";
import { MemoryWsStore, type Actor } from "@/server/ws/store";
import { MemoryFileStore } from "@/server/ws/files";
import type { Mailer, MailMessage } from "@/server/mail";
import { VCOOKIE } from "@/server/visitor";
import type { Deps } from "@/server/types";
import { htmlToText } from "@/server/files/preview";
import { disposition } from "@/server/files/serve";
import { PREVIEW_UNAVAILABLE, type FilePreview } from "@/lib/fileAccess";
import { totpAt } from "@/lib/totp";
import { PLAIN_PDF, docx, enc, msg, ole, png } from "./uploadFixtures";
import { onePagePdf } from "./pdfFixture";
import { acceptStored } from "./evidenceFixtures";

/* WS2 (phase 1b): View and Download for every attachment, through the one file endpoint (GET files/<surface>/<record>/<file>/<as>) and its
   public Trust Center and vendor portal counterparts, as /api runs them. For each surface: the authorised person gets the bytes (or the
   preview) with the right headers, everyone else is refused on view AND download (403, or 404 where the existing routes hide existence),
   and each served file is audited with the file and its version. Synthetic people, companies and files only. */
const ORIGIN = "https://app.example.test"; const PW = "Lantern-orbit-Quince-71";
let clock = 1_800_000_000_000; let d: Deps; let auth: MemoryAuth; let store: MemoryStore; let dir: MemoryDirectory; let files: MemoryFileStore; let ACME = ""; let GLOBEX = "";
const used = new Map<string, number>(); const sent: MailMessage[] = [];
const MAIL: Mailer = { provider: "resend", from: "Selvara <no-reply@mail.example.test>", send: async (m) => { sent.push(m); } };
let warn: ReturnType<typeof vi.spyOn>;
beforeEach(() => {
  clock = 1_800_000_000_000; used.clear(); sent.length = 0; auth = new MemoryAuth(() => clock); store = new MemoryStore(() => clock); dir = new MemoryDirectory(store);
  const plat = new MemoryPlatform(store, dir); files = new MemoryFileStore(); ACME = dir.addCompany("acme-eu", "Acme Test Co"); GLOBEX = dir.addCompany("globex", "Globex Test Co");
  d = { auth, store, dir, plat, sup: new MemorySupport(store, dir, plat), ws: new MemoryWsStore(store), files, site: { origin: ORIGIN, rpId: "app.example.test" }, secret: "x".repeat(40), now: () => clock, mail: MAIL };
  warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
});
/** Phase 4b: files from the vendor portal need a scanner (upload.outsideUnscanned), so these tests run with a stub that finds every file clean. */
beforeEach(() => { d.scanner = { scan: async () => ({ clean: true, engine: "Test scanner" }) }; });
afterEach(() => warn.mockRestore());
type C = Record<string, string>;
const call = (method: string, path: string, body: Record<string, unknown> = {}, cookies: C = {}, raw?: Uint8Array, ip = "198.51.100.7", query?: Record<string, string[]>): Promise<Res> => handle(d, { method, path: path.split("/").filter(Boolean), body, ip, raw, query,
  cookies, headers: { origin: ORIGIN, "content-type": raw ? "application/octet-stream" : "application/json", "user-agent": "Mozilla/5.0 Chrome/140" } } as Req);
async function code(email: string) {
  const secret = auth.secretOf(email)!; const step = Math.floor(clock / 30_000);
  if ((used.get(email) ?? -1) >= step) clock = (step + 1) * 30_000 + 1_000;
  used.set(email, Math.floor(clock / 30_000)); return totpAt(secret, clock);
}
async function member(email: string, role: string, person: string, company = ACME) {
  const id = await auth.createUser(email, PW, person); await auth.confirmUser(id);
  await store.insertProfile({ id, email, person, status: "Active", requestedAt: clock }); dir.addMember(company, id, role);
  const st = await call("POST", "auth/sign-in", { email, password: PW });
  const v = await call("POST", "auth/sign-in/verify", { ticket: (st.body as { ticket: string }).ticket, code: await code(email) });
  return { id, name: person, c: { [COOKIE]: v.cookies![0].match(new RegExp(`${COOKIE}=([^;]*)`))![1] } };
}
const body = <T,>(r: Res) => r.body as T;
const log = (action: string) => store.auditLog.filter((x) => x.action === action);
const served = () => store.auditLog.filter((x) => x.action === "file.viewed" || x.action === "file.downloaded");
const events = (name: string) => warn.mock.calls.map((c) => { try { return JSON.parse(String(c[0])); } catch { return {}; } }).filter((e) => e.event === name);
const sha = (b: Uint8Array) => createHash("sha256").update(b).digest("hex");
const get = (path: string, c: C = {}, ip?: string) => call("GET", path, {}, c, undefined, ip);
const BOTH = ["view", "download"] as const;
/** The headers every served file carries; `inline` adds the sandbox CSP. */
function expectFileHeaders(r: Res, type: string, inline: boolean, name: string) {
  expect(r.status).toBe(200); expect(r.body).toBeUndefined();
  expect(r.headers).toMatchObject({ "content-type": type, "x-content-type-options": "nosniff", "cache-control": "private, no-store", "cross-origin-resource-policy": "same-origin", "content-length": String(r.bytes!.length) });
  expect(r.headers!["content-disposition"]).toBe(disposition(inline ? "inline" : "attachment", name));
  if (inline) expect(r.headers!["content-security-policy"]).toBe("sandbox; default-src 'none'; frame-ancestors 'none'");
  else expect(r.headers!["content-security-policy"]).toBeUndefined();
}

/* ---- fixtures ---- */
const HTML_ONLY = "<html><head><title>t</title><style>p{color:red}</style><script>alert('steal')</script></head><body><p>Hello <b>team</b>,</p><p>The review is attached.<br>Thanks</p>"
  + "<img src=\"https://tracker.example.test/p.gif\" onerror=\"alert(1)\"><a href=\"javascript:alert(2)\">link</a><!-- <script>alert(3)</script> --></body></html>";
/** An email whose only body is HTML with a script in it, a tricky subject (a right-to-left override and a control character) and a PDF attachment. */
const htmlEmail = () => enc(`From: Jordan Avery <jordan@acme.example>\r\nTo: Priya Nair <priya@acme.example>\r\nCc: audit@acme.example\r\nSubject: =?utf-8?B?${Buffer.from("Access review \u202efdp.exe\u0007 (synthetic)").toString("base64")}?=\r\nDate: Tue, 1 Dec 2026 09:00:00 +0000\r\nMIME-Version: 1.0\r\nContent-Type: multipart/mixed; boundary="B1"\r\n\r\n`
  + `--B1\r\nContent-Type: text/html; charset=utf-8\r\n\r\n${HTML_ONLY}\r\n--B1\r\nContent-Type: application/pdf; name="review.pdf"\r\nContent-Transfer-Encoding: base64\r\nContent-Disposition: attachment; filename="review.pdf"\r\n\r\n${Buffer.from(PLAIN_PDF).toString("base64")}\r\n--B1--\r\n`);
const utf16 = (s: string) => new Uint8Array(Buffer.from(s + "\u0000", "utf16le"));
/** An Outlook message with only an HTML body (a script in it), a sender, recipients and one attachment. */
const htmlMsg = () => ole({
  "/__properties_version1.0": new Uint8Array(32), "/__substg1.0_0037001F": utf16("Vendor evidence (synthetic)"), "/__substg1.0_0C1A001F": utf16("Sam Lee"), "/__substg1.0_5D01001F": utf16("sam@vendor.example"),
  "/__substg1.0_0E04001F": utf16("Priya Nair"), "/__substg1.0_10130102": enc("<p>Please find <i>attached</i>.</p><script>document.location='https://evil.example.test'</script>"),
  "/__attach_version1.0_#00000000/__properties_version1.0": new Uint8Array(16), "/__attach_version1.0_#00000000/__substg1.0_3707001F": utf16("soc2.pdf"), "/__attach_version1.0_#00000000/__substg1.0_37010102": PLAIN_PDF,
});
const CSV = 'name,total,phone\r\n"\'=SUM(A1:A2)",-5,+44 20 7946 0000\r\n@team,"a ""quoted"", value",3\r\n';

/** A company admin with one evidence item holding one file of each kind. */
async function evidenceSetup() {
  const jordan = await member("jordan@acme.example", "admin", "Jordan Avery");
  const ev = body<{ id: string }>(await call("POST", "ws/evidence", { name: "Access review Q3", type: "Report", note: "Synthetic" }, jordan.c)).id;
  const up = async (name: string, bytes: Uint8Array) => { const r = await call("POST", `ws/evidence/${ev}/files`, { name }, jordan.c, bytes); expect(r.status, name).toBe(200); return body<{ id: string }>(r).id; };
  const f = { pdf: await up("minutes.pdf", PLAIN_PDF), png: await up("rack.png", png()), docx: await up("policy.docx", docx()), eml: await up("review.eml", htmlEmail()),
    msg: await up("vendor.msg", htmlMsg()), plainMsg: await up("plain.msg", msg([{ name: "notes.txt", data: enc("Synthetic notes") }])), csv: await up("export.csv", enc(CSV)), txt: await up("notes.txt", enc("Line one\nLine two \u202e")) };
  return { jordan, ev, f, path: (fileId: string) => `files/evidence/${ev}/${fileId}` };
}
const pathOf = (fileId: string) => [...files.files.keys()].find((k) => k.includes(fileId))!;
const actorFor = (tenantId: string, who: { id: string; name: string }): Actor => ({ id: who.id, name: who.name, role: "admin", tenantId, ip: "198.51.100.7" });

describe("WS2: evidence files through GET files/evidence/<id>/<file>/<as>", () => {
  it("view and download serve the stored bytes with the right headers; each served file is audited with the file and its version", async () => {
    const { jordan, ev, f, path } = await evidenceSetup();
    const n0 = store.auditLog.length;
    const view = await get(`${path(f.pdf)}/view`, jordan.c); expectFileHeaders(view, "application/pdf", true, "minutes.pdf");
    expect(Buffer.from(view.bytes!).equals(Buffer.from(PLAIN_PDF))).toBe(true);
    const down = await get(`${path(f.pdf)}/download`, jordan.c); expectFileHeaders(down, "application/pdf", false, "minutes.pdf");
    expectFileHeaders(await get(`${path(f.png)}/view`, jordan.c), "image/png", true, "rack.png");
    expectFileHeaders(await get(`${path(f.docx)}/download`, jordan.c), "application/vnd.openxmlformats-officedocument.wordprocessingml.document", false, "policy.docx");
    expectFileHeaders(await get(`${path(f.eml)}/download`, jordan.c), "message/rfc822", false, "review.eml");
    const rec = body<{ evidence: { id: string; _v: number; ver: number; attachments: { id: string; sha256: string; can: unknown }[] }[] }>(await call("GET", "ws/data/evidence", {}, jordan.c)).evidence[0];
    expect(rec.attachments.every((a) => JSON.stringify(a.can) === JSON.stringify({ view: true, download: true }))).toBe(true); // the hint the viewer uses
    const pdfSha = rec.attachments.find((a) => a.id === f.pdf)!.sha256;
    expect(store.auditLog.slice(n0).map((x) => [x.action, x.actor, x.actorId, x.cat])).toEqual([
      ["file.viewed", "Jordan Avery", jordan.id, "Control"], ["file.downloaded", "Jordan Avery", jordan.id, "Control"], ["file.viewed", "Jordan Avery", jordan.id, "Control"],
      ["file.downloaded", "Jordan Avery", jordan.id, "Control"], ["file.downloaded", "Jordan Avery", jordan.id, "Control"]]);
    expect(log("file.viewed")[0].target).toBe(`Evidence ${ev} v${rec.ver} (record version ${rec._v}): minutes.pdf [file ${f.pdf}, sha256 ${pdfSha}]`);
    expect(log("file.viewed")[0].at).toBe(clock); // the server's time
  });
  it("Office files have no preview (owner decision D4): view and preview answer 'not available', download works; email, CSV and text are JSON previews", async () => {
    const { jordan, f, path } = await evidenceSetup();
    const n0 = served().length;
    for (const as of ["view", "preview"]) expect(await get(`${path(f.docx)}/${as}`, jordan.c)).toMatchObject({ status: 415, body: { error: PREVIEW_UNAVAILABLE } });
    for (const x of [f.eml, f.csv, f.txt]) expect((await get(`${path(x)}/view`, jordan.c)).status).toBe(415); // never inline bytes
    for (const x of [f.pdf, f.png]) expect((await get(`${path(x)}/preview`, jordan.c)).status).toBe(415); // drawn from their bytes instead
    expect(served()).toHaveLength(n0); // nothing served, nothing audited
    const txt = body<FilePreview>(await get(`${path(f.txt)}/preview`, jordan.c));
    expect(txt).toEqual({ kind: "text", name: "notes.txt", content: { text: "Line one\nLine two \u202e", truncated: false } });
    expect(log("file.viewed").at(-1)!.target).toMatch(/notes\.txt .*\(preview\)$/);
  });
  it("an email's preview never contains HTML or script: the HTML-only body becomes plain text on the server, headers are cleaned, attachments are names and sizes", async () => {
    const { jordan, f, path } = await evidenceSetup();
    const p = body<FilePreview & { kind: "email" }>(await get(`${path(f.eml)}/preview`, jordan.c));
    expect(p.kind).toBe("email");
    expect(p.content.headers).toEqual({ from: "Jordan Avery <jordan@acme.example>", to: "Priya Nair <priya@acme.example>", cc: "audit@acme.example", date: "Tue, 1 Dec 2026 09:00:00 +0000", subject: "Access review fdp.exe (synthetic)" });
    expect(p.content.bodyFrom).toBe("html");
    expect(p.content.body).toBe("Hello team,\n\nThe review is attached.\nThanks\n\nlink");
    expect(p.content.attachments).toEqual([{ name: "review.pdf", size: PLAIN_PDF.length }]);
    const all = JSON.stringify(p);
    expect(p.content.body).not.toMatch(/[<>]/); expect(all).not.toMatch(/<\s*\/?\s*(script|style|img|a|p|b|html|head|body|title)\b/i); expect(all).not.toMatch(/script|alert|onerror|javascript:|tracker\.example/i); expect(all).not.toContain(Buffer.from(PLAIN_PDF).toString("base64"));
    // an Outlook message: the same rules
    const m = body<FilePreview & { kind: "email" }>(await get(`${path(f.msg)}/preview`, jordan.c));
    expect(m.content).toMatchObject({ headers: { from: "Sam Lee <sam@vendor.example>", to: "Priya Nair", subject: "Vendor evidence (synthetic)" }, body: "Please find attached.", bodyFrom: "html", attachments: [{ name: "soc2.pdf", size: PLAIN_PDF.length }] });
    expect(m.content.body).not.toMatch(/[<>]/); expect(JSON.stringify(m)).not.toMatch(/script|evil\.example/i);
    const plain = body<FilePreview & { kind: "email" }>(await get(`${path(f.plainMsg)}/preview`, jordan.c));
    expect(plain.content).toMatchObject({ body: "See attached.", bodyFrom: "text", headers: { subject: "Quarterly access review (synthetic)" }, attachments: [{ name: "notes.txt", size: 15 }] });
    // text that an entity turns into a tag never becomes one
    expect(htmlToText("<p>&lt;script&gt;alert(1)&lt;/script&gt; &amp; &#60;b&#62;</p>")).toBe("‹script›alert(1)‹/script› & ‹b›");
  });
  it("a CSV preview is the raw text: nothing is evaluated (also a file stored before formula cells were refused); a changed file is refused", async () => {
    const { jordan, ev, f, path } = await evidenceSetup();
    expect(body<FilePreview>(await get(`${path(f.csv)}/preview`, jordan.c))).toEqual({ kind: "csv", name: "export.csv", content: { text: CSV, truncated: false } });
    // the stored bytes change behind the record's back: refused, logged, nothing audited
    const legacy = enc("=SUM(1,2)\r\n=HYPERLINK(\"https://evil.example.test\",\"click\")\r\n+cmd|' /C calc'!A0\r\n");
    files.files.set(pathOf(f.csv), { bytes: legacy, type: "text/csv" }); const n0 = served().length;
    for (const as of ["preview", "download"]) expect((await get(`${path(f.csv)}/${as}`, jordan.c)).status).toBe(409);
    expect(events("file.integrity.failed")).toHaveLength(2); expect(served()).toHaveLength(n0);
    // a file from before the upload check (no SHA-256 kept): its formulas come back as text, never as results
    await d.ws.tx(actorFor(ACME, jordan), clock, async (t) => {
      const rec = (await t.get<{ attachments: { id: string; sha256?: string }[] }>("evidence", ev))!; delete rec.data.attachments.find((a) => a.id === f.csv)!.sha256; await t.update("evidence", ev, rec.data, rec.version);
    });
    expect(body<FilePreview>(await get(`${path(f.csv)}/preview`, jordan.c)).content).toEqual({ text: new TextDecoder().decode(legacy), truncated: false });
    expect(log("file.viewed").at(-1)!.target).toContain(`sha256 ${sha(legacy)}`); // the hash of what was served
  });
  it("refuses on view AND download: another company (404), a role without the module or the right (403), an auditor outside their scope (404); nothing is audited", async () => {
    const { jordan, ev, f, path } = await evidenceSetup();
    const priya = await member("priya@acme.example", "employee", "Priya Nair");
    // GAP-013: a Risk Analyst opens Evidence and its files, as an Owner does (lowBatch9a.test.ts), so no longer refused here
    const val = await member("val@acme.example", "viewer", "Val Ortiz");
    const gina = await member("gina@globex.example", "admin", "Gina Russo", GLOBEX);
    const mo = await member("morgan@auditfirm.example", "auditor", "Morgan Blake");
    const n0 = served().length;
    for (const as of [...BOTH, "preview"]) {
      expect((await get(`${path(f.pdf)}/${as}`, gina.c)).status, `other company ${as}`).toBe(404); // the evidence does not exist in Globex
      for (const who of [priya, val]) expect((await get(`${path(f.pdf)}/${as}`, who.c)).status, `${who.name} ${as}`).toBe(403);
      expect((await get(`${path(f.pdf)}/${as}`, mo.c)).status, `auditor out of scope ${as}`).toBe(404);
      expect((await get(`${path(f.pdf)}/${as}`)).status, `no session ${as}`).toBe(401);
    }
    expect((await get(`files/evidence/${ev}/no-such-file/view`, jordan.c)).status).toBe(404);
    expect((await get(`${path(f.pdf)}/print`, jordan.c)).status).toBe(404); // an unknown answer kind
    expect((await get(`files/policies/${ev}/${f.pdf}/view`, jordan.c)).status).toBe(404); // an unknown surface: deny by default
    expect(served()).toHaveLength(n0);
    // shared with the auditor's live engagement: view and download work, and are audited as the auditor
    const { id: aud } = body<{ id: string }>(await call("POST", "ws/audits", { name: "ISO 27001 surveillance", fw: "ISO 27001" }, jordan.c));
    await call("POST", `ws/audits/${aud}/auditor-access`, { auditorId: mo.id, until: new Date(clock + 30 * 86400_000).toISOString().slice(0, 10) }, jordan.c);
    acceptStored(d.ws!, ev); // BP-013: only accepted evidence is shared
    await call("POST", `ws/audits/${aud}/shared`, { kind: "evidence", id: ev, on: true }, jordan.c);
    for (const as of BOTH) expect((await get(`${path(f.pdf)}/${as}`, mo.c)).status, as).toBe(200);
    expect(served().slice(n0).map((x) => [x.action, x.actor])).toEqual([["file.viewed", "Morgan Blake"], ["file.downloaded", "Morgan Blake"]]);
    // phase 3b: an External Auditor's copy is stamped for them and this download
    const down = await get(`${path(f.pdf)}/download`, mo.c); expect(down.headers!["x-selvara-download-ref"]).toMatch(/^DL-[0-9A-F]{12}$/);
    expect(served().at(-1)!.target).toContain(`stamped, ref ${down.headers!["x-selvara-download-ref"]}`);
  });
  it("never serves a path outside the company's folder, and the storage store makes no links", async () => {
    const { jordan, ev, f, path } = await evidenceSetup();
    await d.ws.tx(actorFor(ACME, jordan), clock, async (t) => {
      const rec = (await t.get<{ attachments: { id: string; path: string }[] }>("evidence", ev))!; rec.data.attachments.find((a) => a.id === f.pdf)!.path = "platform/audit-checkpoints/2027-01-15.json"; await t.update("evidence", ev, rec.data, rec.version);
    });
    expect((await get(`${path(f.pdf)}/download`, jordan.c)).status).toBe(404); expect(events("file.path.refused")).toHaveLength(1);
    expect("link" in files).toBe(false);
    // the old link route is gone
    expect((await call("POST", `ws/evidence/${ev}/files/${f.png}/download`, {}, jordan.c)).status).toBe(404);
  });
});

describe("WS2: knowledge-base documents", () => {
  it("the people who work on questionnaires view and download; others are refused on both; the list carries no storage path", async () => {
    const jordan = await member("jordan@acme.example", "admin", "Jordan Avery");
    const priya = await member("priya@acme.example", "employee", "Priya Nair");
    const vince = await member("vince@vendor.example", "vendor", "Vince Lopez"); // has the Questionnaires module, not the knowledge base
    const val = await member("val@acme.example", "viewer", "Val Ortiz");
    const gina = await member("gina@globex.example", "admin", "Gina Russo", GLOBEX);
    const kb = body<{ id: string }>(await call("POST", "ws/kb-docs", { name: "security-policy.txt" }, jordan.c, enc("Synthetic policy text"))).id;
    const docs = body<{ docs: Record<string, unknown>[] }>(await call("GET", "ws/data/questionnaires", {}, priya.c)).docs;
    expect(docs[0]).toMatchObject({ id: kb, can: { view: true, download: true } }); expect(docs[0].path).toBeUndefined();
    const p = `files/kb/${kb}/${kb}`;
    expect(body<FilePreview>(await get(`${p}/preview`, priya.c)).content).toEqual({ text: "Synthetic policy text", truncated: false });
    expectFileHeaders(await get(`${p}/download`, priya.c), "text/plain", false, "security-policy.txt");
    for (const as of BOTH) {
      expect((await get(`${p}/${as}`, vince.c)).status, `vendor ${as}`).toBe(403);
      expect((await get(`${p}/${as}`, val.c)).status, `viewer ${as}`).toBe(403);
      expect((await get(`${p}/${as}`, gina.c)).status, `other company ${as}`).toBe(404);
      expect((await get(`files/kb/${kb}/KB-999/${as}`, jordan.c)).status).toBe(404);
    }
    expect((await get(`ws/kb-docs/${kb}/link`, jordan.c)).status).toBe(404); // the old link route is gone
    expect(served().map((x) => [x.action, x.actor, x.cat])).toEqual([["file.viewed", "Priya Nair", "Vendor"], ["file.downloaded", "Priya Nair", "Vendor"]]);
    expect(log("file.viewed")[0].target).toMatch(new RegExp(`^Knowledge base ${kb} \\(record version 1\\): security-policy\\.txt \\[file ${kb}, sha256 [0-9a-f]{64}\\] \\(preview\\)$`));
  });
});

describe("WS2: Trust Center documents for members", () => {
  it("administration opens any document; a viewer only a public one, or one granted to them after the NDA; refused on view and download otherwise", async () => {
    const jordan = await member("jordan@acme.example", "admin", "Jordan Avery");
    const casey = await member("casey@acme.example", "owner", "Casey Morgan");
    const val = await member("val@customer.example", "viewer", "Val Ortiz");
    const priya = await member("priya@acme.example", "employee", "Priya Nair");
    const data = async (c: C) => body<{ resources: { id: string; file?: { can?: unknown } }[]; requests: { id: string }[]; approvals: { id: string; kind: string; status: string }[] }>(await call("GET", "ws/data/trust", {}, c));
    const pdfDoc = onePagePdf();
    const pub = body<{ id: string }>(await call("POST", "ws/trust/resources", { name: "ISO certificate" }, jordan.c)).id;
    expect((await call("POST", `ws/trust/resources/${pub}/file`, { name: "iso-draft.pdf" }, jordan.c, pdfDoc)).status).toBe(200); await call("POST", `ws/trust/resources/${pub}/visibility`, {}, jordan.c);
    const ap = (await data(jordan.c)).approvals.find((x) => x.kind === "trust.publish" && x.status === "Pending")!;
    expect((await call("POST", `ws/four-eyes/${ap.id}/approve`, { reason: "Checked and agreed with the team" }, casey.c)).status).toBe(200);
    const nda = body<{ id: string }>(await call("POST", "ws/trust/resources", { name: "Pen test summary" }, jordan.c)).id;
    expect((await call("POST", `ws/trust/resources/${nda}/file`, { name: "pentest.pdf" }, jordan.c, pdfDoc)).status).toBe(200);
    expect((await call("POST", `ws/trust/resources/${pub}/file`, { name: "iso.pdf" }, jordan.c, pdfDoc)).status).toBe(200);
    // a new file sends the public document back to on request: publish it again
    await call("POST", `ws/trust/resources/${pub}/visibility`, {}, jordan.c);
    const ap2 = (await data(jordan.c)).approvals.find((x) => x.kind === "trust.publish" && x.status === "Pending")!;
    expect((await call("POST", `ws/four-eyes/${ap2.id}/approve`, { reason: "Checked and agreed with the team" }, casey.c)).status).toBe(200);
    expect((await data(jordan.c)).resources.find((x) => x.id === nda)!.file!.can).toEqual({ view: true, download: true });
    const p = (id: string, as: string) => `files/trust/${id}/${id}/${as}`;
    for (const as of BOTH) {
      expect((await get(p(nda, as), jordan.c)).status, `admin ${as}`).toBe(200);
      expect((await get(p(pub, as), val.c)).status, `viewer, public ${as}`).toBe(200);
      expect((await get(p(nda, as), val.c)).status, `viewer, not granted ${as}`).toBe(404); // F1-02: not named to them, so not found
      expect((await get(p(nda, as), priya.c)).status, `no Trust Center module ${as}`).toBe(403);
    }
    expectFileHeaders(await get(p(pub, "view"), val.c), "application/pdf", true, "iso.pdf");
    // granted, but the NDA is not accepted yet: refused on both; then both work
    expect(body<{ queued: boolean }>(await call("POST", "ws/trust/access-requests", { reason: "Due diligence for our vendor review" }, val.c)).queued).toBe(true);
    const rq = (await data(jordan.c)).requests[0];
    expect((await call("POST", `ws/trust/requests/${rq.id}/approve`, { resourceIds: [nda] }, jordan.c)).status).toBe(200);
    const n0 = served().length;
    for (const as of BOTH) expect(await get(p(nda, as), val.c), as).toMatchObject({ status: 403, body: { error: "Accept the NDA first." } });
    expect(served()).toHaveLength(n0);
    expect((await call("POST", "ws/trust/nda", { version: 0 }, val.c)).status).toBe(200);
    for (const as of BOTH) expect((await get(p(nda, as), val.c)).status, as).toBe(200);
    expect(served().slice(n0).map((x) => [x.action, x.actor, x.cat])).toEqual([["file.viewed", "Val Ortiz", "Policy"], ["file.downloaded", "Val Ortiz", "Policy"]]);
    expect((await get(`ws/trust/resources/${nda}/link`, val.c)).status).toBe(404); // the old link route is gone
  });
});

describe("WS2: vendor portal files", () => {
  const PDF = onePagePdf();
  async function portal() {
    const jordan = await member("jordan@acme.example", "admin", "Jordan Avery");
    await call("POST", "ws/vendors", { name: "Example Vendor Ltd", cat: "Cloud", tier: "High", data: false }, jordan.c);
    const vendorId = body<{ vendors: { id: string }[] }>(await call("GET", "ws/data/vendors", {}, jordan.c)).vendors[0].id;
    const s = body<{ id: string }>(await call("POST", `ws/vendors/${vendorId}/questionnaire/email`, { email: "contact@vendor.example" }, jordan.c));
    const token = /#t=([A-Za-z0-9_-]+)/.exec(sent[sent.length - 1].text)![1];
    await call("POST", "vendor-portal/open", { token });
    await call("POST", "vendor-portal/verify-email", { token, email: "contact@vendor.example" });
    const otp = /code for .* is (\d{6})/.exec(sent[sent.length - 1].text)![1];
    const signed = await call("POST", "vendor-portal/verify-code", { token, email: "contact@vendor.example", code: otp });
    const vc0 = { [VCOOKIE]: signed.cookies![0].match(new RegExp(`${VCOOKIE}=([^;]*)`))![1] };
    const en = body<{ secret: string }>(await call("POST", "vendor-portal/mfa/enroll", {}, vc0));
    const cf = await call("POST", "vendor-portal/mfa/confirm", { code: await totpAt(en.secret, clock) }, vc0);
    const vc = { [VCOOKIE]: cf.cookies![0].match(new RegExp(`${VCOOKIE}=([^;]*)`))![1] };
    /** A new emailed-code session that has not given the second step yet. */
    const halfway = async () => {
      await call("POST", "vendor-portal/verify-email", { token, email: "contact@vendor.example" });
      const otp2 = /code for .* is (\d{6})/.exec(sent[sent.length - 1].text)![1];
      const r = await call("POST", "vendor-portal/verify-code", { token, email: "contact@vendor.example", code: otp2 });
      return { [VCOOKIE]: r.cookies![0].match(new RegExp(`${VCOOKIE}=([^;]*)`))![1] };
    };
    return { jordan, qid: s.id, vc0, vc, halfway };
  }
  it("phase 4b: without a scanner a vendor's file is refused and recorded, unless the company accepts it unscanned (Standard plan only)", async () => {
    const { jordan, vc } = await portal(); d.scanner = null;
    const r = await call("POST", "vendor-portal/files/G1", { name: "iso-cert.pdf" }, vc, PDF);
    expect(r.status).toBe(422); expect((r.body as { error: string }).error).toMatch(/^Files cannot be accepted at the moment/);
    expect(store.auditLog.filter((x) => x.action === "file.refused").at(-1)!.target).toBe("Vendor portal G1: no malware scanner is set up, and the company requires one for files from outside");
    // the company accepts the risk (a loosening, recorded through the settings registry)
    const g = await d.dir.governanceOf(ACME, jordan.id);
    await d.dir.setGovernance(ACME, jordan.id, { ...g.company, values: { ...g.company.values, "upload.outsideUnscanned": { v: "accept", version: 1, by: "Jordan Avery", byId: jordan.id, at: clock, reason: "No scanner yet; vendors send PDFs only" } } }, clock,
      { at: clock, actor: "Jordan Avery", actorId: jordan.id, tenantId: ACME, action: "settings.changed", target: "upload.outsideUnscanned", cat: "Security", space: "ws", ip: "198.51.100.7" });
    expect((await call("POST", "vendor-portal/files/G1", { name: "iso-cert.pdf" }, vc, PDF)).status).toBe(200);
  });
  it("company side: admins and owners view and download; others refused on both", async () => {
    const { jordan, qid, vc } = await portal();
    const owen = await member("owen@acme.example", "owner", "Owen Hart");
    const priya = await member("priya@acme.example", "employee", "Priya Nair");
    const gina = await member("gina@globex.example", "admin", "Gina Russo", GLOBEX);
    expect((await call("POST", "vendor-portal/files/G1", { name: "iso-cert.pdf" }, vc, PDF)).status).toBe(200);
    const q = body<{ questionnaires: { id: string; portal: { items: Record<string, { file: { name: string; can: unknown } | null }> } }[] }>(await call("GET", "ws/data/vendors", {}, jordan.c)).questionnaires[0];
    expect(q.portal.items.G1.file).toEqual({ name: "iso-cert.pdf", can: { view: true, download: true } });
    const p = (as: string) => `files/vendor-q/${qid}/G1/${as}`;
    expectFileHeaders(await get(p("view"), owen.c), "application/pdf", true, "iso-cert.pdf");
    expectFileHeaders(await get(p("download"), jordan.c), "application/pdf", false, "iso-cert.pdf");
    for (const as of BOTH) {
      expect((await get(p(as), priya.c)).status, `employee ${as}`).toBe(403);
      expect((await get(p(as), gina.c)).status, `other company ${as}`).toBe(404);
      expect((await get(`files/vendor-q/${qid}/A1/${as}`, jordan.c)).status, `no file ${as}`).toBe(404);
      expect((await get(p(as), vc)).status, `a vendor session is not a member ${as}`).toBe(401);
    }
    expect((await call("POST", `ws/vendor-questionnaires/${qid}/files/G1/link`, {}, jordan.c)).status).toBe(404); // the old link route is gone
    expect(served().map((x) => [x.action, x.actor, x.cat])).toEqual([["file.viewed", "Owen Hart", "Vendor"], ["file.downloaded", "Jordan Avery", "Vendor"]]);
    expect(log("file.viewed")[0].target).toMatch(new RegExp(`^Vendor questionnaire ${qid} version 0 \\(record version \\d+\\): iso-cert\\.pdf \\[file G1, sha256 ${sha(PDF)}\\]$`));
  });
  it("the vendor contact views and downloads only their own current file, only with the second step done, audited as the contact", async () => {
    const { jordan, vc0, vc, halfway } = await portal();
    expect((await call("POST", "vendor-portal/files/G1", { name: "iso-cert.pdf" }, vc, PDF)).status).toBe(200);
    const half = await halfway();
    for (const as of BOTH) {
      expect(await get(`vendor-portal/files/G1/${as}`, half), `before the second step ${as}`).toMatchObject({ status: 403, body: { error: "Enter the code from your authenticator app first." } });
      expect((await get(`vendor-portal/files/G1/${as}`, vc0)).status, `the session replaced at the second step ${as}`).toBe(401);
      expect((await get(`vendor-portal/files/G1/${as}`)).status, `no session ${as}`).toBe(401);
      expect((await get(`vendor-portal/files/A1/${as}`, vc)).status, `no file on that question ${as}`).toBe(404);
      expect((await get(`vendor-portal/files/G1/${as}`, jordan.c)).status, `a member session is not the contact ${as}`).toBe(401);
    }
    expectFileHeaders(await get("vendor-portal/files/G1/view", vc), "application/pdf", true, "iso-cert.pdf");
    expectFileHeaders(await get("vendor-portal/files/G1/download", vc), "application/pdf", false, "iso-cert.pdf");
    expect(served().map((x) => [x.action, x.actor, x.cat])).toEqual([["file.viewed", "Vendor contact c•••@vendor.example", "Vendor"], ["file.downloaded", "Vendor contact c•••@vendor.example", "Vendor"]]);
    // a replaced file is gone; the new one is served (the page names the file it replaces)
    const had = body<{ items: Record<string, { file: { id: string } }> }>(await get("vendor-portal/questionnaire", vc)).items.G1.file.id;
    expect((await call("POST", "vendor-portal/files/G1", { name: "iso-cert-2026.pdf" }, vc, PDF, undefined, { had: [had] })).status).toBe(200);
    expect((await get("vendor-portal/files/G1/download", vc)).headers!["content-disposition"]).toContain("iso-cert-2026.pdf");
  });
});

describe("WS2: the public Trust Center", () => {
  const PDF = onePagePdf();
  async function setup() {
    const jordan = await member("jordan@acme.example", "admin", "Jordan Avery");
    const casey = await member("casey@acme.example", "owner", "Casey Morgan");
    const data = async () => body<{ resources: { id: string }[]; approvals: { id: string; kind: string; status: string }[] }>(await call("GET", "ws/data/trust", {}, jordan.c));
    const approve = async (kind: string) => { const a = (await data()).approvals.find((x) => x.kind === kind && x.status === "Pending")!; expect((await call("POST", `ws/four-eyes/${a.id}/approve`, { reason: "Checked and agreed with the team" }, casey.c)).status).toBe(200); };
    for (const name of ["ISO certificate", "SOC 2 report"]) await call("POST", "ws/trust/resources", { name, access: "On request, NDA" }, jordan.c);
    const [iso, soc] = (await data()).resources;
    for (const x of [iso, soc]) await call("POST", `ws/trust/resources/${x.id}/file`, { name: `${x.id}.pdf` }, jordan.c, PDF);
    await call("POST", `ws/trust/resources/${iso.id}/visibility`, {}, jordan.c); await approve("trust.publish");
    await call("POST", "ws/trust/public-page", { enabled: true }, jordan.c); await approve("trust.public-page");
    return { iso, soc };
  }
  it("a public document opens for anyone; one under NDA only for its verified, granted visitor after the NDA; the open limit applies to view and download", async () => {
    const { iso, soc } = await setup();
    const p = (id: string, as: string) => `trust-public/acme-eu/files/${id}/${as}`;
    expectFileHeaders(await get(p(iso.id, "view")), "application/pdf", true, `${iso.id}.pdf`);
    expectFileHeaders(await get(p(iso.id, "download")), "application/pdf", false, `${iso.id}.pdf`);
    expect(served().map((x) => [x.action, x.actor, x.cat])).toEqual([["file.viewed", "Public visitor", "Policy"], ["file.downloaded", "Public visitor", "Policy"]]);
    expect(log("file.viewed")[0].target).toMatch(/^Public Trust Center /);
    for (const as of BOTH) {
      expect((await get(p(soc.id, as))).status, `NDA document, not verified ${as}`).toBe(401);
      expect((await get(`trust-public/no-such-co/files/${iso.id}/${as}`)).status).toBe(404);
    }
    expect((await get(`trust-public/acme-eu/documents/${iso.id}/link`)).status).toBe(404); // the old link route is gone
    // 60 opens an hour from one network address (view and download count alike), then 429, and nothing more is served
    const ip = "203.0.113.50"; let n = 0;
    while (n < 60) { expect((await get(p(iso.id, n % 2 ? "download" : "view"), {}, ip)).status).toBe(200); n++; }
    const before = served().length;
    for (const as of BOTH) expect((await get(p(iso.id, as), {}, ip)).status, as).toBe(429);
    expect(served()).toHaveLength(before);
  });
});

describe("WS2: Content-Disposition names", () => {
  it("are cleaned and carry an ASCII fallback and the UTF-8 form", () => {
    expect(disposition("attachment", "Rapport d'accès Q3.pdf")).toBe(`attachment; filename="Rapport d'acc_s Q3.pdf"; filename*=UTF-8''Rapport%20d%27acc%C3%A8s%20Q3.pdf`);
    expect(disposition("inline", "a\"b\\c/d\r\n\u202eexe.pdf")).toBe(`inline; filename="a_b_c_dexe.pdf"; filename*=UTF-8''a_b_c_dexe.pdf`);
  });
});
