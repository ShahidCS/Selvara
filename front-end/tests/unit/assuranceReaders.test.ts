import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { MemberSelect } from "@/components/kit/MemberSelect";
import { DATA } from "@/lib/data";
import { demoNoticesFor } from "@/lib/demoNotices";
import { evidenceStoppedDemo, controlsReleasedDemo } from "@/services/evidenceBacking";
import { pickFocus } from "@/features/overview/FocusCard";
import { appStore } from "@/lib/store";
import { wsMeta } from "@/services/ws";
import { runTick } from "@/server/scheduler";
import { onePagePdf } from "./pdfFixture";
import { engagement, type Company, type Who } from "./engagementFixture";

/* What the control assurance notices and tasks tell somebody is something they can do: a link opens for its reader, and the person named to
   send to is there to receive it. Synthetic data only. */
const membership = (co: Company, u: Who) => co.dir.memberships.find((m) => m.userId === u.id)!;
const notices = (co: Company, u: Who, match: RegExp) => co.store.notices.filter((n) => n.userId === u.id && match.test(n.text)).map((n) => [n.text, n.link]);
const ASK = "Your role does not open Controls: ask a Company Admin or Process Owner";

describe("the owner of a control whose role does not open Controls", () => {
  it("is told that it fails, without a link, and whom to ask; a role that opens Controls gets the link", async () => {
    const { co, jordan, casey, owen, priya } = await engagement();
    const make = async (title: string, owner: Who) => (await co.post<{ id: string }>(jordan, "controls", { title, domain: "Operations", ownerId: owner.id })).id;
    const mine = await make("Restores are tested", priya); const theirs = await make("Backups are kept", owen);
    for (const control of [mine, theirs]) { const { id } = await co.post<{ id: string }>(jordan, "tests", { name: `Check ${control}`, control }); await co.post(casey, `tests/${id}/result`, { result: "Fail", note: "The last restore did not finish" }); }
    expect(notices(co, priya, /now fails/)).toEqual([[`Control ${mine} Restores are tested, which you own, now fails. ${ASK} to look into it.`, null]]);
    expect(notices(co, owen, /now fails/)).toEqual([[`Control ${theirs} Backups are kept, which you own, now fails. Open it to see which test failed.`, `/ws/controls/${theirs}`]]);
  });
  it("is told the same way when evidence stops counting or the last check goes", async () => {
    const { co, jordan, casey, priya } = await engagement(); const ana = await co.member("ana@acme.example", "analyst", "Ana Silva");
    const { id: c } = await co.post<{ id: string }>(jordan, "controls", { title: "Restores are tested", domain: "Operations", ownerId: priya.id });
    const { id: ev } = await co.post<{ id: string }>(jordan, "evidence", { name: "Restore report", type: "Report", controls: [c] }); await co.ok(jordan, "POST", `evidence/${ev}/files`, { name: "report.pdf" }, onePagePdf("synthetic restore report"));
    await co.post(casey, `evidence/${ev}/review`, { decision: "Accepted", unscannedAck: true });
    const { id: test } = await co.post<{ id: string }>(jordan, "tests", { name: "Restore test", control: c }); const pass = async () => { await co.post(ana, `tests/${test}/result`, { result: "Pass", note: "Read the restore report", evidenceId: ev }); if ((await co.get<{ tests: { id: string; pending?: object }[] }>(jordan, "data/controls")).tests.find((x) => x.id === test)!.pending) await co.post(casey, `tests/${test}/signoff`, { decision: "confirm", note: "Checked the restore report" }); };
    await pass(); await co.post(jordan, `evidence/${ev}/versions`, { note: "The report of this quarter" });
    expect(notices(co, priya, /moved from Pass/)).toEqual([[expect.stringMatching(new RegExp(`^Control ${c} Restores are tested, which you own, moved from Pass to Needs evidence: evidence ${ev} .*\\. ${ASK} what it needs\\.$`)), null]]);
  });
});
describe("the daily jobs", () => {
  it("give a link to those who may open the page only, and tell the others whom to ask", async () => {
    const { co, jordan, casey, owen, priya } = await engagement(); const { id: c } = await co.post<{ id: string }>(jordan, "controls", { title: "Restores are tested", domain: "Operations", ownerId: priya.id });
    const { id: test } = await co.post<{ id: string }>(jordan, "tests", { name: "Restore test", control: c }); await co.post(jordan, `tests/${test}/frequency`, { frequency: "Weekly" });
    const { id: ev } = await co.post<{ id: string }>(jordan, "evidence", { name: "Restore report", type: "Report", controls: [] }); await co.ok(jordan, "POST", `evidence/${ev}/files`, { name: "report.pdf" }, onePagePdf("synthetic restore report"));
    await co.ws.tx({ id: jordan.id, name: jordan.name, role: "admin", tenantId: co.id, ip: "" }, co.clock, async (t) => { const x = (await t.get<{ byId?: string }>("evidence", ev))!; x.data.byId = priya.id; await t.update("evidence", ev, x.data, x.version); }); // collected by them for a request
    await co.post(casey, `evidence/${ev}/review`, { decision: "Accepted", unscannedAck: true, validUntil: co.day(6) });
    await co.later(1, jordan); await runTick(co.d, ["control-test-due", "evidence-validity"]);
    expect(notices(co, priya, /Restore test is due/)).toEqual([[expect.stringMatching(/Have someone other than you record its result\.$/), null]]);
    const said = (u: Who, m: RegExp) => notices(co, u, m); const mine = `Evidence ${ev} Restore report, which you added or reviewed,`;
    expect(said(priya, /stops counting after/)).toEqual([[expect.stringMatching(new RegExp(`^${mine} .*Ask a Company Admin or Process Owner whether they need a new version\\.$`)), null]]);
    expect(said(casey, /stops counting after/)).toEqual([[expect.stringMatching(/Add a new version and have it reviewed\.$/), "/ws/evidence"]]);
    await co.later(14, jordan); await runTick(co.d, ["control-test-due", "evidence-validity"]); expect(said(priya, /expired \(valid until/)).toEqual([[expect.stringContaining(mine), null]]);
    expect(said(priya, /is overdue/)).toEqual([[expect.stringContaining("Have someone who does not own the control record its result."), null]]); expect(said(jordan, /is overdue/)[0]?.[1]).toBe(`/ws/controls/test/${test}`); void owen;
  });
});
describe("the person who recorded a Pass", () => {
  it("gets the link to the test while their role opens Controls, and none after it changed", async () => {
    for (const role of ["analyst", "employee"]) {
      const { co, jordan, casey } = await engagement(); const ana = await co.member("ana@acme.example", "analyst", "Ana Silva"); await co.call("PUT", "team/governance", { "controls.testSignoff": "all" }, jordan.cookie);
      const { id: test } = await co.post<{ id: string }>(jordan, "tests", { name: "Policy review", control: "GOV-1" });
      await co.ws.tx({ id: jordan.id, name: jordan.name, role: "admin", tenantId: co.id, ip: "" }, co.clock, async (t) => { const x = (await t.get<Record<string, unknown>>("test", test))!; x.data.pending = { note: "Read all twelve policies", by: ana.name, byId: ana.id, at: new Date(co.clock).toISOString() }; await t.update("test", test, x.data, x.version); });
      membership(co, ana).role = role; await co.post(casey, `tests/${test}/signoff`, { decision: "return", note: "Name the policies you read" });
      expect(notices(co, ana, /returned your Pass/).map((x) => x[1]), role).toEqual([role === "analyst" ? `/ws/controls/test/${test}` : null]);
    }
  });
});
describe("an item of an audit's request list", () => {
  type Task = { kind: string; title: string }; const title = async (co: Company, u: Who) => (await co.get<{ tasks: Task[] }>(u, "data/actionable")).tasks.find((t) => t.kind === "audit-item")?.title;
  it("names who to send it to while they can record it as received, and the people who can when they left or changed role", async () => {
    const { co, jordan, casey, priya, aud } = await engagement(); await co.post(casey, `audits/${aud}/pbc`, { item: "Signed access review", ownerId: priya.id }); expect(await title(co, priya)).toBe("Send to Casey Morgan: Signed access review");
    const m = membership(co, casey); m.role = "employee"; expect(await title(co, priya)).toBe("Send to a Company Admin or Process Owner: Signed access review");
    m.role = "admin"; m.status = "Suspended"; expect(await title(co, priya)).toBe("Send to a Company Admin or Process Owner: Signed access review"); void jordan;
  });
  it("is asked from the company's own people, never from an External Auditor", async () => {
    const { co, jordan, morgan, aud } = await engagement();
    expect(await co.try(jordan, `audits/${aud}/pbc`, { item: "Signed access review", ownerId: morgan.id })).toEqual([400, "Choose someone in the company: an External Auditor does not provide what the audit asks for."]);
    expect(notices(co, morgan, /audit evidence/)).toEqual([]);
  });
  it("the form that adds one offers the company's own people", () => {
    wsMeta.set({ ...wsMeta.get(), members: [{ id: "u2", name: "Morgan Blake", role: "auditor" }] as never });
    const form = (noAuditors: boolean) => renderToStaticMarkup(createElement(MemberSelect, { id: "o", value: noAuditors ? "" : "u2", onChange: () => undefined, noAuditors })); expect(form(true)).toContain("No other active members"); expect(form(true)).not.toContain("Morgan Blake"); expect(form(false)).toContain("Morgan Blake"); wsMeta.set({ ...wsMeta.get(), members: [] });
  });
  it("counts as answered on the Overview once it is received", () => {
    appStore.set({ role: "admin" }); const kept = DATA.audits; const day = new Date(Date.now() + 5 * 86_400_000).toISOString().slice(0, 10);
    try { DATA.audits = [{ ...kept[0], stage: "Fieldwork", period: day, pbc: [{ id: "PBC-1", status: "Received" }, { id: "PBC-2", status: "Outstanding" }, { id: "PBC-3", status: "Requested" }] }] as never; expect(pickFocus(() => true)).toMatchObject({ kind: "audit", answered: 1, total: 3 }); } finally { DATA.audits = kept; }
  });
});
describe("the demonstration tells a control's owner as the server does", () => {
  it("when evidence stops counting, and when an engagement that held it is completed; the person acting reads it on the page", () => {
    appStore.set({ role: "admin" }); const kept = { c: DATA.controls, t: DATA.tests, e: DATA.evidence, a: DATA.audits }; const ctl = (id: string, owner: string, o: object = {}) => ({ id, title: `Control ${id}`, domain: "Operations", owner, status: "Pass", map: {}, ...o });
    try {
      DATA.controls = [ctl("ZZ-1", "Owen Hart"), ctl("ZZ-2", "Owen Hart"), ctl("ZZ-3", "Jordan Avery"), ctl("ZZ-4", "Owen Hart", { backingLost: "evidence EV-9 was deleted" })] as never; DATA.tests = []; DATA.evidence = []; DATA.audits = [];
      evidenceStoppedDemo({ id: "EV-8", controls: ["ZZ-1", "ZZ-2", "ZZ-3"] }, { why: "was deleted", counted: true }); const said = (p: string) => demoNoticesFor(p).filter((n) => /ZZ-/.test(n.text)).map((n) => [n.text, n.path]);
      expect(said("Owen Hart")).toEqual([["2 controls you own moved from Pass to Needs evidence, because evidence they rested on no longer counts: ZZ-1, ZZ-2. Open each one to see what it needs.", "/ws/controls"]]); expect(said("Jordan Avery")).toEqual([]);
      controlsReleasedDemo(["ZZ-4"]); expect(said("Owen Hart")[0]).toEqual(["Control ZZ-4 Control ZZ-4, which you own, moved from Pass to Needs evidence: evidence EV-9 was deleted. Open it to see what it needs.", "/ws/controls/ZZ-4"]);
    } finally { DATA.controls = kept.c; DATA.tests = kept.t; DATA.evidence = kept.e; DATA.audits = kept.a; }
  });
});
