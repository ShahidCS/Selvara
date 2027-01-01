import { beforeEach, describe, expect, it, vi } from "vitest";
import { remindClosing, remindErasures } from "@/server/closureNotices";
import { error, body, world, type Who, type World } from "./identityHarness";

/* Dates the platform keeps and who is told about them (owner decisions of 2026-12-29): a company that closes, and an approved erasure that
   can be completed. Synthetic people and companies only. */
const DAY = 86_400_000; const REASON = { reason: "Synthetic reason: contract ended", ticket: "OPS-77" };
let x: World; let ravi: Who; let erin: Who; let casey: Who; let jordan: Who;
beforeEach(async () => {
  x = world(); casey = await x.member("casey@northwind.example", "Casey Morgan", [x.NORTH, "admin"]); jordan = await x.member("jordan@northwind.example", "Jordan Avery", [x.NORTH, "admin"]);
  await x.member("lee@northwind.example", "Lee Park", [x.NORTH, "employee"]);
  ravi = await x.staff("ravi@platform.example", "Ravi Shah", "super"); erin = await x.staff("erin@platform.example", "Erin Hale", "super"); x.outbox.length = 0;
});
const ok = async (p: ReturnType<World["call"]>) => { const r = await p; expect(r.status, error(r)).toBeLessThan(300); return r; };
const approve = async (path: string, b: Record<string, unknown>) => { const id = body<{ id: string }>(await ok(x.call("POST", path, b, ravi.cookie))).id; await ok(x.call("POST", `admin/approvals/${id}/approve`, { reason: "Checked with the account team" }, erin.cookie)); };
const closing = () => x.outbox.filter((m) => /clos/i.test(m.subject) && m.to.endsWith("@northwind.example"));
const close = async () => { const ref = (await x.d.plat.companies("", x.w.clock)).find((c) => c.id === x.NORTH)!.ref; await approve("admin/closures", { ref, ...REASON }); };

describe("a company that closes", () => {
  it("tells its owner and admins by email and in the app when it is approved: with the date, without the reason", async () => {
    await close(); expect(closing().map((m) => m.to).sort()).toEqual([casey.email, jordan.email]);
    const until = new Date(x.w.clock + 30 * DAY).toISOString().slice(0, 10);
    for (const m of closing()) { expect(m.text).toContain(until); expect(m.text).toContain("/login"); expect(m.text).not.toMatch(/contract ended|OPS-77|Ravi|Erin/); }
    expect(x.told(casey.id, /is closing\. Its data is deleted for good after/)).toEqual([expect.objectContaining({ tenantId: x.NORTH })]);
    expect(x.log("platform.company.closure_notice")).toEqual([expect.objectContaining({ tenantId: null, actor: "System", target: expect.stringContaining("2 company admins, 2 emails sent") })]);
  });
  it("reminds them once 7 days and once 1 day before the deletion, also when two runs start at once", async () => {
    await close(); x.outbox.length = 0; x.w.clock += 20 * DAY; await remindClosing(x.d); expect(closing()).toEqual([]);
    x.w.clock += 3 * DAY; await Promise.all([remindClosing(x.d), remindClosing(x.d)]); expect(closing()).toHaveLength(2); // 7 days left
    for (let i = 0; i < 5; i++) { x.w.clock += DAY; await remindClosing(x.d); } expect(closing()).toHaveLength(2);
    x.w.clock += DAY; await remindClosing(x.d); await remindClosing(x.d); expect(closing()).toHaveLength(4); // 1 day left
    x.w.clock += 2 * DAY; await remindClosing(x.d); expect(closing()).toHaveLength(4);
  });
  it("sends one reminder, not two, to a company whose first run is a day before", async () => {
    await close(); x.outbox.length = 0; x.w.clock += 29 * DAY; await remindClosing(x.d); await remindClosing(x.d); expect(closing()).toHaveLength(2);
  });
  it("tells them when the closure is cancelled, and reminds nobody after", async () => {
    await close(); x.outbox.length = 0; await approve(`admin/closures/${x.NORTH}/cancel`, REASON); expect(closing().map((m) => m.subject)).toEqual(Array(2).fill("Northwind Test is no longer closing"));
    x.outbox.length = 0; x.w.clock += 25 * DAY; await remindClosing(x.d); expect(x.outbox).toEqual([]);
  });
  it("tells everyone in the app and records what was sent, also when the email service does not answer", async () => {
    vi.useFakeTimers(); try {
      x.d.mail = { provider: "resend", from: "Selvara <no-reply@mail.example.test>", send: () => new Promise(() => undefined) }; let ended = false; const done = close().finally(() => { ended = true; }); for (let i = 0; i < 5000 && !ended; i++) await vi.advanceTimersByTimeAsync(100); await done;
    } finally { vi.useRealTimers(); }
    for (const who of [casey, jordan]) expect(x.told(who.id, /is closing/)).toHaveLength(1); expect(x.log("platform.company.closure_notice")[0].target).toContain("0 emails sent, 2 not sent (no answer in time)");
  });
  it("sends the reminder with the next run when the people could not be read", async () => {
    await close(); x.outbox.length = 0; x.w.clock += 23 * DAY; const members = x.dir.members.bind(x.dir); x.dir.members = async () => { throw new Error("no answer"); };
    expect(await remindClosing(x.d)).toEqual({ done: 0, failed: 1 }); x.dir.members = members; await remindClosing(x.d); expect(closing()).toHaveLength(2);
  });
  it("records an email that could not go, and the closure stands", async () => {
    x.d.mail = null; await close(); expect(x.log("platform.company.closure_notice")[0].target).toContain("0 emails sent, 2 not sent (not configured)"); expect(x.told(casey.id, /is closing/)).toHaveLength(1);
  });
});

describe("an approved erasure that can be completed", () => {
  it("is reminded to every super admin on the day and weekly until it is completed; nothing is erased by the job", async () => {
    const gone = await x.person("robin@left.example", "Robin Vale"); await approve("admin/erasures", { email: "robin@left.example", ...REASON }); x.outbox.length = 0;
    const mails = () => x.outbox.filter((m) => /erasure/.test(m.subject)); x.w.clock += 13 * DAY; await remindErasures(x.d); expect(mails()).toEqual([]);
    x.w.clock += DAY + 1000; await Promise.all([remindErasures(x.d), remindErasures(x.d)]); expect(mails().map((m) => m.to).sort()).toEqual([erin.email, ravi.email]);
    for (const m of mails()) expect(m.text).not.toMatch(/robin|Robin|OPS-77/); expect(x.told(ravi.id, /can be completed since/)).toEqual([expect.objectContaining({ link: "/admin/security" })]);
    for (let i = 0; i < 6; i++) { x.w.clock += DAY; await remindErasures(x.d); } expect(mails()).toHaveLength(2);
    x.w.clock += DAY; await remindErasures(x.d); expect(mails()).toHaveLength(4); expect(x.log("privacy.erasure.reminded")).toHaveLength(2);
    expect((await x.store.profileById(gone))!.status).not.toBe("Erased");
    x.w.clock += 60 * DAY; await remindErasures(x.d); expect(mails()).toHaveLength(6); // one reminder after a gap, not one for each week
  });
});
