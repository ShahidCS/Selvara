import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createHash } from "node:crypto";
import { COOKIE, handle, type Req, type Res } from "@/server/core";
import { MemoryAuth, MemoryStore } from "@/server/memory";
import { MemoryDirectory } from "@/server/directory";
import { MemoryPlatform } from "@/server/platform";
import { MemorySupport } from "@/server/support";
import { MemoryWsStore } from "@/server/ws/store";
import { MemoryFileStore } from "@/server/ws/files";
import type { Deps } from "@/server/types";
import type { Scanner } from "@/server/upload";
import { totpAt } from "@/lib/totp";
import { PLAIN_PDF, docx, jpegWithExif, png } from "./uploadFixtures";

/* WS5 through the upload routes, as /api runs them: the scanner (a stand-in), the record of the scan on the stored file, the per-company
   size limit (company admins only, audited with before and after), and the stored bytes of a picture. Synthetic people only. */
const ORIGIN = "https://app.example.test"; const PW = "Lantern-orbit-Quince-71";
let clock = 1_800_000_000_000; let d: Deps; let auth: MemoryAuth; let store: MemoryStore; let dir: MemoryDirectory; let files: MemoryFileStore; let ACME = "";
const used = new Map<string, number>();
let warn: ReturnType<typeof vi.spyOn>;
beforeEach(() => {
  clock = 1_800_000_000_000; used.clear(); auth = new MemoryAuth(() => clock); store = new MemoryStore(() => clock); dir = new MemoryDirectory(store);
  const plat = new MemoryPlatform(store, dir); files = new MemoryFileStore(); ACME = dir.addCompany("acme-eu", "Acme Test Co");
  d = { auth, store, dir, plat, sup: new MemorySupport(store, dir, plat), ws: new MemoryWsStore(store), files, site: { origin: ORIGIN, rpId: "app.example.test" }, secret: "x".repeat(40), now: () => clock };
  warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
});
afterEach(() => warn.mockRestore());
const call = (method: string, path: string, body: Record<string, unknown> = {}, cookie?: string, raw?: Uint8Array): Promise<Res> => handle(d, { method, path: path.split("/").filter(Boolean), body, ip: "198.51.100.7", raw,
  cookies: cookie ? { [COOKIE]: cookie } : {}, headers: { origin: ORIGIN, "content-type": raw ? "application/octet-stream" : "application/json", "user-agent": "Mozilla/5.0 Chrome/140" } } as Req);
async function member(email: string, role: string, person: string) {
  const id = await auth.createUser(email, PW, person); await auth.confirmUser(id);
  await store.insertProfile({ id, email, person, status: "Active", requestedAt: clock }); dir.addMember(ACME, id, role);
  const st = await call("POST", "auth/sign-in", { email, password: PW });
  const step = Math.floor(clock / 30_000); if ((used.get(email) ?? -1) >= step) clock = (step + 1) * 30_000 + 1_000; used.set(email, Math.floor(clock / 30_000));
  const v = await call("POST", "auth/sign-in/verify", { ticket: (st.body as { ticket: string }).ticket, code: await totpAt(auth.secretOf(email)!, clock) });
  return { id, cookie: v.cookies![0].match(new RegExp(`${COOKIE}=([^;]*)`))![1] };
}
const body = <T,>(r: Res) => r.body as T;
const log = (action: string) => store.auditLog.filter((x) => x.action === action);
const events = (name: string) => warn.mock.calls.map((c) => { try { return JSON.parse(String(c[0])); } catch { return {}; } }).filter((e) => e.event === name);
async function evidence(cookie: string) { return body<{ id: string }>(await call("POST", "ws/evidence", { name: "Access review Q3", type: "Report", note: "Synthetic" }, cookie)).id; }
const attachments = async (cookie: string) => body<{ evidence: { attachments: Record<string, unknown>[] }[]; uploadMax: number }>(await call("GET", "ws/data/evidence", {}, cookie));

describe("WS5: the malware scanner on the upload routes", () => {
  it("not configured: the file is stored as Not scanned and each upload logs upload.scan.skipped once", async () => {
    const jordan = await member("jordan@acme.example", "admin", "Jordan Avery"); const id = await evidence(jordan.cookie);
    expect((await call("POST", `ws/evidence/${id}/files`, { name: "minutes.pdf" }, jordan.cookie, PLAIN_PDF)).status).toBe(200);
    expect((await attachments(jordan.cookie)).evidence[0].attachments[0].scan).toEqual({ status: "Not scanned" });
    expect(events("upload.scan.skipped")).toEqual([expect.objectContaining({ route: "POST ws/evidence/:id/files", userId: jordan.id, ip: "198.51.100.7" })]);
    expect(log("evidence.attachment.added")[0].target).toMatch(/malware scan: Not scanned/);
  });
  it("clean: stored with the scan's time and engine; infected or failed: refused, audited, nothing stored", async () => {
    let answer: () => Promise<Awaited<ReturnType<Scanner["scan"]>>> = async () => ({ clean: true, engine: "Synthetic engine 1" });
    const seen: number[] = [];
    d.scanner = { scan: (b) => { seen.push(b.length); return answer(); } }; d.scannerState = "configured";
    const jordan = await member("jordan@acme.example", "admin", "Jordan Avery"); const id = await evidence(jordan.cookie);
    expect((await call("POST", `ws/evidence/${id}/files`, { name: "minutes.pdf" }, jordan.cookie, PLAIN_PDF)).status).toBe(200);
    expect((await attachments(jordan.cookie)).evidence[0].attachments[0].scan).toEqual({ status: "Clean", at: new Date(clock).toISOString(), engine: "Synthetic engine 1" });
    expect(seen).toEqual([PLAIN_PDF.length]); expect(events("upload.scan.skipped")).toHaveLength(0);
    answer = async () => ({ clean: false, signature: "Synthetic.Test.Signature" });
    const infected = await call("POST", `ws/evidence/${id}/files`, { name: "minutes2.pdf" }, jordan.cookie, PLAIN_PDF);
    expect(infected).toMatchObject({ status: 422, body: { error: "This file was flagged by the malware scanner." } });
    answer = async () => { throw new Error("connection reset"); };
    expect(await call("POST", `ws/evidence/${id}/files`, { name: "minutes3.pdf" }, jordan.cookie, PLAIN_PDF)).toMatchObject({ status: 422, body: { error: "The file could not be scanned; try again later." } });
    expect(log("file.refused").map((x) => x.target)).toEqual(["Evidence: minutes2.pdf: malware (scanner: Synthetic.Test.Signature)", "Evidence: minutes3.pdf: scan-failed (connection reset)"]);
    expect(log("file.refused").every((x) => x.cat === "Security" && x.actor === "Jordan Avery")).toBe(true);
    expect(events("upload.refused")).toHaveLength(2); expect(files.files.size).toBe(1);
  });
  it("the knowledge base and the Trust Center record the scan too", async () => {
    d.scanner = { scan: async () => ({ clean: true }) };
    const jordan = await member("jordan@acme.example", "admin", "Jordan Avery");
    expect((await call("POST", "ws/kb-docs", { name: "policy.docx" }, jordan.cookie, docx())).status).toBe(200);
    const kb = body<{ docs: { scan?: unknown; sha256?: string }[]; uploadMax: number }>(await call("GET", "ws/data/questionnaires", {}, jordan.cookie));
    expect(kb.docs[0].scan).toMatchObject({ status: "Clean" }); expect(kb.docs[0].sha256).toBe(createHash("sha256").update(docx()).digest("hex")); expect(kb.uploadMax).toBe(4 * 1024 * 1024);
    const res = body<{ id: string }>(await call("POST", "ws/trust/resources", { name: "SOC 2 report" }, jordan.cookie)).id;
    expect((await call("POST", `ws/trust/resources/${res}/file`, { name: "badge.png" }, jordan.cookie, png())).body).toEqual({ error: expect.stringMatching(/^This file type isn't allowed here/) });
    expect((await call("POST", `ws/trust/resources/${res}/file`, { name: "soc2.pdf" }, jordan.cookie, PLAIN_PDF)).status).toBe(200);
    expect(log("file.refused").map((x) => x.target)).toEqual(["Trust Center document: badge.png: type-not-allowed (.png on trust)"]);
  });
});

describe("WS5: pictures are stored re-encoded", () => {
  it("the stored bytes are the re-encoded picture, and the record's size and hash describe them", async () => {
    const jordan = await member("jordan@acme.example", "admin", "Jordan Avery"); const id = await evidence(jordan.cookie);
    const original = jpegWithExif(4, 2, 6);
    expect((await call("POST", `ws/evidence/${id}/files`, { name: "server-room.jpg" }, jordan.cookie, original)).status).toBe(200);
    const [stored] = [...files.files.values()];
    expect(Buffer.from(stored.bytes).includes("Exif")).toBe(false); expect(stored.type).toBe("image/jpeg");
    const att = (await attachments(jordan.cookie)).evidence[0].attachments[0];
    expect(att.bytes).toBe(stored.bytes.length); expect(att.sha256).toBe(createHash("sha256").update(stored.bytes).digest("hex"));
    expect(att.sha256).not.toBe(createHash("sha256").update(original).digest("hex"));
  });
});

describe("WS5: the company's upload limit (owner's decision D3)", () => {
  it("only a company admin may lower it, from 1 to 4 MB, never above; every change is audited with before and after and enforced", async () => {
    const jordan = await member("jordan@acme.example", "admin", "Jordan Avery");
    const owen = await member("owen@acme.example", "owner", "Owen Hart");
    const priya = await member("priya@acme.example", "employee", "Priya Nair");
    expect(body(await call("GET", "ws/upload-settings", {}, jordan.cookie))).toEqual({ maxMb: 4, maxBytes: 4 * 1024 * 1024, min: 1, max: 4, scanner: "not configured" });
    for (const c of [owen.cookie, priya.cookie]) { expect((await call("POST", "ws/upload-settings", { maxMb: 2 }, c)).status).toBe(403); expect((await call("GET", "ws/upload-settings", {}, c)).status).toBe(403); }
    for (const bad of [0, 5, 2.5, "2", null, 40]) expect((await call("POST", "ws/upload-settings", { maxMb: bad }, jordan.cookie)).status).toBe(400);
    expect(log("uploads.limit.changed")).toHaveLength(0);
    expect((await call("POST", "ws/upload-settings", { maxMb: 1 }, jordan.cookie)).status).toBe(200);
    expect(log("uploads.limit.changed").map((x) => [x.actor, x.target, x.cat])).toEqual([["Jordan Avery", "4 MB → 1 MB", "Security"]]);
    expect((await call("POST", "ws/upload-settings", { maxMb: 1 }, jordan.cookie)).status).toBe(200); expect(log("uploads.limit.changed")).toHaveLength(1); // no change, no entry
    // enforced on every surface of the company, and told to the browser
    const id = await evidence(jordan.cookie);
    const big = new Uint8Array(Buffer.concat([Buffer.from(PLAIN_PDF), Buffer.alloc(1024 * 1024, 0x20)]));
    expect(await call("POST", `ws/evidence/${id}/files`, { name: "big.pdf" }, jordan.cookie, big)).toMatchObject({ status: 422, body: { error: "This file is larger than the 1 MB limit." } });
    expect(await call("POST", "ws/kb-docs", { name: "big.pdf" }, jordan.cookie, big)).toMatchObject({ status: 422 });
    expect((await attachments(jordan.cookie)).uploadMax).toBe(1024 * 1024);
    expect((await call("POST", "ws/upload-settings", { maxMb: 4 }, jordan.cookie)).status).toBe(200);
    expect(log("uploads.limit.changed").map((x) => x.target)).toEqual(["4 MB → 1 MB", "1 MB → 4 MB (the maximum)"]);
    expect((await call("POST", `ws/evidence/${id}/files`, { name: "big.pdf" }, jordan.cookie, big)).status).toBe(200);
  });
});
