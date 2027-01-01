import { beforeEach, describe, expect, it } from "vitest";
import { remindWaiting, tellOnce } from "@/server/platformNotices";
import { sweepPlatformAll } from "@/server/expiry";
import { MFA_CHECKS } from "@/server/admin8";
import { body, world, type Who, type World } from "./identityHarness";

/* Who is told about a platform decision (SOD_MATRIX section 2; owner decisions of 2026-12-29): whoever may decide it, when it arrives and
   when half and 90 percent of its time has passed; and the person who asked, when it is decided. Synthetic people and companies only. */
const MIN = 60_000; const HOUR = 60 * MIN;
let x: World; let ravi: Who; let erin: Who;
beforeEach(async () => { x = world(); ravi = await x.staff("ravi@platform.example", "Ravi Shah", "super"); erin = await x.staff("erin@platform.example", "Erin Hale", "super"); x.outbox.length = 0; });
const mails = (to: string) => x.outbox.filter((m) => m.to === to);
const ref = async () => (await x.d.plat.companies("", x.w.clock)).find((c) => c.id === x.NORTH)!.ref;

describe("a platform request that waits", () => {
  it("reaches the other active super admins in the app and by email, never the requester or support", async () => {
    const sam = await x.staff("sam@platform.example", "Sam Hayes", "support"); x.outbox.length = 0; const code = await ref();
    expect((await x.call("POST", `admin/companies/${code}/suspend`, { reason: "Synthetic reason: account review" }, ravi.cookie)).status).toBe(202);
    const told = x.told(erin.id, /asks for a decision/); expect(told).toHaveLength(1); expect(told[0]).toMatchObject({ link: "/admin/customers/requests" }); expect(told[0].text).toContain("Ravi Shah asks for a decision: Suspend company");
    expect(mails(erin.email)).toHaveLength(1); expect(mails(erin.email)[0].subject).toBe("Selvara: a decision is waiting for a platform super admin"); expect(mails(erin.email)[0].text).toContain("/admin/customers/requests");
    expect(mails(erin.email)[0].text).not.toContain("account review"); // never the reason
    for (const who of [ravi, sam]) { expect(x.told(who.id, /decision/)).toEqual([]); expect(mails(who.email)).toEqual([]); }
  });
  it("reminds them once when half and once when 90 percent of the time has passed, also when two runs start at once", async () => {
    await x.call("POST", `admin/companies/${await ref()}/suspend`, { reason: "Synthetic reason: account review" }, ravi.cookie); x.outbox.length = 0;
    await remindWaiting(x.d); expect(x.outbox).toEqual([]);
    x.w.clock += 12 * HOUR; await Promise.all([remindWaiting(x.d), remindWaiting(x.d)]); await remindWaiting(x.d); expect(mails(erin.email).map((m) => m.subject)).toEqual(["Selvara: reminder, a decision is waiting for a platform super admin"]);
    x.w.clock += 10 * HOUR; await remindWaiting(x.d); await remindWaiting(x.d); expect(mails(erin.email)).toHaveLength(2); expect(x.told(erin.id, /^Reminder: /)).toHaveLength(2);
    x.w.clock += 3 * HOUR; await remindWaiting(x.d); expect(x.outbox).toHaveLength(2); // it ran out: nothing more
  });
  it("with a named approver goes to that person only", async () => {
    const kit = await x.staff("kit@platform.example", "Kit Moss", "super"); const casey = await x.member("casey@northwind.example", "Casey Morgan", [x.NORTH, "admin"]); await x.person("robin@northwind.example", "Robin Vale", [x.NORTH, "admin"]); x.outbox.length = 0; // a colleague confirms it
    expect((await x.call("POST", "admin/mfa/requests", { userId: casey.id, tenantId: x.NORTH, checks: [...MFA_CHECKS], reason: "Lost or replaced phone", details: "Called back on the number on file", ticket: "SEC-78", named: kit.id }, ravi.cookie)).status).toBe(202);
    expect(x.told(kit.id, /Reset MFA of Casey Morgan/)).toEqual([expect.objectContaining({ link: "/admin/mfa" })]); expect(mails(kit.email)).toHaveLength(1); expect(mails(kit.email)[0].text).not.toContain("Casey");
    expect(x.told(erin.id, /./).filter((n) => /MFA|decision/.test(n.text))).toEqual([]); expect(mails(erin.email)).toEqual([]);
  });
});

describe("the outcome of a platform request", () => {
  const ask = async () => { const r = await x.call("POST", `admin/companies/${await ref()}/suspend`, { reason: "Synthetic reason: account review" }, ravi.cookie); return body<{ id: string }>(r).id; };
  it("reaches its requester with the title, who decided and the reason, once", async () => {
    const id = await ask(); expect((await x.call("POST", `admin/approvals/${id}/reject`, { reason: "The customer paid this morning" }, erin.cookie)).status).toBe(200);
    expect(x.told(ravi.id, /your request/)).toEqual([expect.objectContaining({ link: "/admin/customers/requests", text: expect.stringMatching(/^Erin Hale rejected your request: Suspend company .*\. Reason: The customer paid this morning$/) })]);
    const again = await ask(); expect((await x.call("POST", `admin/approvals/${again}/approve`, { reason: "Checked with the account team" }, erin.cookie)).status).toBe(200);
    expect(x.told(ravi.id, /^Erin Hale approved your request/)).toHaveLength(1);
  });
  it("is told when it ran out, by the sweep or by a late decision, once", async () => {
    await ask(); x.w.clock += 25 * HOUR; await sweepPlatformAll(x.d); await sweepPlatformAll(x.d);
    expect(x.told(ravi.id, /^Your request ran out before anybody decided it: Suspend company/)).toHaveLength(1);
  });
  it("is not told to somebody who is no longer platform staff", async () => {
    const id = await ask(); x.dir.staff.delete(ravi.id); expect((await x.call("POST", `admin/approvals/${id}/reject`, { reason: "The customer paid this morning" }, erin.cookie)).status).toBe(200); expect(x.told(ravi.id, /your request/)).toEqual([]);
  });
  it("is not told for a request they withdrew", async () => {
    const id = await ask(); expect((await x.call("POST", `admin/approvals/${id}/withdraw`, {}, ravi.cookie)).status).toBe(200); expect(x.told(ravi.id, /your request/i)).toEqual([]);
  });
});

describe("a company's decision that Selvara makes", () => {
  it("is announced to the super admins without the person or the address, reminded, and its outcome goes to the requester", async () => {
    const casey = await x.member("casey@northwind.example", "Casey Morgan", [x.NORTH, "admin"]); x.outbox.length = 0;
    const r = await x.call("POST", "team/invitations", { email: "robin@northwind.example", role: "admin" }, casey.cookie); expect(r.body).toMatchObject({ pending: true, assisted: true });
    for (const who of [ravi, erin]) {
      const n = x.told(who.id, /asks Selvara to decide an invitation/); expect(n).toHaveLength(1); expect(n[0]).toMatchObject({ link: "/admin/customers/assisted" }); expect(n[0].tenantId ?? null).toBeNull();
      expect(mails(who.email)).toHaveLength(1); for (const t of [n[0].text, mails(who.email)[0].text]) { expect(t).not.toContain("robin@"); expect(t).not.toContain("Casey"); }
    }
    x.w.clock += 36 * HOUR; expect((await remindWaiting(x.d)).done).toBe(1); expect(mails(erin.email)).toHaveLength(2);
    x.w.clock += 30 * HOUR; await Promise.all([remindWaiting(x.d), remindWaiting(x.d)]); expect(mails(erin.email)).toHaveLength(3);
  });
});

describe("many requests at once", () => {
  it("of one company cost each super admin three emails an hour and ten notices; every request stays in the list", async () => {
    const casey = await x.member("casey@northwind.example", "Casey Morgan", [x.NORTH, "admin"]); x.outbox.length = 0; const n = 14;
    for (let i = 0; i < n; i++) expect((await x.call("POST", "team/invitations", { email: `p${i}@northwind.example`, role: "admin" }, casey.cookie)).status).toBe(202);
    expect(mails(erin.email)).toHaveLength(3); expect(x.told(erin.id, /asks Selvara to decide/)).toHaveLength(10); expect(body<unknown[]>(await x.call("GET", "admin/assisted-requests", {}, erin.cookie))).toHaveLength(n);
    x.w.clock += 36 * HOUR; await remindWaiting(x.d); expect(mails(erin.email)).toHaveLength(6); expect(x.told(erin.id, /^Reminder: /)).toHaveLength(10);
  });
  it("of one colleague cost three emails an hour, and every request a notice", async () => {
    for (const [i, id] of [x.NORTH, x.CONTOSO, x.dir.addCompany("fabrikam", "Fabrikam Test"), x.dir.addCompany("tailspin", "Tailspin Test")].entries()) {
      const code = (await x.d.plat.companies("", x.w.clock)).find((c) => c.id === id)!.ref; expect((await x.call("POST", `admin/companies/${code}/suspend`, { reason: `Synthetic reason: review ${i}` }, ravi.cookie)).status).toBe(202);
    }
    expect(mails(erin.email)).toHaveLength(3); expect(x.told(erin.id, /asks for a decision/)).toHaveLength(4);
  });
});

describe("tellOnce", () => {
  it("is true for one of several callers at once, and never again within the week", async () => {
    expect((await Promise.all([1, 2, 3].map(() => tellOnce(x.d, "r-1:new")))).filter(Boolean)).toHaveLength(1);
    x.w.clock += 26 * HOUR; expect(await tellOnce(x.d, "r-1:new")).toBe(false); expect(await tellOnce(x.d, "r-1:half")).toBe(true);
  });
});
