/* What a visitor reads about time and place on a company's Trust Center: an update carries the day the document was published, the end of
   their access is shown and emailed, and an email links to the public page only while that page is on. */
import { beforeEach, describe, expect, it } from "vitest";
import { DATA } from "@/lib/data";
import { appStore } from "@/lib/store";
import { decideApproval } from "@/lib/approvalKit";
import { TRUST, viewersOf } from "@/lib/trustData";
import { recentUpdates } from "@/lib/trustSections";
import { approveRequest, publicUpdates, toggleVisibility } from "@/features/trust/services/trust";
import { TrustCompany, REASON, WHO } from "./trustFixture";
import { body } from "./companyFixture";

const DAY = 86_400_000; const dayOf = (ms: number) => new Date(ms).toISOString().slice(0, 10);
type Dated = { updates?: { at: string; title: string }[]; visitor: { account: { access: string[]; until?: string } | null } | null };
let c: TrustCompany;
beforeEach(async () => { c = await TrustCompany.start(); });
const page = async (cookie = "") => body<Dated>(await c.visitor("GET", "", {}, cookie));
/** A later day: sessions have ended, so the two people sign in again. */
const later = async (days: number) => { c.clock += days * DAY; c.jordan.cookie = await c.login(c.jordan.email); c.casey.cookie = await c.login(c.casey.email); };

describe("the date of an update", () => {
  it("is the day the document was published, and the newest publication comes first", async () => {
    await c.pageOn(); const old = await c.doc("Older summary"); await later(10); const recent = await c.doc("Bridge letter"); await c.makePublic(recent); await later(5); await c.makePublic(old);
    expect((await page()).updates).toEqual([{ at: dayOf(c.clock), title: "Older summary published" }, { at: dayOf(c.clock - 5 * DAY), title: "Bridge letter published" }]);
  });
  it("a document made private leaves the list, and a new publication gives a new day; so does a new file", async () => {
    await c.pageOn(); const id = await c.doc("Bridge letter"); await c.makePublic(id); const first = dayOf(c.clock);
    await c.ok("POST", `ws/trust/resources/${id}/visibility`, {}, c.jordan); expect((await page()).updates).toEqual([]);
    const at = async () => (await c.ws.tx({ id: "", name: "t", role: "admin", tenantId: c.id, ip: "x" }, c.clock, (t) => t.get<{ publishedAt?: string }>("trust-resource", id)))!.data.publishedAt;
    expect(await at()).toBeUndefined(); await later(3); await c.makePublic(id); expect((await page()).updates![0].at).toBe(dayOf(c.clock)); expect(dayOf(c.clock)).not.toBe(first);
    expect((await c.attach(id)).status).toBe(200); expect(await at()).toBeUndefined();
  });
  it("a public document without a recorded publication day says when it was added, and claims no publication day", () => {
    const docs = [{ name: "Old", access: "Public", at: "2026-01-05" }, { name: "New", access: "Public", at: "2026-01-02", publishedAt: "2026-02-01T10:00:00.000Z" }, { name: "Private", access: "On request, NDA", at: "2026-03-01" }];
    expect(recentUpdates(docs)).toEqual([{ at: "2026-02-01", title: "New published" }, { at: "2026-01-05", title: "Old added" }]);
    expect(recentUpdates(Array.from({ length: 8 }, (_, i) => ({ name: `D${i}`, access: "Public", publishedAt: `2026-02-01T10:00:0${i}.000Z` }))).map((x) => x.title)).toEqual(["D7 published", "D6 published", "D5 published", "D4 published", "D3 published"]);
  });
  it("the demonstration lists a publication first, on the day it was approved", async () => {
    appStore.set({ role: "admin" }); const i = DATA.trust.findIndex((t) => t.access !== "Public" && !t.needsFile); const name = DATA.trust[i].name; DATA.trust[i].editedBy = "Someone Else"; const before = publicUpdates();
    await toggleVisibility(i); appStore.set({ role: "owner" });
    decideApproval(DATA.trust[i].publishPending, "approve", "Checked and agreed with the team"); expect(DATA.trust[i].access).toBe("Public"); expect(publicUpdates()[0].title).toBe(`${name} published`); expect(publicUpdates()).toHaveLength(Math.min(5, before.length + 1));
    await toggleVisibility(i); expect(publicUpdates()).toEqual(before); appStore.set({ role: "admin" });
  });
});

describe("when a visitor's access ends", () => {
  it("the day is in the approval email and in what the page and the workspace show, and goes when the access does", async () => {
    await c.pageOn(); const soc = await c.doc("SOC 2 report"); const ana = await c.granted("ana@customer.example", [soc]);
    const until = dayOf(c.clock + 90 * DAY); expect((await page(ana)).visitor!.account).toMatchObject({ until, access: ["SOC 2 report"] });
    expect(c.mails("ana@customer.example", /SOC 2/)[0].text).toContain(`Your access ends on ${until}.`);
    const val = await c.member("Val", "viewer"); await c.ok("POST", "ws/trust/access-requests", { reason: "Vendor due diligence" }, val); await c.grantNewest([soc]);
    const mine = async () => (await c.ok<{ public: { account: { until?: string } } }>("GET", "ws/data/trust", {}, val)).public.account; expect((await mine()).until).toBe(until);
    c.clock += 91 * DAY; val.cookie = await c.login(val.email); expect((await mine()).until).toBeUndefined();
  });
  it("the demonstration records the day with the approval", async () => {
    appStore.set({ role: "admin" }); const r = TRUST.requests[0]; const doc = DATA.trust.findIndex((t) => t.access !== "Public"); await approveRequest(r.id, [doc]);
    expect(TRUST.accounts.flatMap(viewersOf).find((p) => p.email === r.who)!.until).toBe(dayOf(Date.now() + 90 * DAY));
  });
});

describe("a decision while the public page is off", () => {
  it("is emailed without a link and asks for nothing on the page, approved or declined", async () => {
    await c.pageOn(); const soc = await c.doc("SOC 2 report"); const ids: string[] = [];
    for (const who of ["ana@customer.example", "ben@other.example"]) { const v = await c.visit(who); await c.visitor("POST", "requests", { reason: "Vendor due diligence", ...WHO }, v); ids.push((await c.data()).requests[0].id); }
    await c.ok("POST", "ws/trust/public-page", { enabled: false }, c.jordan);
    await c.ok("POST", `ws/trust/requests/${ids[0]}/approve`, { resourceIds: [soc] }, c.casey); await c.ok("POST", `ws/trust/requests/${ids[1]}/deny`, { note: REASON }, c.casey);
    const [yes, no] = [c.mails("ana@customer.example", /SOC 2/)[0], c.mails("ben@other.example", /under NDA/)[0]];
    for (const m of [yes, no]) expect(`${m.text}${m.html}`).not.toMatch(/\/trust\/|Open the Trust Center|Confirm your email/);
    expect(yes.text).toContain("The page with the documents is not open now. Ask your contact at the company when it opens again."); expect(no.text).toContain("declined your request");
  });
});
