import { describe, expect, it } from "vitest";
import { engagement, type Who } from "./engagementFixture";

/* An External Auditor hears about an engagement, and may choose whom to ask for evidence, only while their access to it is live. The company's
   own people are told as always. Synthetic people and company. */
type Setup = Awaited<ReturnType<typeof engagement>>;
const heard = async (s: Setup, who: Who, act: () => Promise<unknown>) => { const n = s.co.told(who).length; await act(); return s.co.told(who).slice(n); };

describe("notices about an engagement reach an external auditor while their access is live", () => {
  async function work(s: Setup) {
    const { co, morgan, aud, jordan } = s; await s.grant(morgan);
    const f = async (title: string) => (await co.post<{ id: string }>(morgan, `audits/${aud}/findings`, { title, sev: "High" })).id;
    const ir = async () => (await co.post<{ id: string }>(morgan, `audits/${aud}/information-requests`, { item: "Access review export for Q3" })).id;
    const w = { f1: await f("No access reviews recorded in Q3"), f2: await f("Backups are not restored in tests"), i1: await ir() };
    const go = {
      promote: () => co.post(jordan, `audits/${aud}/findings/${w.f1}/issue`), reject: () => co.post(jordan, `audits/${aud}/findings/${w.f2}/reject`, { reason: "The restore test is in evidence" }),
      respond: () => co.post(jordan, `audits/${aud}/information-requests/${w.i1}/respond`, { response: "Attached to PBC-1" }), period: () => co.post(jordan, `audits/${aud}/period`, { type: "Type II", periodFrom: "2026-01-01", periodTo: "2026-06-30" }),
    };
    return go;
  }
  it("live: the lead is told of each decision", async () => {
    const s = await engagement(); const go = await work(s);
    for (const k of Object.keys(go) as (keyof typeof go)[]) expect((await heard(s, s.morgan, go[k])).length, k).toBe(1);
  });
  it("ended: nothing of what happens afterwards reaches them", async () => {
    const s = await engagement(); const go = await work(s); await s.revoke();
    for (const k of Object.keys(go) as (keyof typeof go)[]) expect(await heard(s, s.morgan, go[k]), k).toEqual([]);
  });
  it("passed to another lead: the earlier one hears nothing", async () => {
    const s = await engagement(); const go = await work(s); await s.revoke(); await s.grant(s.kim);
    for (const k of Object.keys(go) as (keyof typeof go)[]) expect(await heard(s, s.morgan, go[k]), k).toEqual([]);
  });
  it("an assigned auditor who was removed hears nothing of their own finding, while the lead's access goes on", async () => {
    const s = await engagement(); const { co, kim, jordan, aud } = s; await s.grant(s.morgan); await co.post(jordan, `audits/${aud}/auditors`, { auditorId: kim.id });
    const { id } = await co.post<{ id: string }>(kim, `audits/${aud}/findings`, { title: "No access reviews recorded in Q3", sev: "High" });
    await co.post(jordan, `audits/${aud}/auditors/${kim.id}/remove`, { reason: "Moved to another engagement" });
    expect(await heard(s, kim, () => co.post(jordan, `audits/${aud}/findings/${id}/reject`, { reason: "The review is in evidence" }))).toEqual([]);
  });
});

describe("notices about an evidence request reach an external auditor while it is theirs to open", () => {
  const ask = async (s: Setup, by: Who, x: Record<string, unknown> = {}) => {
    const ref = (await s.co.get<{ assignees: { id: string; name: string }[] }>(by, "data/evidence-requests")).assignees.find((p) => p.name === "Priya Nair")!.id;
    return (await s.co.post<{ id: string }>(by, "evidence-requests", { engagementId: s.aud, title: "Q3 board minutes", assigneeId: ref, due: s.co.day(5), instructions: "Upload the signed Q3 board minutes.", ...x })).id;
  };
  const emails = (s: Setup, to: Who) => s.co.store.auditLog.filter((x) => x.action.startsWith("email.") && x.target.includes(to.email)).length;
  it("live: the auditor hears that it is overdue; ended: neither a notice nor an email, and the company is told as before", async () => {
    for (const ended of [false, true]) {
      const s = await engagement(); await s.grant(s.morgan); const id = await ask(s, s.morgan); if (ended) await s.revoke();
      await s.co.later(6, s.jordan, s.morgan); const mails = emails(s, s.morgan);
      const got = await heard(s, s.morgan, () => s.co.get(s.jordan, "data/evidence-requests"));
      expect(got.length, `ended ${ended}`).toBe(ended ? 0 : 1); if (ended) expect(emails(s, s.morgan)).toBe(mails);
      expect(s.co.told(s.priya).some((x) => x.startsWith("Overdue: Q3 board minutes"))).toBe(true); expect(s.co.log("evidence.request.overdue").map((x) => x.target.slice(0, id.length))).toEqual([id]);
    }
  });
  it("ended: a cancelled request is not told to the auditor who asked for it", async () => {
    const s = await engagement(); await s.grant(s.morgan); const id = await ask(s, s.morgan); await s.revoke();
    expect(await heard(s, s.morgan, () => s.co.post(s.jordan, `evidence-requests/${id}/cancel`, { reason: "The engagement moved on" }))).toEqual([]);
  });
  it("a co-requester whose access ended hears nothing of a reassignment; the assignee does", async () => {
    for (const ended of [false, true]) {
      const s = await engagement(); const { co, jordan, morgan, kim, aud, priya } = s; await s.grant(morgan); await co.post(jordan, `audits/${aud}/auditors`, { auditorId: kim.id });
      const id = await ask(s, morgan); await co.post(jordan, `evidence-requests/${id}/co-requesters`, { auditorId: kim.id });
      if (ended) await co.post(jordan, `audits/${aud}/auditors/${kim.id}/remove`, { reason: "Moved to another engagement" });
      const owenRef = (await co.get<{ assignees: { id: string; name: string }[] }>(morgan, "data/evidence-requests")).assignees.find((p) => p.name === "Owen Hart")!.id;
      const n = co.told(priya).length; const got = await heard(s, kim, () => co.post(morgan, `evidence-requests/${id}/reassign`, { assigneeId: owenRef, reason: "Owen keeps the minutes" }));
      expect(got.length, `ended ${ended}`).toBe(ended ? 0 : 1); expect(co.told(priya).length).toBe(n + 1);
    }
  });
});

describe("whom an external auditor may ask for evidence", () => {
  const names = async (s: Setup) => (await s.co.get<{ assignees: { name: string }[] }>(s.morgan, "data/evidence-requests")).assignees.map((x) => x.name);
  it("nobody is named to them without a live engagement: never granted, ended, live", async () => {
    const s = await engagement(); expect(await names(s)).toEqual([]);
    await s.grant(s.morgan); expect(await names(s)).toContain("Priya Nair");
    await s.revoke(); expect(await names(s)).toEqual([]);
  });
});
