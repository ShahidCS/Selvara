import { describe, expect, it } from "vitest";
import { DATA } from "@/lib/data";
import { demoNoticesFor } from "@/lib/demoNotices";
import { appStore } from "@/lib/store";
import { ER_STILL_TO_SHARE, erShareNext, type ShareNext } from "@/lib/evidenceRequests";
import { reviewEvidence } from "@/features/evidence/services/evidence";
import { onePagePdf } from "./pdfFixture";
import { engagement, type Company, type Who } from "./engagementFixture";

/* Evidence accepted for an External Auditor's request on a control or requirement: sharing it with the engagement stays a step of the company
   (owner decision of 2026-12-29). The company admins and the person who created the engagement are asked to; the auditor learns only that it is
   still to come. Synthetic data only. */
const people = async (e: Awaited<ReturnType<typeof engagement>>) => ({ ...e, ana: await e.co.member("ana@acme.example", "analyst", "Ana Silva") });
type E = Awaited<ReturnType<typeof people>>;
async function produced(e: E, by: Who, target: Record<string, unknown>, extra?: (id: string) => Promise<unknown>): Promise<string> {
  const { co, priya, jordan, ana } = e; const ref = (await co.get<{ assignees: { id: string; name: string }[] }>(by, "data/evidence-requests")).assignees.find((p) => p.name === "Priya Nair")!.id;
  const { id } = await co.post<{ id: string }>(by, "evidence-requests", { ...target, assigneeId: ref, due: co.day(10), instructions: "Upload the signed policy and the minutes." }); await extra?.(id);
  await co.ok(priya, "POST", `evidence-requests/${id}/files`, { name: "policy.pdf" }, onePagePdf("synthetic policy")); const { evidenceId } = await co.post<{ evidenceId: string }>(priya, `evidence-requests/${id}/submit`, { note: "" });
  await co.post(jordan, `evidence/${evidenceId}/reviewer`, { reviewerId: ana.id }).catch(() => undefined); return evidenceId;
}
const asked = (co: Company, u: Who) => co.store.notices.filter((n) => n.userId === u.id && / so that they can record a verdict\./.test(n.text));
const accepted = (co: Company, u: Who) => co.told(u).filter((x) => /accepted the evidence for/.test(x));

describe("evidence accepted for an auditor's request", () => {
  it("on a control: the admins and the engagement's creator are asked to share it, and once it is shared the verdict can be recorded", async () => {
    const e = await people(await engagement()); const { co, jordan, casey, owen, priya, ana, morgan, aud, grant } = e; await grant(morgan);
    const ev = await produced(e, morgan, { controlId: "GOV-1" });
    const r = await co.post<ShareNext>(ana, `evidence/${ev}/review`, { decision: "Accepted", unscannedAck: true }); expect([r.toShare, r.shareAsked]).toEqual([undefined, true]); // a Risk Analyst does not open Audits
    expect(await co.try(ana, `audits/${aud}/shared`, { kind: "evidence", id: ev, on: true })).toEqual([403, expect.any(String)]); expect(erShareNext(r)).toBe(". An auditor asked for it: the Company Admins were asked to share it");
    for (const u of [jordan, casey]) expect(asked(co, u).map((n) => [n.text, n.link]), u.name).toEqual([[expect.stringMatching(new RegExp(`^Evidence ${ev} for .*GOV-1.*, which the auditor Morgan Blake asked for, was accepted\\. Share it with ISO 27001 surveillance so that they can record a verdict\\.$`)), `/ws/audits/${aud}`]]);
    for (const u of [owen, priya, ana, morgan]) expect(asked(co, u), u.name).toEqual([]);
    expect(accepted(co, morgan)).toEqual([expect.stringMatching(/The request is closed\. The company still has to share it with the engagement before you can record a verdict\.$/)]);
    expect(await co.try(morgan, `audits/${aud}/evidence/${ev}/verdict`, { verdict: "Sufficient", comment: "" })).toEqual([404, "Evidence not found."]);
    await co.post(casey, `audits/${aud}/shared`, { kind: "evidence", id: ev, on: true }); expect((await co.get<{ audits: { shared: { evidence: string[] } }[] }>(morgan, "data/audits")).audits[0].shared.evidence).toEqual([ev]);
  });
  it("on a requirement: whoever joined is told too; the admin who accepts it gets no notice but reads it at once; a creator who is no admin is asked", async () => {
    const e = await people(await engagement()); const { co, jordan, casey, owen, morgan, kim, aud, grant } = e; await grant(morgan); await co.post(jordan, `audits/${aud}/auditors`, { auditorId: kim.id });
    const two = await co.post<{ id: string }>(owen, "audits", { name: "ISO 27001 follow-up", fw: "ISO 27001" }); await co.post(owen, `audits/${two.id}/auditor-access`, { auditorId: morgan.id, until: co.day(20) });
    const fw = "iso27001"; const ref = "6.2";
    const ev = await produced(e, morgan, { fw, ref }, async () => { const to = (await co.get<{ assignees: { id: string; name: string }[] }>(kim, "data/evidence-requests")).assignees.find((p) => p.name === "Priya Nair")!.id; expect((await co.post<{ joined: boolean }>(kim, "evidence-requests", { fw, ref, assigneeId: to, due: co.day(10), instructions: "Upload the signed policy and the minutes." })).joined).toBe(true); });
    const r = await co.post<{ toShare?: string[] }>(jordan, `evidence/${ev}/review`, { decision: "Accepted", unscannedAck: true }); expect(r.toShare).toEqual(["ISO 27001 surveillance", "ISO 27001 follow-up"]);
    expect(asked(co, jordan)).toEqual([]); expect(asked(co, casey).map((n) => n.link)).toEqual([`/ws/audits/${aud}`, `/ws/audits/${two.id}`]); expect(asked(co, owen).map((n) => n.link)).toEqual([`/ws/audits/${two.id}`]);
    expect(asked(co, casey)[0].text).toContain("which the auditor Morgan Blake, Kim Park asked for"); for (const u of [morgan, kim]) expect(accepted(co, u).at(-1), u.name).toContain(ER_STILL_TO_SHARE);
    expect(erShareNext(r)).toBe(". An auditor asked for it: share it with ISO 27001 surveillance and ISO 27001 follow-up on the engagement's page"); expect(erShareNext({})).toBe("");
  });
  it("nobody is asked when the engagement shares it already, when access has ended, or when the request was for the engagement itself", async () => {
    const e = await people(await engagement()); const { co, jordan, casey, ana, morgan, aud, grant, revoke } = e; await grant(morgan);
    const own = await produced(e, morgan, { engagementId: aud, title: "Board minutes" }); expect((await co.post<{ toShare?: string[] }>(ana, `evidence/${own}/review`, { decision: "Accepted", unscannedAck: true })).toShare).toBeUndefined();
    expect(asked(co, casey)).toEqual([]); expect(accepted(co, morgan).at(-1)).toMatch(/The request is closed\.$/);
    const ev = await produced(e, morgan, { controlId: "GOV-1" }); await revoke(); await co.post(ana, `evidence/${ev}/review`, { decision: "Accepted", unscannedAck: true }); expect([...asked(co, casey), ...asked(co, jordan)]).toEqual([]);
  });
});
describe("the demonstration asks in the same way", () => {
  it("the other company admins, and the auditor hears that it is still to be shared", async () => {
    const a = DATA.audits.find((x: { id: string }) => x.id === "AUD-05")!; appStore.set({ role: "admin" }); const control = DATA.controls[0].id; const was = { access: a.auditorAccess, shared: a.shared, lead: a.lead, stage: a.stage };
    Object.assign(a, { auditorAccess: "granted", lead: "External, Morgan Blake", stage: "Fieldwork", shared: { controls: [control], evidence: [], policies: [] } });
    const ev = { id: "EV-991", name: "Signed policy", type: "PDF", by: "Priya Nair", ver: 1, attachments: [{ name: "policy.pdf", size: "1 KB", by: "Priya Nair", at: "" }], history: [{ ver: 1, at: "2026-11-01", by: "Priya Nair", note: "" }], review: { status: "Pending review" }, controls: [control], requestIds: ["ER-991"] };
    const req = { id: "ER-991", title: "Signed policy", status: "Submitted", byAuditor: true, requester: "Morgan Blake", assignee: "Priya Nair", engagementId: null, controlId: control, fw: null, types: [], due: "2099-01-01", dueAt: 4e12, evidenceIds: ["EV-991"], drafts: [], submissions: [{ files: [], evidenceId: "EV-991" }], events: [], notified: {}, rejection: null };
    DATA.evidence.unshift(ev as never); const all = DATA as unknown as { evidenceRequests: unknown[] }; all.evidenceRequests = [req, ...(all.evidenceRequests ?? [])];
    const r = (await reviewEvidence("EV-991", "Accepted", "", true)) as { toShare?: string[] }; expect(r.toShare).toEqual([a.name]);
    const mine = (p: string) => demoNoticesFor(p).filter((n) => n.text.includes("EV-991") || n.text.includes("Signed policy")).map((n) => [n.text, n.path]);
    expect(mine("Casey Morgan")).toEqual([[`Evidence EV-991 for Signed policy, which the auditor Morgan Blake asked for, was accepted. Share it with ${a.name} so that they can record a verdict.`, "/ws/audits/AUD-05"]]); expect(mine("Jordan Avery")).toEqual([]);
    expect(mine("Morgan Blake")[0][0]).toContain(`The request is closed.${ER_STILL_TO_SHARE}`); Object.assign(a, { auditorAccess: was.access, shared: was.shared, lead: was.lead, stage: was.stage });
  });
});
