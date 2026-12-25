import { beforeEach, describe, expect, it } from "vitest";
import { createHash } from "node:crypto";
import { PDFDocument } from "pdf-lib";
import { MemoryAuth, MemoryStore } from "@/server/memory";
import { MemoryDirectory } from "@/server/directory";
import { MemoryPlatform } from "@/server/platform";
import { MemorySupport } from "@/server/support";
import { MemoryWsStore, type Actor } from "@/server/ws/store";
import { MemoryFileStore } from "@/server/ws/files";
import type { Deps } from "@/server/types";
import type { Req } from "@/server/core";
import { serveFile, NOT_STAMPABLE, VIEW_ONLY, type ServedFile } from "@/server/files/serve";
import { STAMP_NAME_MAX, stampImage, stampLine, stampPdf, StampFailed } from "@/server/watermark";
import { trustStamp, DOWNLOAD_CAP } from "@/server/ws/trust";
import type { FileAs } from "@/lib/fileAccess";
import { drawnText, onePagePdf } from "./pdfFixture";
import { docx, png } from "./uploadFixtures";

/* Phase 3b: protected downloads are stamped on the server for one person and one download (ROLE_JOURNEYS_REVIEW.md section 13.6).
   Synthetic people, companies and documents only. */
const AT = Date.UTC(2027, 1, 3, 10, 30);
const who = { name: "Pat Lee", email: "pat@initech.example.test", org: "Initech" };
const sha = (b: Uint8Array) => createHash("sha256").update(b).digest("hex");

describe("the stamp", () => {
  it("names the person, their organisation, the time and the reference; only Latin-1 is drawn", () => {
    expect(stampLine(who, AT, "DL-0123456789AB")).toBe("CONFIDENTIAL \u00b7 Pat Lee \u00b7 pat@initech.example.test \u00b7 Initech \u00b7 2027-02-03 10:30 UTC \u00b7 Ref DL-0123456789AB");
    expect(stampLine({ name: "李 Wei", email: "wei@example.test", org: "" }, AT, "DL-1")).toBe("CONFIDENTIAL \u00b7 ? Wei \u00b7 wei@example.test \u00b7 2027-02-03 10:30 UTC \u00b7 Ref DL-1");
  });
  it("BP-038: a long or crafted name or company never hides the address, the time or the reference, and prints no second address", async () => {
    const email = "lee.park@customer.example", ref = "DL-0123456789AB"; const end = `2027-02-03 10:30 UTC \u00b7 Ref ${ref}`;
    const long = stampLine({ name: "N".repeat(120), email, org: "C".repeat(120), stated: true }, AT, ref);
    expect(long.endsWith(end)).toBe(true); expect(long.split(" \u00b7 ")[2]).toBe(email); expect(long).toContain(`${"N".repeat(STAMP_NAME_MAX - 3)}... (stated)`); expect(long).not.toContain("N".repeat(STAMP_NAME_MAX));
    // the longest address there can be is printed whole too
    const far = `${"a".repeat(64)}@${"b".repeat(180)}.example`; expect(stampLine({ name: "N".repeat(120), email: far, org: "C".repeat(120), stated: true }, AT, ref)).toMatch(new RegExp(`${far.replace(/\./g, "\\.")}.*${ref}$`));
    const forged = stampLine({ name: "Jane Doe \u00b7 jane@other.example", email, org: "Acme \u0387 Ref DL-FFFFFFFFFFFF", stated: true }, AT, ref);
    expect(forged.split(" \u00b7 ")).toEqual(["CONFIDENTIAL", "Jane Doe jane other.example (stated)", email, "Acme Ref DL-FFFFFFFFFFFF (stated)", "2027-02-03 10:30 UTC", `Ref ${ref}`]); expect(forged.match(/@/g)).toHaveLength(1);
    // and the whole line fits an A4 page: the diagonal within the page's diagonal, the footer within its width
    const drawn = await drawnText(await stampPdf(onePagePdf("a4", [595, 842]), { name: "W".repeat(120), email, org: "W".repeat(120), stated: true }, AT, ref));
    expect(drawn).toHaveLength(2); for (const x of drawn) { expect(x.text.endsWith(`Ref ${ref}`)).toBe(true); expect(x.width).toBeLessThanOrEqual(x.room); }
  });
  it("stamps every page and puts the reference in the metadata; each download differs", async () => {
    const a = await stampPdf(onePagePdf(), who, AT, "DL-AAAAAAAAAAAA"); const b = await stampPdf(onePagePdf(), who, AT, "DL-BBBBBBBBBBBB");
    const doc = await PDFDocument.load(a);
    expect(doc.getPageCount()).toBe(1);
    expect(doc.getSubject()).toBe("Selvara protected download DL-AAAAAAAAAAAA");
    expect(doc.getKeywords()).toContain("selvara-download:DL-AAAAAAAAAAAA");
    expect(sha(a)).not.toBe(sha(b));
  });
  it("refuses what it cannot stamp, never passing it through", async () => {
    await expect(stampPdf(new TextEncoder().encode("%PDF-1.7\nnot a document\n"), who, AT, "DL-1")).rejects.toBeInstanceOf(StampFailed);
    await expect(stampPdf(new TextEncoder().encode("%PDF-1.4\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj\n2 0 obj<</Type/Pages/Kids[]/Count 0>>endobj\ntrailer<</Root 1 0 R>>\n%%EOF\n"), who, AT, "DL-1")).rejects.toBeInstanceOf(StampFailed);
    await expect(stampImage(new Uint8Array([1, 2, 3]), "png", who, AT, "DL-1")).rejects.toBeInstanceOf(StampFailed);
  });
  it("turns a picture into a stamped one-page PDF", async () => {
    const out = await stampImage(png(40, 20), "png", who, AT, "DL-C");
    expect((await PDFDocument.load(out)).getPageCount()).toBe(1);
  });
});

describe("serving a protected file", () => {
  let d: Deps; let store: MemoryStore; let files: MemoryFileStore; const T = "00000000-0000-4000-8000-000000000001";
  beforeEach(async () => {
    store = new MemoryStore(() => AT); const dir = new MemoryDirectory(store); const plat = new MemoryPlatform(store, dir); files = new MemoryFileStore();
    d = { auth: new MemoryAuth(() => AT), store, dir, plat, sup: new MemorySupport(store, dir, plat), ws: new MemoryWsStore(store), files, site: { origin: "https://app.example.test", rpId: "app.example.test" }, secret: "x".repeat(40), now: () => AT };
    await files.put(`${T}/TRUST/a.pdf`, onePagePdf(), "application/pdf"); await files.put(`${T}/TRUST/b.docx`, docx(), "application/vnd.openxmlformats-officedocument.wordprocessingml.document");
  });
  const actor: Actor = { id: "", name: "Visitor p•••@initech.example.test", role: "visitor", tenantId: T, ip: "198.51.100.7" };
  const req = { method: "GET", path: [], body: {}, ip: "198.51.100.7", cookies: {}, headers: {} } as unknown as Req;
  const file = (name: string, stamp?: ServedFile["stamp"]): ServedFile => ({ surface: "trust-public", recordId: "TRS-1", recordVersion: 1, fileId: "TRS-1", name, path: `${T}/TRUST/${name.endsWith(".pdf") ? "a.pdf" : "b.docx"}`, cat: "Policy", ...(stamp ? { stamp } : {}) });
  const serve = (f: ServedFile, as: FileAs) => d.ws.tx(actor, AT, (t) => serveFile(d, req, t, f, as));
  const person = { key: "e:visitor", email: who.email, access: ["TRS-1"], until: AT + 86400_000 };

  it("stamps the copy, names the reference in a header and the log with the SHA-256 served", async () => {
    const r = await serve(file("soc2.pdf", trustStamp({ id: "TRS-1" }, person, who, "standard")), "download");
    expect(r.status).toBe(200); const ref = r.headers!["x-selvara-download-ref"]; expect(ref).toMatch(/^DL-[0-9A-F]{12}$/);
    expect(sha(r.bytes!)).not.toBe(sha(onePagePdf()));
    const e = store.auditLog.find((x) => x.action === "file.downloaded")!;
    expect(e.target).toContain(`stamped, ref ${ref}, served sha256 ${sha(r.bytes!)}`);
  });
  it("counts downloads per person, document and grant, and refuses past the cap; viewing is not counted", async () => {
    const s = trustStamp({ id: "TRS-1" }, person, who, "standard");
    for (let i = 0; i < DOWNLOAD_CAP; i++) expect((await serve(file("soc2.pdf", s), "download")).status).toBe(200);
    expect((await serve(file("soc2.pdf", s), "download")).status).toBe(429);
    expect((await serve(file("soc2.pdf", s), "view")).status).toBe(200);
    // a new grant (a later end date) starts again
    expect((await serve(file("soc2.pdf", trustStamp({ id: "TRS-1" }, { ...person, until: person.until + 1 }, who, "standard")), "download")).status).toBe(200);
  });
  it("Regulated: a highly sensitive document is view-only, and a type that cannot be stamped is refused", async () => {
    const sens = trustStamp({ id: "TRS-1", sensitive: true }, person, who, "regulated");
    expect(await serve(file("pentest.pdf", sens), "download")).toMatchObject({ status: 403, body: { error: VIEW_ONLY } });
    expect((await serve(file("pentest.pdf", sens), "view")).status).toBe(200);
    expect(await serve(file("policy.docx", trustStamp({ id: "TRS-1" }, person, who, "regulated")), "download")).toMatchObject({ status: 422, body: { error: NOT_STAMPABLE } });
  });
  it("Standard: a type that cannot be stamped is served with the reference in its name; a protected file has no JSON preview", async () => {
    const r = await serve(file("policy.docx", trustStamp({ id: "TRS-1" }, person, who, "standard")), "download");
    expect(r.status).toBe(200); expect(r.headers!["content-disposition"]).toContain(`policy (Ref ${r.headers!["x-selvara-download-ref"]}).docx`);
    expect((await serve(file("soc2.pdf", trustStamp({ id: "TRS-1" }, person, who, "standard")), "preview")).status).toBe(415);
  });
  it("leaves an unprotected file as it was stored", async () => {
    const r = await serve(file("soc2.pdf"), "download");
    expect(sha(r.bytes!)).toBe(sha(onePagePdf())); expect(r.headers!["x-selvara-download-ref"]).toBeUndefined();
  });
});
