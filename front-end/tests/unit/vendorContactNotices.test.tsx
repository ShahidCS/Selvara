import { cancelledEffect } from "@/lib/vendorPolicy";
import { describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { ChangeContact, SendQuestionnaire } from "@/features/vendors/PortalQuestionnaire";
import { addFinding, reassess } from "@/features/vendors/services/vendors";
import { vInitAll } from "@/features/vendors/lib/vendors";
import { LayerProvider } from "@/components/shell/LayerProvider";
import { DATA } from "@/lib/data";
import { demoNoticesFor } from "@/lib/demoNotices";
import { ROLES } from "@/lib/rbac";
import { appStore } from "@/lib/store";
import { answerDayChoices, answerDaysInput } from "@/lib/vendorPolicy";
import { vendorManagersTold } from "@/lib/vendorNotices";
import { body } from "./companyFixture";
import { LEAD, VendorCompany } from "./vendorFixture";

vi.mock("next/router", () => ({ useRouter: () => ({ events: { on: () => undefined, off: () => undefined }, asPath: "/ws/questionnaires", pathname: "/", push: async () => true }) }));

/* What a vendor's contact is told (when the link ends, a cancelled questionnaire, another contact), the answer date within the link's
   lifetime, and who in the company is told of a finding or a reassessment. Synthetic people, companies and addresses only. */
type Qs = { linkDays?: number; questionnaires: { id: string; status: string; portal: { due: string; expiresAt: number } }[] };
const NEW = "second@vendor.example"; const HELP = "helper@vendor.example";
const isoDay = (ms: number) => new Date(ms).toISOString().slice(0, 10);
const mails = (c: VendorCompany, to: string) => c.sent.filter((m) => m.to === to);
const last = (c: VendorCompany, to: string) => mails(c, to).at(-1)!;

describe("when a vendor's questionnaire link ends", () => {
  it("is in the invitation, the colleague's and the clarification email, and in the portal", async () => {
    const c = await VendorCompany.start(); const end = () => c.seen().then((q) => isoDay((q.portal as unknown as { expiresAt: number }).expiresAt));
    expect(last(c, LEAD).text).toContain(`The link works until ${await end()}`);
    const s = await c.signIn(); expect((await c.view(s)).expiresAt).toBeGreaterThan(c.d.now());
    expect((await c.portal("POST", "collaborators", { email: HELP }, s)).status).toBe(200); expect(last(c, HELP).text).toContain(`The link works until ${await end()}`);
    await c.answer(s, "N", "Not in place"); expect((await c.submit(s)).status).toBe(200);
    const q1 = (await c.view(s)).questions[0].id; await c.ok("POST", `ws/vendor-questionnaires/${c.qid}/reopen`, { note: "Please explain this answer", questions: [q1] }, c.jordan);
    expect(last(c, LEAD).text).toContain(`The link works until ${await end()}`);
  });
  it("the answer date is never after it: 30 days at most as standard, and the company's shorter lifetime when it set one", async () => {
    const c = await VendorCompany.start(); const add = async (name: string) => (await c.ok<{ id: string }>("POST", "ws/vendors", { name, cat: "Cloud", tier: "Low", data: false }, c.jordan)).id;
    const v = await add("Second Vendor Ltd"); const send = (dueDays?: number) => c.call("POST", `ws/vendors/${v}/questionnaire/email`, { email: LEAD, ...(dueDays === undefined ? {} : { dueDays }) }, c.jordan);
    const late = await send(45); expect(late.status).toBe(400); expect(body<{ error: string }>(late).error).toBe("Choose an answer date 3 to 30 days ahead: the link in the email works for 30 days.");
    expect((await send(30)).status).toBe(200); const d = await c.ok<Qs>("GET", "ws/data/vendors", {}, c.jordan); expect(d.linkDays).toBe(30);
    for (const q of d.questionnaires) expect(q.portal.due <= isoDay(q.portal.expiresAt)).toBe(true);
  });
  it("a new link brings a later answer date forward to its last day, and says so in the audit log", async () => {
    const c = await VendorCompany.start(); const me = { id: c.jordan.id, name: "Jordan Avery", role: "admin", tenantId: c.id, ip: "" };
    await c.d.ws.tx(me, c.d.now(), async (t) => { const x = (await t.get<{ portal: { due: string } }>("vendor-questionnaire", c.qid))!; x.data.portal.due = isoDay(c.d.now() + 45 * 86_400_000); await t.update("vendor-questionnaire", c.qid, x.data, x.version); });
    await c.ok("POST", `ws/vendor-questionnaires/${c.qid}/link`, {}, c.jordan); const { portal: p } = (await c.seen()) as unknown as Qs["questionnaires"][0];
    expect(p.due).toBe(isoDay(p.expiresAt)); expect(c.logged("vendor.portal.link_sent").at(-1)!.target).toContain(`the answer date is now ${p.due}`);
  });
  it("offers only the dates the link lasts for, and the usual one unless the link is shorter", () => {
    expect(answerDayChoices(30)).toEqual([7, 14, 21, 30]); expect(answerDayChoices(14)).toEqual([7, 14]); expect(answerDayChoices(10)).toEqual([7, 10]);
    expect(answerDaysInput(undefined, 30)).toEqual({ days: 14 }); expect(answerDaysInput(undefined, 7)).toEqual({ days: 7 }); expect(answerDaysInput(21, 14)).toHaveProperty("error"); expect(answerDaysInput(2, 14)).toHaveProperty("error"); expect(answerDaysInput("x", 14)).toHaveProperty("error");
  });
});

describe("a contact whose questionnaire was cancelled or given to someone else", () => {
  it("cancelled: the contact and the colleagues helping are emailed once, without the reason or a link", async () => {
    const c = await VendorCompany.start(); const s = await c.signIn(); await c.portal("POST", "collaborators", { email: HELP }, s); const n = c.sent.length;
    await c.ok("POST", `ws/vendor-questionnaires/${c.qid}/cancel`, { reason: "We chose another supplier" }, c.jordan); const out = c.sent.slice(n);
    expect(out.map((m) => m.to).sort()).toEqual([LEAD, HELP].sort());
    for (const m of out) { expect(m.subject).toContain("cancelled"); expect(m.text).toContain("no longer works"); expect(m.text).not.toMatch(/another supplier|vendor-portal|#t=|Jordan/); }
    expect((await c.call("POST", `ws/vendor-questionnaires/${c.qid}/cancel`, { reason: "We chose another supplier" }, c.jordan)).status).toBe(400); expect(c.sent.length).toBe(n + 2);
  });
  it("another contact: the earlier one and their colleagues are told, never who it is; a colleague who becomes the contact gets only the new link", async () => {
    const c = await VendorCompany.start(); const s = await c.signIn(); await c.portal("POST", "collaborators", { email: HELP }, s); let n = c.sent.length;
    await c.ok("POST", `ws/vendor-questionnaires/${c.qid}/contact`, { email: HELP }, c.jordan); let out = c.sent.slice(n);
    expect(out.filter((m) => m.to === HELP)).toHaveLength(1); expect(out.find((m) => m.to === HELP)!.text).toContain("#t=");
    const told = out.filter((m) => m.to === LEAD); expect(told).toHaveLength(1); expect(told[0].text).toContain("another contact"); expect(told[0].text).not.toMatch(/helper|#t=|Jordan/);
    n = c.sent.length; await c.ok("POST", `ws/vendor-questionnaires/${c.qid}/contact`, { email: NEW }, c.jordan); out = c.sent.slice(n); expect(out.map((m) => m.to).sort()).toEqual([HELP, NEW].sort());
  });
  it("the new contact gets their link first, and a problem with the earlier contact's email never stops the change", async () => {
    const c = await VendorCompany.start(); const n = c.sent.length; const hit = c.d.store.hit.bind(c.d.store); let mail = 0;
    c.d.store.hit = async (b, k, w) => { if (b === "mail-rate" && ++mail === 2) throw new Error("not reachable"); return hit(b, k, w); };
    await c.ok("POST", `ws/vendor-questionnaires/${c.qid}/contact`, { email: NEW }, c.jordan); expect(c.sent.slice(n).map((m) => m.to)).toEqual([NEW]);
  });
});

describe("a finding or a reassessment is told to whoever manages the vendor", () => {
  const setup = async () => {
    const c = await VendorCompany.start("High"); const casey = await c.member("Casey", "owner", "Morgan"); const ana = await c.member("Ana", "analyst", "Lee"); return { c, casey, ana, path: `ws/vendors/${c.vendorId}` };
  };
  it("the person who added it, once, with the vendor's page; a Medium finding is not announced", async () => {
    const { c, casey, ana, path } = await setup();
    await c.ok("POST", `${path}/findings`, { title: "No access reviews", sev: "Medium" }, ana); expect((await c.told(c.jordan)).filter((t) => /finding/.test(t))).toEqual([]);
    await c.ok("POST", `${path}/findings`, { title: "Backups are not tested", sev: "High" }, ana); await c.ok("POST", `${path}/reassessments`, { score: "55", outcome: "Approved with conditions", by: "" }, ana);
    const said = (await c.told(c.jordan)).filter((t) => /finding|reassessment/.test(t)); expect(said).toHaveLength(2); expect(said.join(" ")).toContain("a High finding for the vendor Example Vendor Ltd: Backups are not tested"); expect(said.join(" ")).toContain("score 55, Approved with conditions");
    expect((await c.told(casey)).filter((t) => /finding|reassessment/.test(t))).toEqual([]); expect((await c.told(ana)).filter((t) => /finding|reassessment/.test(t))).toEqual([]);
  });
  it("never the person who recorded it, and every manager when nobody is on record", async () => {
    const { c, path } = await setup(); await c.ok("POST", `${path}/findings`, { title: "Backups are not tested", sev: "High" }, c.jordan); expect((await c.told(c.jordan)).filter((t) => /finding/.test(t))).toEqual([]);
    expect(vendorManagersTold(undefined, ["a", "b"], "a")).toEqual(["b"]); expect(vendorManagersTold("gone", ["a", "b"], "x")).toEqual(["a", "b"]); expect(vendorManagersTold("a", ["a", "b"], "x")).toEqual(["a"]); expect(vendorManagersTold("a", ["a", "b"], "a")).toEqual([]);
  });
});

describe("sending to the vendor's contact while no member has the Vendor role", () => {
  it("the company is told to send it by email, or to have email set up first", async () => {
    const c = await VendorCompany.start(); const v = (await c.ok<{ id: string }>("POST", "ws/vendors", { name: "Second Vendor Ltd", cat: "Cloud", tier: "Low", data: false }, c.jordan)).id;
    const member = () => c.call("POST", `ws/vendors/${v}/questionnaire`, { contactId: "" }, c.jordan);
    expect(body<{ error: string }>(await member()).error).toBe("Send the questionnaire by email to the vendor's contact."); c.d.mail = null;
    const first = "Email is not set up for this platform yet, so the questionnaire cannot go to the vendor's contact. Ask the platform team to set it up first.";
    expect(body<{ error: string }>(await member()).error).toBe(first); expect(body<{ error: string }>(await c.call("POST", `ws/vendors/${v}/questionnaire/email`, { email: LEAD }, c.jordan)).error).toBe(first);
  });
});

describe("the demonstration follows the same rules", () => {
  it("a High finding and a reassessment are told to who added the vendor, or to everyone who manages vendors", async () => {
    const said = (p: string) => demoNoticesFor(p).filter((n) => /finding for the vendor|reassessment of the vendor/.test(n.text)).map((n) => n.path); const [admin, owner, analyst] = ["admin", "owner", "analyst"].map((r) => ROLES.find((x) => x.id === r)!.person);
    vInitAll(); const v = DATA.vendors[0] as { id: string; addedBy?: string }; delete v.addedBy; appStore.set({ role: "analyst" });
    await addFinding(v.id, { title: "No access reviews", sev: "Medium" }); expect(said(admin)).toEqual([]);
    await addFinding(v.id, { title: "Backups are not tested", sev: "High" }); expect([said(admin), said(owner), said(analyst)]).toEqual([[`/ws/vendors/${v.id}`], [`/ws/vendors/${v.id}`], []]);
    v.addedBy = owner; await reassess(v.id, { score: "70", outcome: "Approved, continue", by: "" }); expect([said(admin).length, said(owner).length]).toEqual([1, 2]);
  });
});

describe("what the company's screens offer", () => {
  const html = (x: React.ReactElement) => renderToStaticMarkup(<LayerProvider>{x}</LayerProvider>); const none = { vendorId: "V-1", close: () => undefined };
  it("without a member who has the Vendor role: only email, with answer dates the link lasts for; without email, what to do first", () => {
    const mail = html(<SendQuestionnaire {...none} mail linkDays={14} contacts={[]} />); expect(mail).toContain("Contact&#x27;s work email"); expect(mail).not.toMatch(/Vendor role|21 days|30 days/); expect(mail).toContain("The link works for 14 days.");
    const off = html(<SendQuestionnaire {...none} mail={false} linkDays={14} contacts={[]} />); expect(off).toContain("Email is not set up yet"); expect(off).toContain("Ask the platform team to set it up first."); expect(off).not.toContain("Vendor role");
    expect(html(<SendQuestionnaire {...none} mail linkDays={30} contacts={[{ id: "u1", name: "Robin Vale" }]} />)).toContain("A member with the Vendor role");
  });
  it("cancelling says that the contact is told by email only while email is set up", () => {
    expect(cancelledEffect(true, true)).toBe("Its link stops working at once, and the contact is told by email without the reason.");
    expect(cancelledEffect(true, false)).toBe("Its link stops working at once. Email is not set up, so tell the contact yourself.");
    expect(cancelledEffect(false, true)).toBe("The contact no longer sees it.");
  });
  it("changing a member contact when there is no other: cancel it and send it by email", () => {
    const q = { id: "VQ-1", vendor: "Example Vendor Ltd", contact: "Robin Vale", contactId: "u1" } as never;
    expect(html(<ChangeContact q={q} mail contacts={[]} close={() => undefined} />)).toContain("then send it by email to the vendor&#x27;s new contact"); expect(html(<ChangeContact q={q} mail={false} contacts={[]} close={() => undefined} />)).toContain("Ask the platform team to set it up");
  });
});
