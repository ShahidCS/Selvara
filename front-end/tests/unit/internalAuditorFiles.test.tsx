import { beforeEach, describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { PDFDocument } from "pdf-lib";
import { DUTY_VIEW_ONLY, fileCan, PREVIEW_UNAVAILABLE_VIEW_ONLY, UNREADABLE_VIEW_ONLY, viewsByDuty, WS_FILE_SURFACES, type FilePreview } from "@/lib/fileAccess";
import type { Duty } from "@/lib/duties";
import { AttachmentActions } from "@/components/kit/Attachment";
import { AttachmentViewer } from "@/components/kit/AttachmentViewer";
import { onePagePdf } from "./pdfFixture";
import { engagement, type Company, type Who } from "./engagementFixture";

/* An Internal Auditor views evidence files (owner decision of 2026-12-29): in the viewer only, stamped with their name, each view recorded.
   No download, no export, no package, and no other files. Synthetic data only. */
vi.mock("@/hooks/useLayer", () => ({ useLayer: () => ({ toast: () => undefined, openModal: () => undefined, close: () => undefined }) }));
vi.mock("@/components/shell/LayerProvider", () => ({ LayerFoot: ({ children }: { children: React.ReactNode }) => children }));
const file = async (co: Company, who: Who, ev: string, id: string, as: string) => co.call("GET", `files/evidence/${ev}/${id}/${as}`, {}, who.cookie);
const text = (b: Uint8Array) => Buffer.from(b).toString("latin1");
const stored = () => [...co.ws.rows.values()].find((r) => r.kind === "evidence" && r.id === ev)!.data as { attachments: { id: string; name: string }[] };
let co: Company, jordan: Who, priya: Who, owen: Who, ana: Who, ev: string; let ids: Record<string, string>;
beforeEach(async () => {
  const e = await engagement(); ({ co, jordan, priya, owen } = e); ana = await co.member("ana@acme.example", "analyst", "Ana Silva");
  co.dir.memberships.find((m) => m.userId === priya.id)!.duties = ["internal_auditor"];
  ev = (await co.post<{ id: string }>(jordan, "evidence", { name: "Access review", type: "Record", controls: ["GOV-1"] })).id; ids = {};
  const add = async (name: string, bytes: Uint8Array) => { await co.ok(jordan, "POST", `evidence/${ev}/files`, { name }, bytes); ids[name] = stored().attachments.at(-1)!.id; };
  await add("review.pdf", onePagePdf("synthetic access review")); await add("notes.txt", new TextEncoder().encode("Reviewed 12 accounts, removed 2.\n"));
});
describe("an Internal Auditor whose role does not open Evidence", () => {
  it("views a PDF stamped with their name, and a text file with the same line above it; each view is recorded", async () => {
    const list = await co.get<{ evidence: { id: string; attachments: { can: object }[] }[] }>(priya, "data/evidence"); expect(list.evidence.find((x) => x.id === ev)!.attachments.map((a) => a.can)).toEqual([{ view: true, download: false }, { view: true, download: false }]);
    const pdf = await file(co, priya, ev, ids["review.pdf"], "view"); expect(pdf.status).toBe(200); expect(text(pdf.bytes!)).not.toBe(text(onePagePdf("synthetic access review")));
    const doc = await PDFDocument.load(pdf.bytes!); expect(doc.getSubject()).toMatch(/^Selvara protected download DL-[0-9A-F]{12}$/); expect(pdf.headers!["content-disposition"]).toMatch(/^inline/);
    const txt = await file(co, priya, ev, ids["notes.txt"], "preview"); const p = txt.body as FilePreview; expect(txt.status).toBe(200);
    expect(p).toMatchObject({ kind: "text", content: { text: expect.stringContaining("Reviewed 12 accounts") } }); expect(p.stamp).toMatch(/^CONFIDENTIAL · Priya Nair · priya@acme\.example · Acme Test Co · \d{4}-\d\d-\d\d \d\d:\d\d UTC · Ref DL-[0-9A-F]{12}$/);
    const seen = co.log("file.viewed"); expect(seen.map((x) => [x.actor, /; stamped, ref DL-[0-9A-F]{12}/.test(x.target), x.recordId])).toEqual([["Priya Nair", true, ev], ["Priya Nair", true, ev]]);
  });
  it("downloads nothing: not the file, not an export of the register, not an evidence package; and changes nothing", async () => {
    for (const id of Object.values(ids)) { const r = await file(co, priya, ev, id, "download"); expect([r.status, r.body]).toEqual([403, { error: DUTY_VIEW_ONLY }]); }
    expect(co.log("file.downloaded")).toEqual([]);
    expect((await co.try(priya, "exports/evidence", { format: "csv" }))[0]).toBe(403); expect((await co.try(priya, "auditlog/packages", { from: co.day(-5), to: co.day(0) }))[0]).toBe(403);
    expect(await co.try(priya, `evidence/${ev}/review`, { decision: "Accepted" })).toEqual([403, "Internal Auditors read this module and change nothing in it."]);
  });
  it("a file with no preview says so without offering a download", async () => {
    stored().attachments[1].name = "plan.docx"; const r = await file(co, priya, ev, ids["notes.txt"], "view"); expect([r.status, r.body]).toEqual([415, { error: PREVIEW_UNAVAILABLE_VIEW_ONLY }]);
  });
  it("a file that cannot be read says whom to ask, never to download it; somebody who may download is told to", async () => {
    await co.ok(jordan, "POST", `evidence/${ev}/files`, { name: "binary.txt" }, new TextEncoder().encode("synthetic")); const bad = stored().attachments.at(-1)! as { id: string; name: string; path?: string; sha256?: string };
    const files = co.d.files as unknown as { files: Map<string, { bytes: Uint8Array; type: string }> }; const path = [...files.files.keys()].find((k) => new TextDecoder().decode(files.files.get(k)!.bytes) === "synthetic")!; files.files.set(path, { bytes: new Uint8Array([0xc3, 0x28, 0xff, 0x00, 0xfe]), type: "text/plain" }); delete bad.sha256;
    expect(await file(co, priya, ev, bad.id, "preview")).toMatchObject({ status: 422, body: { error: UNREADABLE_VIEW_ONLY } }); expect(await file(co, owen, ev, bad.id, "preview")).toMatchObject({ status: 422, body: { error: expect.stringContaining("Download it to open it.") } });
    bad.name = "locked.pdf"; expect(await file(co, priya, ev, bad.id, "view")).toMatchObject({ status: 422, body: { error: UNREADABLE_VIEW_ONLY } });
  });
  it("without the duty nothing opens; a role that opens Evidence keeps its own rights, unstamped", async () => {
    co.dir.memberships.find((m) => m.userId === priya.id)!.duties = []; expect((await file(co, priya, ev, ids["review.pdf"], "view")).status).toBe(403);
    co.dir.memberships.find((m) => m.userId === ana.id)!.duties = ["internal_auditor"]; const r = await file(co, ana, ev, ids["review.pdf"], "download"); expect(r.status).toBe(200); expect(text(r.bytes!)).toBe(text(onePagePdf("synthetic access review")));
    expect((await file(co, owen, ev, ids["review.pdf"], "view")).status).toBe(200);
  });
});
describe("the shared rule and the viewer", () => {
  it("evidence only, view only, for that duty only", () => {
    const d = ["internal_auditor"] as Duty[]; expect(WS_FILE_SURFACES.filter((s) => viewsByDuty(s, "employee", d))).toEqual(["evidence"]);
    expect(viewsByDuty("evidence", "employee", ["risk_committee", "compliance_lead"] as Duty[])).toBe(false); expect(viewsByDuty("evidence", "owner", d)).toBe(false); expect(viewsByDuty("trust-public", "viewer", d)).toBe(false);
    expect(fileCan("evidence", "employee", d)).toEqual({ view: true, download: false }); expect(fileCan("evidence", "analyst", d)).toEqual({ view: true, download: true });
  });
  it("offers View and no Download", () => {
    const f = { name: "plan.docx", base: "/files/evidence/EV-1/f1", can: { view: true, download: false } }; const h = renderToStaticMarkup(<AttachmentActions file={f} />); expect(h).toContain("View plan.docx"); expect(h).not.toContain("Download");
    const v = renderToStaticMarkup(<AttachmentViewer file={f} />); expect(v).toContain("you cannot download it"); expect(v).not.toContain("Download it to open it");
  });
});
