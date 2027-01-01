import { beforeEach, describe, expect, it } from "vitest";
import { decideApproval } from "@/lib/approvalFlow";
import { approvals } from "@/lib/approvals";
import { endElevation, startElevation } from "@/lib/elevation";
import { ADMIN_AUDIT } from "@/lib/adminAudit";
import { BILLING_CONTACT_DAYS, checksText, confirmationOf, decisionReasonBlock, holdsPhone, type BillingOnRecord, type ConfirmationFacts } from "@/lib/soleAdmin";
import { CUSTOMERS, TENANT_ADMINS } from "@/lib/platform";
import { RECOVERY_REASONS } from "@/lib/passwordRecovery";
import { resetReview, type ResetReview } from "@/lib/resetReview";
import { appStore } from "@/lib/store";
import { requestAdminRecovery, requestReset } from "@/services/mfa";
import { runTick } from "@/server/scheduler";
import { sweepPlatformAll } from "@/server/expiry";
import { body, error, world, type Who } from "./identityHarness";

/* A reset or a password recovery of a company's only admin (owner decision 2026-12-29; SOD_MATRIX section 4): with no other active Company
   Admin to confirm it, a contact on record does. A Process Owner does not count (owner decision 2026-12-30). Synthetic people, companies and records only. */
const DAY = 86_400_000; const NOW = Date.UTC(2027, 0, 15, 8);
const SIGNED = { kind: "signatory", name: "Morgan Ellis", reference: "MSA-2026-0142", recordDate: "2026-03-02", calledOnRecord: true, notThePerson: true };

describe("who may confirm in place of a Company Admin", () => {
  const billing: BillingOnRecord = { name: "Taylor Quinn", email: "accounts@north.example", since: NOW - 90 * DAY, left: false, reference: "Billing account NW-1" };
  const facts = (over: Partial<ConfirmationFacts> = {}): ConfirmationFacts => ({ person: { name: "Robin Vale", email: "robin@north.example" }, staff: ["Drew Hale", "Ravi Shah"], ended: [], billing, now: NOW, ...over });
  const why = (i: Record<string, unknown>, over: Partial<ConfirmationFacts> = {}) => { const c = confirmationOf({ ...SIGNED, ...i } as never, facts(over)); return "error" in c ? c.error : null; };
  it("needs one of the three, a name, a record dated before the request, and both confirmations", () => {
    expect(confirmationOf(SIGNED as never, facts())).toEqual({ kind: "signatory", name: "Morgan Ellis", reference: "MSA-2026-0142", recordDate: "2026-03-02" });
    expect(why({ kind: "colleague" })).toMatch(/Choose the contact on record/); expect(confirmationOf(undefined, facts())).toHaveProperty("error");
    expect(why({ name: "" })).toMatch(/contact's name/); expect(why({ reference: "" })).toMatch(/reference of the agreement/);
    for (const d of ["", "2026-02-31", "last year"]) expect(why({ recordDate: d })).toMatch(/date of that record/);
    for (const d of ["2027-01-15", "2027-02-01"]) expect(why({ recordDate: d })).toMatch(/dated before this request/);
    expect(why({ calledOnRecord: false })).toMatch(/phone number on record/); expect(why({ notThePerson: undefined })).toMatch(/not the person who is locked out/);
  });
  it("is neither the locked-out person nor one of the two people at Selvara", () => {
    expect(why({ name: "Vale, Robin" })).toMatch(/cannot be the person who is locked out/); for (const n of ["Drew Hale", "R. Shah"]) expect(why({ name: n })).toMatch(/two people at Selvara/);
  });
  it("takes the billing contact from the billing account, unless it is the person, left, or may have changed lately", () => {
    expect(confirmationOf({ ...SIGNED, kind: "billing", name: "Somebody Else", reference: "typed" } as never, facts())).toEqual({ kind: "billing", name: "Taylor Quinn", reference: "Billing account NW-1", recordDate: "2026-10-17" });
    const no = (b: Partial<BillingOnRecord> | null) => why({ kind: "billing" }, { billing: b && { ...billing, ...b } });
    expect(no(null)).toMatch(/no billing contact on record/); expect(no({ email: "ROBIN@north.example" })).toMatch(/is the person who is locked out/); expect(no({ name: "R. Vale" })).toMatch(/is the person who is locked out/);
    expect(no({ left: true })).toMatch(/no longer a member/); expect(no({ since: NOW - (BILLING_CONTACT_DAYS - 1) * DAY })).toMatch(/in the last 30 days/); expect(no({ since: NOW - BILLING_CONTACT_DAYS * DAY })).toBeNull();
  });
  it("keeps no phone number", () => {
    for (const x of ["+44 20 7946 0000", "call 0300 555 0100", "555-0100-222", "MSA-1 (tel. +1 202 555 0100)"]) expect(holdsPhone(x), x).toBe(true);
    for (const x of ["MSA-2026-0142", "Order form 12, 2026-03-02", "NOM/2026/000123", "Clause 14.2", "Checked the passport on 28/12/2026", "Agreement of 02.03.2026", "Passport seen 28-12-2026 at 14:30", "Signed 3/2/2026", "PO-4500012345"]) expect(holdsPhone(x), x).toBe(false);
    for (const x of ["4500012345", "555-28-12-2026", "28/12/2026 0300 555 0100", "99/12/2026"]) expect(holdsPhone(x), x).toBe(true);
    expect(why({ reference: "4500012345" })).toMatch(/only of digits needs its prefix, such as PO-4500012345/);
    expect(why({ reference: "Agreement, 0300 555 0100" })).toMatch(/Do not write a phone number/); expect(why({ name: "Morgan +44 20 7946 0000" })).toMatch(/Do not write a phone number/);
  });
  it("the reference and the reason for the decision, which the logs keep, leave the contact's name out", () => {
    expect(why({ reference: "Agreement signed by Morgan Ellis" })).toMatch(/Leave the contact's name out/); expect(why({ reference: "ELLIS, Morgan, clause 14" })).toMatch(/Leave the contact's name out/);
    const p = { confirmation: { kind: "signatory", name: "Morgan Ellis", reference: "MSA-2026-0142", recordDate: "2026-03-02" } };
    expect(decisionReasonBlock(p, "Morgan Ellis did not answer")).toMatch(/Leave the contact's name out/); expect(decisionReasonBlock(p, "Reached on 0300 555 0100")).toMatch(/Do not write a phone number/);
    for (const x of ["The contact did not answer", "Robin Ellis asked again", "Morganellis"]) expect(decisionReasonBlock(p, x), x).toBeNull(); expect(decisionReasonBlock({}, "Morgan Ellis did not answer")).toBeNull(); // a colleague confirmed it: there is no contact
  });
  it("names the record in Selvara's log only, and the contact in none", () => {
    const c = { kind: "signatory", name: "Morgan Ellis", reference: "MSA-2026-0142", recordDate: "2026-03-02" } as const;
    expect(checksText(c)).toMatch(/signatory of the contract, called on the number on record \(record MSA-2026-0142, 2026-03-02\)/); expect(checksText(c, "company")).toMatch(/signatory of the contract, called on the number on record$/);
    for (const x of [checksText(c), checksText(c, "company"), checksText(c, "other")]) expect(x).not.toMatch(/Morgan/); expect(checksText(null)).toBe("identity checks: call-back, sponsor, ID");
  });
});

describe("on the server", () => {
  async function setup() {
    const x = world(); const robin = await x.member("robin@north.example", "Robin Vale", [x.NORTH, "admin"]); const sam = await x.person("sam@north.example", "Sam Lee", [x.CONTOSO, "admin"]);
    const drew = await x.staff("drew@platform.example", "Drew Hale", "support"); const ravi = await x.staff("ravi@platform.example", "Ravi Shah", "super"); x.outbox.length = 0;
    const ask = (over: Record<string, unknown> = {}, by: Who = drew) => x.call("POST", "admin/mfa/requests", { userId: robin.id, tenantId: x.NORTH, named: ravi.id, checks: ["call-back", "contact", "id"], confirmation: SIGNED, reason: "Lost or replaced phone", details: "Checked the identity document", ticket: "SEC-77", ...over }, by.cookie);
    const say = (id: string, how = "approve", by = ravi) => x.call("POST", `admin/approvals/${id}/${how}`, { reason: "Read the request and the checks" }, by.cookie);
    const account = (over: Record<string, unknown> = {}, at = x.w.clock) => x.d.pstore!.tx({ id: null, name: "test", ip: "test" }, at, (t) => t.insert("billing-account", x.NORTH, x.NORTH, { tenantId: x.NORTH, ref: "NW-1", company: "Northwind Test", plan: "Professional", cycle: "Monthly", currency: "USD", country: "US", contact: { name: "Taylor Quinn", email: "accounts@north.example" }, address: "1 Test Street", method: "Invoice and bank transfer", status: "Active", nextPeriod: "2027-02-01", createdBy: "test", at, ...over }));
    const mails = (email: string) => x.outbox.filter((m) => m.to === email).map((m) => m.subject);
    return { ...x, robin, sam, drew, ravi, ask, say, account, mails };
  }
  it("a contact on record confirms the reset of the only admin; the approver reads who, and the logs keep no name", async () => {
    const x = await setup(); expect(error(await x.ask({ checks: ["call-back", "sponsor", "id"], confirmation: undefined }))).toMatch(/no other active Company Admin/);
    expect(error(await x.ask({ checks: ["call-back", "contact"] }))).toMatch(/all three identity checks/); expect(error(await x.ask({ details: "Reached on 0300 555 0100" }))).toMatch(/Do not write a phone number/);
    expect(error(await x.ask({ confirmation: { ...SIGNED, name: "Robin Vale" } }))).toMatch(/cannot be the person/); expect(x.mails(x.robin.email)).toHaveLength(0);
    const r = await x.ask(); expect(r.status).toBe(202); const id = body<{ id: string }>(r).id;
    expect(x.mails(x.robin.email)).toEqual([expect.stringMatching(/asked to reset/i)]); expect(x.outbox.find((m) => m.to === x.robin.email)!.text).toMatch(/has no other active Company Admin, so a contact on record confirmed the request/);
    const row = body<{ id: string; review: ResetReview }[]>(await x.call("GET", "admin/approvals", {}, x.ravi.cookie)).find((a) => a.id === id)!;
    expect(row.review.checks).toHaveLength(3); expect(row.review.contact).toEqual({ who: "Morgan Ellis, signatory of the contract", record: "MSA-2026-0142, dated 2026-03-02" });
    expect((await x.say(id, "approve", x.drew)).status).toBe(403); expect((await x.say(id)).status).toBe(200); expect(await x.auth.mfaEnrolled(x.robin.id)).toBe(false);
    expect(x.log("approval.mfa-reset-admin.requested").at(-1)!.target).toMatch(/signatory of the contract, called on the number on record \(record MSA-2026-0142/);
    const done = x.log("mfa.reset.approved"); expect(done.find((e) => e.tenantId === null)!.target).toMatch(/record MSA-2026-0142/);
    const theirs = done.find((e) => e.tenantId === x.NORTH)!.target; expect(theirs).toMatch(/signatory of the contract/); expect(theirs).not.toMatch(/MSA-2026/);
    expect(x.store.auditLog.some((e) => e.target.includes("Morgan"))).toBe(false); expect(x.mails(x.robin.email)).toHaveLength(2);
  });
  it("the approver, the reminders and whoever asked read notices and emails without the contact's name, also when it is rejected or runs out", async () => {
    const x = await setup(); const id = body<{ id: string }>(await x.ask()).id; const all = (who: Who) => x.told(who.id, /Robin Vale/).map((n) => n.text);
    const no = (reason: string) => x.call("POST", `admin/approvals/${id}/reject`, { reason }, x.ravi.cookie);
    const refused = await no("Morgan Ellis did not answer"); expect(refused.status).toBe(400); expect(error(refused)).toMatch(/Leave the contact's name out/); expect((await no("The contact did not answer")).status).toBe(200);
    expect(all(x.ravi)).toHaveLength(1); expect(all(x.drew)).toEqual([expect.stringMatching(/^Ravi Shah rejected your request: .*The contact did not answer$/)]);
    expect((await x.ask()).status).toBe(202); x.w.clock += 13 * 3_600_000; await runTick(x.d, ["platform-decision-reminders"]); expect(all(x.ravi)).toHaveLength(3); // asked, and at half its time
    x.w.clock += 12 * 3_600_000; await sweepPlatformAll(x.d); expect(all(x.drew)).toEqual([expect.anything(), expect.stringMatching(/ran out before anybody decided it/)]);
    expect(JSON.stringify([x.store.notices, x.outbox, x.store.auditLog.map((e) => e.target)])).not.toMatch(/Morgan|Ellis/);
  });
  it("is refused while the company has another active Company Admin; a suspended one does not count", async () => {
    const x = await setup(); const casey = await x.person("casey@north.example", "Casey Moss", [x.NORTH, "admin"]);
    expect(error(await x.ask())).toMatch(/has another active Company Admin/); const m = x.dir.memberships.find((y) => y.userId === casey && y.tenantId === x.NORTH)!;
    expect(body<{ admins: { userId: string; sponsor: boolean }[] }>(await x.call("GET", "admin/mfa", {}, x.drew.cookie)).admins.find((a) => a.userId === x.robin.id)!.sponsor).toBe(true);
    m.status = "Suspended"; expect(body<{ admins: { userId: string; sponsor: boolean }[] }>(await x.call("GET", "admin/mfa", {}, x.drew.cookie)).admins.find((a) => a.userId === x.robin.id)!.sponsor).toBe(false);
    const id = body<{ id: string }>(await x.ask()).id; m.status = "Active";
    const late = await x.say(id); expect(late.status).toBe(409); expect(error(late)).toMatch(/another active Company Admin now.*Reject this request/); expect(await x.auth.mfaEnrolled(x.robin.id)).toBe(true); expect((await x.say(id, "reject")).status).toBe(200);
    const usual = await x.ask({ checks: ["call-back", "sponsor", "id"], confirmation: undefined }); expect(usual.status).toBe(202); expect(x.mails(x.robin.email)).toHaveLength(1); // told by email only when nobody else in the company is
  });
  it("a Process Owner does not count as that colleague: when it is asked for, and for a request that is already waiting", async () => {
    const usual = { checks: ["call-back", "sponsor", "id"], confirmation: undefined };
    for (const over of [{}, { recovery: true, reason: RECOVERY_REASONS[0] }]) {
      const x = await setup(); const [userId, tenantId] = "recovery" in over ? [x.sam, x.CONTOSO] : [x.robin.id, x.NORTH]; await x.person("casey@north.example", "Casey Moss", [tenantId, "owner"]);
      expect(body<{ admins: { userId: string; sponsor: boolean }[] }>(await x.call("GET", "admin/mfa", {}, x.drew.cookie)).admins.find((a) => a.userId === userId)!.sponsor).toBe(false);
      expect(error(await x.ask({ ...usual, ...over, userId, tenantId }))).toMatch(/no other active Company Admin.*contact on record/);
      const kai = await x.person("kai@north.example", "Kai Doyle", [tenantId, "admin"]); const id = body<{ id: string }>(await x.ask({ ...usual, ...over, userId, tenantId })).id;
      const row = body<{ id: string; review: ResetReview }[]>(await x.call("GET", "admin/approvals", {}, x.ravi.cookie)).find((a) => a.id === id)!; expect(row.review.checks[1]).toBe("Another active Company Admin confirmed the request");
      x.dir.memberships.find((m) => m.userId === kai && m.tenantId === tenantId)!.role = "owner"; // only Process Owners are left beside the person
      const late = await x.say(id); expect(late.status).toBe(409); expect(error(late)).toMatch(/no other active Company Admin now.*Process Owner cannot confirm.*contact on record.*Reject this request/); expect((await x.say(id, "reject")).status).toBe(200);
      expect((await x.ask({ ...over, userId, tenantId })).status).toBe(202); // a contact on record confirms it, beside a Process Owner
    }
  });
  it("a request that does not say it was a Company Admin asks the approver to check", () => {
    const p = { userId: "u", tenantId: "t", checks: ["call-back", "sponsor", "id"] }; expect(resetReview(p).checks[1]).toMatch(/admin or owner of the company confirmed.*Check with the requester that it was a Company Admin/);
    expect(resetReview({ personId: "u", checks: [true, true, true] }).checks[1]).toBe("The person's manager or sponsor confirmed the request"); // a company's own request about a member
  });
  it("a colleague's word counts only while the company has another active Company Admin: checked again at the decision", async () => {
    const x = await setup(); const usual = { checks: ["call-back", "sponsor", "id"], confirmation: undefined }; const late = async (over: Record<string, unknown>, userId: string, tenantId: string) => {
      const casey = await x.person(over.recovery ? "casey.moss@north.example" : "casey@north.example", "Casey Moss", [tenantId, "admin"]); const r = await x.ask({ ...usual, userId, tenantId, ...over }); expect(r.status, error(r)).toBe(202);
      const m = x.dir.memberships.find((y) => y.userId === casey)!; m.status = "Suspended"; const no = await x.say(body<{ id: string }>(r).id); m.status = "Active"; return { no, id: body<{ id: string }>(r).id };
    };
    const reset = await late({}, x.robin.id, x.NORTH); expect(reset.no.status).toBe(409); expect(error(reset.no)).toMatch(/no other active Company Admin now.*contact on record.*Reject this request/); expect(await x.auth.mfaEnrolled(x.robin.id)).toBe(true);
    const back = await late({ recovery: true, reason: RECOVERY_REASONS[0] }, x.sam, x.CONTOSO); expect(back.no.status).toBe(409); expect(error(back.no)).toMatch(/no other active Company Admin now/); expect(x.mails("sam@north.example")).toHaveLength(0);
    expect((await x.say(reset.id)).status).toBe(200); expect(await x.auth.mfaEnrolled(x.robin.id)).toBe(false); // the colleague is active again
  });
  it("applies to a password recovery too, and the person is told when it is asked for", async () => {
    const x = await setup(); const over = { recovery: true, userId: x.sam, tenantId: x.CONTOSO, reason: RECOVERY_REASONS[0] };
    expect(error(await x.ask({ ...over, checks: ["call-back", "sponsor", "id"], confirmation: undefined }))).toMatch(/no other active Company Admin/);
    const r = await x.ask({ ...over, confirmation: { ...SIGNED, kind: "nominated" } }); expect(r.status).toBe(202); expect(x.mails("sam@north.example")).toEqual([expect.stringMatching(/asked to restore/i)]);
    expect((await x.say(body<{ id: string }>(r).id)).status).toBe(200); expect(x.log("password.recovery.approved").find((e) => e.tenantId === x.CONTOSO)!.target).toMatch(/contact the company officially nominated/); expect(x.mails("sam@north.example")).toHaveLength(2);
  });
  it("is refused for somebody whose access to the company is suspended or ended, when asked for and at the decision", async () => {
    const x = await setup(); const morgan = await x.person("morgan@north.example", "Morgan Ellis", [x.NORTH, "employee"]); const m = x.dir.memberships.find((y) => y.userId === morgan)!;
    const id = body<{ id: string }>(await x.ask()).id; m.status = "Suspended";
    const late = await x.say(id); expect(late.status).toBe(409); expect(error(late)).toMatch(/access to the company is suspended or ended.*Reject this request/); expect((await x.say(id, "reject")).status).toBe(200);
    expect(error(await x.ask())).toMatch(/access to the company is suspended or ended/); expect(error(await x.ask({ confirmation: { ...SIGNED, kind: "nominated", name: "ELLIS, Morgan" } }))).toMatch(/suspended or ended/);
    m.status = "Removed"; m.decidedAt = x.w.clock; expect(error(await x.ask())).toMatch(/suspended or ended/);
    m.status = "Active"; expect((await x.ask()).status).toBe(202);
  });
  it("is refused for a suspended billing contact, whatever name the billing account has", async () => {
    const x = await setup(); await x.account({ contactAt: x.w.clock - 90 * DAY }); const taylor = await x.person("accounts@north.example", "T. Q. Accounts", [x.NORTH, "billing"]); const m = x.dir.memberships.find((y) => y.userId === taylor)!;
    const billing = { confirmation: { kind: "billing", calledOnRecord: true, notThePerson: true } }; const id = body<{ id: string }>(await x.ask(billing)).id; m.status = "Suspended";
    expect(error(await x.say(id))).toMatch(/billing contact.*suspended.*Reject this request/); expect((await x.say(id, "reject")).status).toBe(200); expect(error(await x.ask(billing))).toMatch(/billing contact.*suspended/);
    expect(body<{ why: string | null }>(await x.call("GET", `admin/mfa/contact/${x.NORTH}/${x.robin.id}`, {}, x.drew.cookie)).why).toMatch(/suspended/);
  });
  it("a change of the billing contact is in both logs, without the name", async () => {
    const x = await setup(); await x.account(); const root = await x.staff("sky@platform.example", "Sky Nolan", "super");
    const save = (over: Record<string, unknown>) => x.call("POST", "admin/billing/accounts", { tenantId: x.NORTH, plan: "Professional", cycle: "Monthly", currency: "USD", country: "US", contactName: "Taylor Quinn", contactEmail: "accounts@north.example", address: "1 Test Street", method: "Invoice and bank transfer", reason: "The company asked for it", ticket: "FIN-1201", ...over }, root.cookie);
    expect((await save({})).status).toBe(200); expect(x.log("billing.account.updated").some((e) => /billing contact changed/.test(e.target))).toBe(false);
    expect((await save({ contactName: "Alex Winter" })).status).toBe(200); const rows = x.log("billing.account.updated").filter((e) => /billing contact changed/.test(e.target));
    expect(new Set(rows.map((e) => e.tenantId))).toEqual(new Set([null, x.NORTH])); expect(JSON.stringify(rows)).not.toMatch(/Winter/);
  });
  it("another company the person works in reads nothing about this one's admins or contact", async () => {
    const x = await setup(); x.dir.addMember(x.CONTOSO, x.robin.id, "admin"); const id = body<{ id: string }>(await x.ask()).id; expect((await x.say(id)).status).toBe(200);
    const done = x.log("mfa.reset.approved"); expect(done.find((e) => e.tenantId === x.NORTH)!.target).toMatch(/with no other admin the signatory/);
    const other = done.find((e) => e.tenantId === x.CONTOSO)!.target; expect(other).toMatch(/identity checks: call-back, ID, a contact on record/); expect(other).not.toMatch(/signatory|no other admin|Northwind/);
  });
  it("offers the billing contact on record only when it was not changed lately, and checks it again at the decision", async () => {
    const x = await setup(); const ways = async () => body<{ billing: { name: string } | null; why: string | null }>(await x.call("GET", `admin/mfa/contact/${x.NORTH}/${x.robin.id}`, {}, x.drew.cookie));
    const billing = { confirmation: { kind: "billing", calledOnRecord: true, notThePerson: true } };
    expect((await ways()).why).toMatch(/no billing contact/); expect(error(await x.ask(billing))).toMatch(/no billing contact/);
    await x.account(); expect((await ways()).why).toMatch(/last 30 days/); expect(error(await x.ask(billing))).toMatch(/last 30 days/);
    x.w.clock += 31 * DAY; const drew = { ...x.drew, cookie: await x.signIn(x.drew.email) };
    expect(body(await x.call("GET", `admin/mfa/contact/${x.NORTH}/${x.robin.id}`, {}, drew.cookie))).toMatchObject({ billing: { name: "Taylor Quinn" }, why: null });
    const r = await x.ask(billing, drew); expect(r.status).toBe(202); expect(x.log("approval.mfa-reset-admin.requested").at(-1)!.target).toMatch(/billing contact, called on the number on record \(record Billing account NW-1/);
    const rec = x.d.pstore as unknown as { rows: Map<string, { kind: string; data: { contact: unknown; contactAt?: number } }> }; const acc = [...rec.rows.values()].find((y) => y.kind === "billing-account")!;
    acc.data = { ...acc.data, contact: { name: "Alex Winter", email: "alex@north.example" }, contactAt: x.w.clock };
    const p = await x.d.plat.approval("", body<{ id: string }>(r).id); const { group8Check } = await import("@/server/admin8"); expect((await group8Check(x.d, p!, x.ravi.id)).block).toMatch(/billing contact was changed.*Reject this request/);
  });
});

describe("in the demonstration", () => {
  const f = { checks: { callback: true, sponsor: false, idCheck: true }, reasonText: "Checked the identity document", ticket: "SEC-9", approver: "Dana Whitfield", confirmation: SIGNED as never };
  const only = () => TENANT_ADMINS.find((a) => a.id === "TA-06")!; const last = () => approvals.get().list[0];
  beforeEach(() => { approvals.set({ list: [] }); appStore.set({ role: "support" }); for (const a of TENANT_ADMINS) if (a.mfa === "Reset pending") a.mfa = "Enrolled"; });
  it("the only admin needs a contact on record, and an admin with a colleague does not", async () => {
    const reason = "Lost authenticator device"; const usual = { ...f, checks: { ...f.checks, sponsor: true }, confirmation: undefined };
    await expect(requestReset({ ...usual, reason, adminId: only().id })).rejects.toThrow(/no other active Company Admin/);
    await expect(requestReset({ ...f, reason, adminId: "TA-02" })).rejects.toThrow(/has another active Company Admin/);
    expect(TENANT_ADMINS.filter((a) => a.custId === "cust-101").map((a) => a.role)).toEqual(["Company Admin", "Owner"]); await expect(requestReset({ ...usual, reason, adminId: "TA-01" })).rejects.toThrow(/no other active Company Admin/); // a Process Owner does not count
    await expect(requestReset({ ...f, reason, adminId: only().id, confirmation: { ...SIGNED, kind: "billing" } as never })).rejects.toThrow(/is the person who is locked out/); expect(CUSTOMERS[only().custId].contact.name).toBe(only().name);
    await requestReset({ ...f, reason, adminId: only().id }); const review = resetReview(last().payload, last().ticket); expect(review.checks).toHaveLength(3); expect(review.contact?.who).toMatch(/^Morgan Ellis/);
    const rows = JSON.stringify(ADMIN_AUDIT.filter((x) => x.action === "mfa.reset.requested")); expect(rows).toMatch(/signatory of the contract/); expect(rows).not.toMatch(/Morgan/);
    TENANT_ADMINS.push({ ...only(), id: "TA-99", name: "Casey Moss", email: "casey@liffey.example" }); // a colleague became an admin meanwhile
    try { appStore.set({ role: "super" }); expect(startElevation("super", "Reset asked for by a customer", 15, "OPS-77")).toMatchObject({ ok: true }); expect(() => decideApproval(last().id, false, "Morgan Ellis did not answer")).toThrow(/Leave the contact's name out/); expect(() => decideApproval(last().id, true, "Read the request and the checks")).toThrow(/another active Company Admin now/); } finally { TENANT_ADMINS.pop(); endElevation("ended"); }
  });
  it("a colleague's word no longer counts once the company has no other admin", async () => {
    const a = TENANT_ADMINS.find((y) => y.id === "TA-04")!; TENANT_ADMINS.push({ ...a, id: "TA-99", name: "Casey Moss", email: "casey@liffey.example" }); let there = true; const leave = () => { if (there) TENANT_ADMINS.pop(); there = false; };
    try {
      await requestReset({ ...f, checks: { ...f.checks, sponsor: true }, confirmation: undefined, reason: "Lost authenticator device", adminId: a.id }); leave();
      appStore.set({ role: "super" }); expect(startElevation("super", "Reset asked for by a customer", 15, "OPS-77")).toMatchObject({ ok: true }); expect(() => decideApproval(last().id, true, "Read the request and the checks")).toThrow(/no other active Company Admin now/);
    } finally { leave(); endElevation("ended"); }
  });
  it("so does a password recovery", async () => {
    const a = TENANT_ADMINS.find((x) => x.id === "TA-05")!; const reason = RECOVERY_REASONS[0];
    await expect(requestAdminRecovery({ ...f, reason, adminId: a.id, checks: { ...f.checks, sponsor: true }, confirmation: undefined })).rejects.toThrow(/no other active Company Admin/);
    await requestAdminRecovery({ ...f, reason, adminId: a.id }); expect(resetReview(last().payload).contact?.record).toBe("MSA-2026-0142, dated 2026-03-02");
  });
});
