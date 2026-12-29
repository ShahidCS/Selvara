import { beforeEach, describe, expect, it } from "vitest";
import { COOKIE, queryOf, type Req, type Res } from "@/server/core";
import { handle } from "./confirmedHandle";
import { MemoryAuth, MemoryStore } from "@/server/memory";
import { MemoryDirectory } from "@/server/directory";
import { MemoryPlatform } from "@/server/platform";
import { MemorySupport } from "@/server/support";
import { MemoryWsStore } from "@/server/ws/store";
import { MemoryFileStore } from "@/server/ws/files";
import type { Deps } from "@/server/types";
import { totpAt } from "@/lib/totp";
import { DATA } from "@/lib/data";
import { appStore } from "@/lib/store";
import { decideApproval } from "@/lib/approvalKit";
import { approvals } from "@/lib/approvals";
import { actionableFor } from "@/lib/approvalsWaiting";
import { demoNoticesFor } from "@/lib/demoNotices";
import { getActor } from "@/lib/sod";
import { COMPANY_DOMAINS, SCHED_PACKS } from "@/lib/trustData";
import { createVendor, setProcessesData } from "@/features/vendors/services/vendors";
import { externalRecipients, removeDomain, requestDomain, saveSchedule } from "@/features/reports/services/reports";

/* Low batch 7b: GAP-049 whether a vendor processes customer data is asked when it is added and can be changed by an admin or owner with a
   reason, audited (the Trust Center lists approved vendors that do as sub-processors); GAP-092 the company's own email domains are only
   those a Company Admin asked to verify and a different Company Admin approved: a member's address no longer makes a domain internal, and a
   schedule sent inside the company is re-checked against the domains as they are now (held when not). Through `handle`, as /api runs it,
   against the in-memory stand-ins; the demonstration's services after. Synthetic people only. */
const ORIGIN = "https://app.example.test";
let clock = 1_800_000_000_000; let d: Deps; let auth: MemoryAuth; let store: MemoryStore; let dir: MemoryDirectory; let ws: MemoryWsStore; let ACME = "";
const used = new Map<string, number>();
beforeEach(() => {
  clock = 1_800_000_000_000; used.clear(); auth = new MemoryAuth(() => clock); store = new MemoryStore(() => clock); dir = new MemoryDirectory(store);
  const plat = new MemoryPlatform(store, dir); ws = new MemoryWsStore(store);
  ACME = dir.addCompany("acme-eu", "Acme Test Co");
  d = { auth, store, dir, plat, sup: new MemorySupport(store, dir, plat), ws, files: new MemoryFileStore(), site: { origin: ORIGIN, rpId: "app.example.test" }, secret: "x".repeat(40), now: () => clock };
});
const PW = "Lantern-orbit-Quince-71";
async function call(method: string, path: string, body: Record<string, unknown> = {}, cookie?: string, query?: string): Promise<Res> {
  const r: Req = { method, path: path.split("/").filter(Boolean), body, ip: "198.51.100.7", cookies: cookie ? { [COOKIE]: cookie } : {}, query: queryOf(query === undefined ? undefined : `?${query}`),
    headers: { origin: ORIGIN, "content-type": "application/json", "user-agent": "Mozilla/5.0 Chrome/140" } };
  return handle(d, r);
}
async function code(email: string) {
  const secret = auth.secretOf(email)!; const step = Math.floor(clock / 30_000);
  if ((used.get(email) ?? -1) >= step) clock = (step + 1) * 30_000 + 1_000;
  used.set(email, Math.floor(clock / 30_000)); return totpAt(secret, clock);
}
async function signIn(email: string) {
  const st = await call("POST", "auth/sign-in", { email, password: PW });
  const v = await call("POST", "auth/sign-in/verify", { ticket: (st.body as { ticket: string }).ticket, code: await code(email) });
  return v.cookies![0].match(new RegExp(`${COOKIE}=([^;]*)`))![1];
}
type Who = { id: string; email: string; cookie: string };
async function member(email: string, role: string, person: string): Promise<Who> {
  const id = await auth.createUser(email, PW, person); await auth.confirmUser(id);
  await store.insertProfile({ id, email, person, status: "Active", requestedAt: clock }); dir.addMember(ACME, id, role);
  return { id, email, cookie: await signIn(email) };
}
const log = (action: string) => store.auditLog.filter((x) => x.action === action);
const body = <T,>(r: Res) => r.body as T;
const err = (r: Res) => (r.body as { error: string }).error;
async function team() {
  const jordan = await member("jordan@acme.example", "admin", "Jordan Avery");
  const casey = await member("casey@acme.example", "admin", "Casey Morgan");
  const owen = await member("owen@acme.example", "owner", "Owen Hart");
  const priya = await member("priya@acme.example", "employee", "Priya Nair");
  return { jordan, casey, owen, priya };
}

describe("GAP-049: whether a vendor processes customer data", () => {
  type V = { id: string; name: string; data?: boolean; dataChangedBy?: string };
  const vendors = async (cookie: string) => body<{ vendors: V[] }>(await call("GET", "ws/data/vendors", {}, cookie)).vendors;
  const subprocessors = async (cookie: string) => body<{ public: { subprocessors?: { name: string }[] } }>(await call("GET", "ws/data/trust", {}, cookie)).public.subprocessors?.map((x) => x.name);

  it("is asked when a vendor is added: no answer is refused; the answer is stored, audited and decides the Trust Center listing once approved", async () => {
    const { jordan, casey } = await team();
    const none = await call("POST", "ws/vendors", { name: "Example Mail Ltd", cat: "Messaging", tier: "Medium" }, jordan.cookie);
    expect(none.status).toBe(400); expect(err(none)).toBe("Say whether this vendor processes customer data.");
    expect((await call("POST", "ws/vendors", { name: "Example Mail Ltd", data: "yes" }, jordan.cookie)).status).toBe(400); // a boolean, nothing else
    expect(log("vendor.added")).toHaveLength(0);
    const v = body<{ id: string }>(await call("POST", "ws/vendors", { name: "Example Mail Ltd", cat: "Messaging", tier: "Medium", data: true }, jordan.cookie));
    await call("POST", "ws/vendors", { name: "Example Design Co", cat: "Design", tier: "Low", data: false }, jordan.cookie);
    expect((await vendors(jordan.cookie)).map((x) => [x.name, x.data])).toEqual([["Example Mail Ltd", true], ["Example Design Co", false]]);
    expect(log("vendor.added").map((e) => e.target)).toEqual(["Example Mail Ltd, Medium tier, processes customer data", "Example Design Co, Low tier, does not process customer data"]);
    expect(await subprocessors(jordan.cookie)).toEqual([]); // not before the gate is approved
    expect((await call("POST", `ws/vendors/${v.id}/gate`, { decision: "Approved" }, casey.cookie)).status).toBe(200);
    expect(await subprocessors(jordan.cookie)).toEqual(["Example Mail Ltd"]);
  });

  it("an admin or owner changes it with a reason, audited; it adds the vendor to the Trust Center list or takes it off; others are refused", async () => {
    const { jordan, casey, owen, priya } = await team();
    const ana = await member("ana@acme.example", "analyst", "Ana Silva");
    const v = body<{ id: string }>(await call("POST", "ws/vendors", { name: "Example Hosting Ltd", cat: "Cloud", tier: "Medium", data: false }, jordan.cookie));
    await call("POST", `ws/vendors/${v.id}/gate`, { decision: "Approved" }, casey.cookie);
    const change = (cookie: string, data: unknown, reason = "The new contract adds hosting of customer files") => call("POST", `ws/vendors/${v.id}/data`, { data, reason }, cookie);
    for (const who of [priya, ana]) expect((await change(who.cookie, true)).status, who.email).toBe(403);
    expect(err(await change(owen.cookie, true, "too short"))).toBe("Give a reason of at least 10 characters.");
    expect(err(await change(owen.cookie, false))).toBe("Example Hosting Ltd is already recorded as not processing customer data.");
    expect((await change(owen.cookie, "true")).status).toBe(400);
    expect(log("vendor.data.changed")).toHaveLength(0);
    expect(body<{ data: boolean }>(await change(owen.cookie, true))).toMatchObject({ data: true });
    expect((await vendors(jordan.cookie))[0]).toMatchObject({ data: true, dataChangedBy: "Owen Hart" });
    expect(await subprocessors(jordan.cookie)).toEqual(["Example Hosting Ltd"]);
    expect((await change(jordan.cookie, false, "The integration was removed last month")).status).toBe(200);
    expect(await subprocessors(jordan.cookie)).toEqual([]);
    expect(log("vendor.data.changed").map((e) => [e.actor, e.target])).toEqual([
      ["Owen Hart", "Example Hosting Ltd: processes customer data no → yes; now listed as a sub-processor on the Trust Center; reason: The new contract adds hosting of customer files"],
      ["Jordan Avery", "Example Hosting Ltd: processes customer data yes → no; no longer listed as a sub-processor on the Trust Center; reason: The integration was removed last month"],
    ]);
  });
});

describe("GAP-092: the company's own email domains are verified by a second Company Admin", () => {
  type Data = { schedules: { id: string; name: string; external: boolean; held?: string[] }[]; domains: { domain: string; requestedBy: string; approvedBy: string }[]; approvals: { id: string; kind: string; status: string }[] };
  const data = async (cookie: string) => body<Data>(await call("GET", "ws/data/reports", {}, cookie));
  const sched = (cookie: string, recip: string, name = "Risk register export") => call("POST", "ws/reports/schedules", { name, freq: "Monthly", detail: "1st", recip }, cookie);
  const ask = (cookie: string, domain: string) => call("POST", "ws/reports/domains", { domain }, cookie);
  const decide = (cookie: string, id: string, decision: string, reason = "Our own mail domain") => call("POST", `ws/report-approvals/${id}/${decision}`, { reason }, cookie);

  it("none verified: every address is outside the company; a Company Admin asks, a different one approves; then the domain is inside", async () => {
    const { jordan, casey, owen } = await team();
    expect(body<{ pending: boolean }>(await sched(owen.cookie, "jordan@acme.example"))).toMatchObject({ pending: true }); // deny by default
    expect(body<{ pending: boolean }>(await sched(owen.cookie, "Board", "Executive security posture"))).toMatchObject({ pending: false }); // the known groups stay inside
    // only a Company Admin, only a real company domain
    expect(err(await ask(owen.cookie, "acme.example"))).toBe("Only a Company Admin can verify or remove a company email domain.");
    expect(err(await ask(jordan.cookie, "gmail.com"))).toBe("A public mail provider is never a company domain.");
    for (const bad of ["acme", "acme .example", "https://acme.example", "a@acme.example", ""]) expect((await ask(jordan.cookie, bad)).status, bad).toBe(400);
    expect(body<{ domain: string; pending: boolean }>(await ask(jordan.cookie, " @ACME.example "))).toEqual({ domain: "acme.example", pending: true });
    expect(err(await ask(casey.cookie, "acme.example"))).toBe("acme.example is already awaiting verification.");
    const ap = (await data(jordan.cookie)).approvals.find((a) => a.kind === "report.domain")!;
    expect(ap.status).toBe("Pending");
    expect((await decide(jordan.cookie, ap.id, "approve")).status).toBe(403); // never your own request
    expect((await decide(owen.cookie, ap.id, "approve")).status).toBe(403); // a Company Admin approves
    expect((await data(jordan.cookie)).domains).toEqual([]);
    expect(body(await decide(casey.cookie, ap.id, "approve"))).toEqual({ status: "Approved" });
    expect((await data(jordan.cookie)).domains).toMatchObject([{ domain: "acme.example", requestedBy: "Jordan Avery", approvedBy: "Casey Morgan" }]);
    expect(store.notices.filter((n) => n.userId === jordan.id).map((n) => n.text)).toContain("Casey Morgan verified acme.example as a company email domain.");
    expect(log("report.domain.requested").map((e) => [e.actor, e.target])).toEqual([["Jordan Avery", "acme.example (a different Company Admin must approve it)"]]);
    expect(log("approval.report.domain.approved")).toHaveLength(1);
    expect(log("report.domain.verified").map((e) => e.target)).toEqual(["acme.example (requested by Jordan Avery; approved by Casey Morgan)"]);
    expect(err(await ask(jordan.cookie, "acme.example"))).toBe("acme.example is already a verified company domain.");
    expect(store.notices.filter((n) => /asked to verify acme.example/.test(n.text)).map((n) => [n.userId, n.link])).toEqual([[casey.id, "/ws/reports"]]); // the people who may decide it, never the requester
    // now inside: the schedule saves at once
    expect(body<{ pending: boolean }>(await sched(owen.cookie, "jordan@acme.example", "Vendor risk summary"))).toMatchObject({ pending: false });
  });

  it("a waiting domain is a decision in My Work for the other Company Admins only, until it is decided", async () => {
    const { jordan, casey, owen, priya } = await team(); await ask(jordan.cookie, "acme.example"); const ap = (await data(jordan.cookie)).approvals.find((a) => a.kind === "report.domain")!;
    const mine = async (cookie: string) => body<{ tasks: { id: string; title: string; path: string; decision: boolean }[] }>(await call("GET", "ws/data/actionable", {}, cookie)).tasks.find((t) => t.id === `approval:${ap.id}`);
    expect(await mine(casey.cookie)).toMatchObject({ title: "Verify acme.example as a company email domain", path: "/ws/reports", decision: true });
    for (const x of [jordan, owen, priya]) expect(await mine(x.cookie)).toBeUndefined();
    await decide(casey.cookie, ap.id, "approve"); expect(await mine(casey.cookie)).toBeUndefined();
  });
  it("the finding: changing an outside member's role, or inviting an outside address as an employee, no longer makes their domain internal", async () => {
    const { owen } = await team();
    await member("val@vendorco.example", "employee", "Val Moreno"); // an outside address with an internal role
    expect(body<{ pending: boolean }>(await sched(owen.cookie, "sales@vendorco.example"))).toMatchObject({ pending: true });
    expect(log("report.scheduled")).toHaveLength(0);
  });

  it("removing a verified domain is immediate, needs a reason and holds the schedules sent there; a rejected request is audited by its kind", async () => {
    const { jordan, casey, owen } = await team();
    await ask(jordan.cookie, "acme.example");
    await decide(casey.cookie, (await data(jordan.cookie)).approvals.find((a) => a.kind === "report.domain")!.id, "approve");
    expect(body<{ pending: boolean }>(await sched(owen.cookie, "Board, priya@acme.example"))).toMatchObject({ pending: false });
    expect((await data(jordan.cookie)).schedules[0].held).toBeUndefined();
    const rm = (cookie: string, reason = "We moved mail to a new domain") => call("POST", "ws/reports/domains/remove", { domain: "acme.example", reason }, cookie);
    expect((await rm(owen.cookie)).status).toBe(403);
    expect(err(await rm(jordan.cookie, "short"))).toBe("Give a reason of at least 10 characters.");
    expect((await call("POST", "ws/reports/domains/remove", { domain: "other.example", reason: "Not ours any more" }, jordan.cookie)).status).toBe(404);
    expect(body(await rm(jordan.cookie))).toEqual({ domain: "acme.example", held: ["Risk register export"] });
    const after = await data(jordan.cookie);
    expect(after.domains).toEqual([]);
    expect(after.schedules[0]).toMatchObject({ name: "Risk register export", external: false, held: ["priya@acme.example"] }); // re-checked: never sent while held
    expect(log("report.domain.removed").map((e) => e.target)).toEqual(["acme.example; reason: We moved mail to a new domain; held until scheduled again: Risk register export"]);
    // scheduling it again needs a different admin's approval now
    expect(body<{ pending: boolean }>(await sched(owen.cookie, "Board, priya@acme.example"))).toMatchObject({ pending: true });
    // a rejected domain request is audited under its own kind
    await ask(jordan.cookie, "acme-mail.example");
    const ap = (await data(jordan.cookie)).approvals.find((a) => a.kind === "report.domain" && a.status === "Pending")!;
    expect(body(await decide(casey.cookie, ap.id, "reject", "Not a domain we control"))).toEqual({ status: "Rejected" });
    expect(log("approval.report.domain.rejected")).toHaveLength(1);
    expect((await data(jordan.cookie)).domains).toEqual([]);
  });
});

describe("the demonstration follows the same rules", () => {
  beforeEach(() => { appStore.set({ role: "admin" }); }); // Jordan Avery, Company Admin

  it("GAP-049: the answer is asked when a vendor is added, and an admin or owner changes it with a reason", async () => {
    const none = await createVendor({ name: "Demo Mail Ltd", cat: "Messaging", tier: "Medium", score: "70" });
    expect(none).toEqual({ ok: false, msg: "Say whether this vendor processes customer data." });
    expect(await createVendor({ name: "Demo Mail Ltd", cat: "Messaging", tier: "Medium", score: "70", data: true })).toMatchObject({ ok: true });
    const v = DATA.vendors.find((x: { name: string }) => x.name === "Demo Mail Ltd")!;
    expect(v.data).toBe(true);
    expect(await setProcessesData(v.id, false, "short")).toEqual({ ok: false, msg: "Give a reason of at least 10 characters." });
    expect(await setProcessesData(v.id, true, "The contract still covers customer files")).toMatchObject({ ok: false });
    appStore.set({ role: "owner" });
    expect(await setProcessesData(v.id, false, "The integration was removed last month")).toEqual({ ok: true, data: false });
    expect(v).toMatchObject({ data: false, dataChangedBy: "Owen Hart" });
    appStore.set({ role: "employee" });
    await expect(setProcessesData(v.id, true, "The contract covers customer files again")).rejects.toThrow();
  });

  it("GAP-092: a domain is verified by a different Company Admin; removing one holds the schedules sent there", async () => {
    const start = COMPANY_DOMAINS.map((x) => x.domain);
    expect(start).toEqual(["northwind.example"]);
    expect(externalRecipients("partner@globex.example, Board")).toEqual(["partner@globex.example"]);
    appStore.set({ role: "owner" });
    await expect(requestDomain("globex.example")).rejects.toThrow("Only a Company Admin can verify or remove a company email domain.");
    appStore.set({ role: "admin" });
    await expect(requestDomain("gmail.com")).rejects.toThrow("A public mail provider is never a company domain.");
    expect(await requestDomain("Globex.example")).toEqual({ domain: "globex.example", pending: true });
    await expect(requestDomain("globex.example")).rejects.toThrow("globex.example is already awaiting verification.");
    const ap = approvals.get().list.find((a) => a.kind === "report.domain" && a.status === "Pending")!;
    expect(() => decideApproval(ap.id, "approve", "Our subsidiary's mail domain")).toThrow(); // not your own request
    expect(actionableFor("admin").tasks.some((t) => t.id === `approval:${ap.id}`)).toBe(false); expect(demoNoticesFor("Jordan Avery").some((n) => /globex/.test(n.text))).toBe(false);
    appStore.set({ role: "admin2" }); expect(actionableFor("admin2").tasks.find((t) => t.id === `approval:${ap.id}`)).toMatchObject({ decision: true, path: "/ws/reports" }); // My Work of the one who may decide it, who is told too
    expect(demoNoticesFor(getActor().name)).toContainEqual(expect.objectContaining({ text: expect.stringContaining("asked to verify globex.example"), path: "/ws/reports" })); decideApproval(ap.id, "approve", "Our subsidiary's mail domain");
    expect(COMPANY_DOMAINS.map((x) => x.domain)).toEqual(["northwind.example", "globex.example"]);
    expect(externalRecipients("partner@globex.example, Board")).toEqual([]);
    expect(await saveSchedule({ name: "Vendor risk summary", freq: "Monthly", detail: "", recip: "partner@globex.example", next: "Scheduled" })).toMatchObject({ pending: false });
    await expect(removeDomain("globex.example", "short")).rejects.toThrow("Give a reason of at least 10 characters.");
    expect(await removeDomain("globex.example", "The subsidiary was sold")).toEqual({ domain: "globex.example", held: ["Vendor risk summary"] });
    expect(SCHED_PACKS.find((p) => p.name === "Vendor risk summary")?.held).toEqual(["partner@globex.example"]);
  });
});
