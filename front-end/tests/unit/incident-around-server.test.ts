import { beforeEach, describe, expect, it, vi } from "vitest";
import { COOKIE, type Req, type Res } from "@/server/core";
import { handle, mintStepUp } from "./confirmedHandle";
import { MemoryAuth, MemoryStore } from "@/server/memory";
import { MemoryDirectory } from "@/server/directory";
import { MemoryPlatform } from "@/server/platform";
import { MemorySupport } from "@/server/support";
import { MemoryWsStore } from "@/server/ws/store";
import { MemoryFileStore } from "@/server/ws/files";
import { project } from "@/server/ws/assistant";
import { V1_COLLECTIONS } from "@/server/ws/apikeys";
import { eventOf, eventsOf } from "@/server/ws/webhooks";
import * as incidentStore from "@/server/ws/incidentStore";
import { JOBS, runTick } from "@/server/scheduler";
import type { Actionable } from "@/lib/actionable";
import { BREACH_KIND, CLOSE_KIND, RULE_KIND, breachTitle, closeTitle } from "@/lib/incidentKinds";
import { DAY, HOUR } from "@/lib/incidentRules";
import type { Incident, IncidentEvent } from "@/lib/incidents";
import { EVENT_LABEL, auditAction } from "@/lib/incidentTexts";
import { offboardLeftText, type OffboardLeft } from "@/lib/offboard";
import type { Deps } from "@/server/types";
import { totpAt } from "@/lib/totp";

/* What surrounds the incidents on the server (SOD_MATRIX section 41): My Work, the reminders of the approvals job, job 35, offboarding, and that
   nothing about an incident leaves through webhooks, the company API or the AI Assistant. Synthetic people and data only. */
const ORIGIN = "https://app.example.test";
let clock = 1_800_000_000_000; let d: Deps; let auth: MemoryAuth; let store: MemoryStore; let dir: MemoryDirectory; let ws: MemoryWsStore; let files: MemoryFileStore; let ACME = "";
const used = new Map<string, number>();
beforeEach(() => {
  clock = 1_800_000_000_000; used.clear(); auth = new MemoryAuth(() => clock); store = new MemoryStore(() => clock); dir = new MemoryDirectory(store);
  const plat = new MemoryPlatform(store, dir); ws = new MemoryWsStore(store); files = new MemoryFileStore();
  ACME = dir.addCompany("acme-eu", "Acme Test Co"); dir.addCompany("other-co", "Other Test Co");
  d = { auth, store, dir, plat, sup: new MemorySupport(store, dir, plat), ws, files, site: { origin: ORIGIN, rpId: "app.example.test" }, secret: "x".repeat(40), now: () => clock };
});
const PW = "Lantern-orbit-Quince-71";
async function call(method: string, path: string, body: Record<string, unknown> = {}, cookie?: string, raw?: Uint8Array): Promise<Res> {
  const r: Req = { method, path: path.split("/").filter(Boolean), body, ip: "198.51.100.7", cookies: cookie ? { [COOKIE]: cookie } : {}, raw,
    headers: { origin: ORIGIN, "content-type": raw ? "application/octet-stream" : "application/json", "user-agent": "Mozilla/5.0 Chrome/140" } };
  return handle(d, r);
}
async function code(email: string) {
  const secret = auth.secretOf(email)!; const step = Math.floor(clock / 30_000);
  if ((used.get(email) ?? -1) >= step) clock = (step + 1) * 30_000 + 1_000;
  used.set(email, Math.floor(clock / 30_000)); return totpAt(secret, clock);
}
async function member(email: string, role: string, person: string, company = ACME) {
  const id = await auth.createUser(email, PW, person); await auth.confirmUser(id);
  await store.insertProfile({ id, email, person, status: "Active", requestedAt: clock }); dir.addMember(company, id, role);
  const st = await call("POST", "auth/sign-in", { email, password: PW });
  const v = await call("POST", "auth/sign-in/verify", { ticket: (st.body as { ticket: string }).ticket, code: await code(email) });
  return { id, cookie: v.cookies![0].match(new RegExp(`${COOKIE}=([^;]*)`))![1] };
}
const log = (action: string) => store.auditLog.filter((x) => x.action === action);
const body = <T,>(r: Res) => r.body as T;
const told = (id: string) => store.notices.filter((n) => n.userId === id);
const as = (p: { id: string; name: string; role: string }) => ({ ...p, tenantId: ACME, ip: "system" });
const sys = () => as({ id: "", name: "System", role: "system" });
const put = (kind: string, id: string, data: object) => d.ws.tx(sys(), clock, (t) => t.insert(kind, id, data));
const get = async <T,>(kind: string, id: string) => (await d.ws.tx(sys(), clock, (t) => t.get<T>(kind, id)))?.data;
const events = async (id: string) => (await d.ws.tx(sys(), clock, (t) => t.find<IncidentEvent>("incident-event", { incidentId: id }))).map((x) => x.data);
async function team() {
  return { jordan: await member("jordan@acme.example", "admin", "Jordan Avery"), casey: await member("casey@acme.example", "admin", "Casey Morgan"), owen: await member("owen@acme.example", "owner", "Owen Hart"),
    olga: await member("olga@acme.example", "owner", "Olga Lind"), ana: await member("ana@acme.example", "analyst", "Ana Ruiz"), priya: await member("priya@acme.example", "employee", "Priya Nair") };
}
type Team = Awaited<ReturnType<typeof team>>;
const SECRET = "Salary list of Grace Lin";
const inc = (n: number, t: Team, o: Partial<Incident> = {}) => ({ id: `INC-${n}`, title: `${SECRET} ${n}`, reportTitle: `As reported ${n}`, description: "Synthetic description", status: "Investigating", severity: "High", type: "Other", reporterId: t.priya.id, reporter: "Priya Nair",
  reportedAt: clock - HOUR, noticedAt: clock - HOUR, awareAt: clock - HOUR, leadId: t.ana.id, lead: "Ana Ruiz", ledIds: [t.ana.id], restricted: false, accessIds: [], personalData: "no", links: [], nextDueAt: null, needsDecision: false, ...o });
const notice = (id: string, o: object = {}) => ({ id: `${id}.n1`, incidentId: id, recipient: "authority", name: "Authority notice", hours: 72, source: "Example", dueAt: clock + 2 * HOUR, status: "Due", byData: false, createdAt: clock, notified: {}, sends: [], ...o });
const work = async (cookie: string) => { const r = await call("GET", "ws/data/actionable", {}, cookie); expect(r.status).toBe(200); return r.body as Actionable; };
const ask = (by: { id: string; name: string; role: string }, kind: string, subject: string, title: string, payload: object, forbid: string[], approverRoles = ["admin", "owner"]) =>
  d.ws.tx(as(by), clock, (t) => t.request({ kind, title, subject, payload: payload as Record<string, unknown>, needs: 1, approverRoles, forbid, ttlMs: 72 * HOUR }));
const duty = (id: string, duties: string[]) => { dir.memberships.find((m) => m.tenantId === ACME && m.userId === id)!.duties = duties as never; };

describe("My Work", () => {
  it("gives each person the tasks of the incidents they see, and nothing of a restricted one to a Process Owner", async () => {
    const t = await team(); duty(t.priya.id, ["privacy_officer"]);
    await put("incident", "INC-1", inc(1, t, { status: "Reported", leadId: null, lead: null, ledIds: [] })); await put("incident", "INC-2", inc(2, t, { status: "Reported", leadId: null, lead: null, ledIds: [], restricted: true }));
    await put("incident", "INC-3", inc(3, t, { restricted: true, personalData: "yes", needsDecision: true, accessIds: [t.priya.id] })); await put("incident-notice", "INC-3.n1", notice("INC-3"));
    await put("incident", "INC-4", inc(4, t, { status: "Closed" })); await put("incident-notice", "INC-4.n1", notice("INC-4"));
    const ids = async (c: string) => (await work(c)).tasks.filter((x) => x.kind.startsWith("incident")).map((x) => `${x.id} ${x.path}`).sort();
    expect(await ids(t.jordan.cookie)).toEqual(["incident-notice:INC-3.n1 /ws/incidents/INC-3", "incident-triage:INC-1 /ws/incidents/INC-1", "incident-triage:INC-2 /ws/incidents/INC-2"]);
    expect(await ids(t.owen.cookie)).toEqual(["incident-triage:INC-1 /ws/incidents/INC-1"]); expect(JSON.stringify(await work(t.owen.cookie))).not.toMatch(/INC-[234]/);
    expect(await ids(t.ana.cookie)).toEqual(["incident-notice:INC-3.n1 /ws/work/INC-3", "incident:INC-3 /ws/work/INC-3"]);
    expect(await ids(t.priya.cookie)).toEqual(["incident-decision:INC-3 /ws/work/INC-3"]);
  });
  it("asks for a breach decision again only after somebody asked for a new one", async () => {
    const t = await team(); duty(t.priya.id, ["privacy_officer"]); await put("incident", "INC-1", inc(1, t, { personalData: "yes", accessIds: [t.priya.id] })); const at = clock;
    await put("incident-decision", "INC-1.d1", { id: "INC-1.d1", incidentId: "INC-1", at, deciderId: t.priya.id, decider: "Priya Nair", as: "privacy_officer", setting: "duty", outcome: { breach: false, authority: false, people: false, customers: false }, reasons: "Synthetic", severity: "High", type: "Other", awareAt: at });
    const ids = async () => (await work(t.priya.cookie)).tasks.map((x) => x.id); expect(await ids()).toEqual([]);
    await put("incident-event", "INC-1.e1", { id: "INC-1.e1", incidentId: "INC-1", at: at + 5, byId: t.ana.id, by: "Ana Ruiz", code: "decision.asked", text: "Synthetic" }); expect(await ids()).toEqual(["incident-decision:INC-1"]);
  });
  it("shows whoever reported one their own title and its state, never who handles it or what it is called now", async () => {
    const t = await team(); await put("incident", "INC-1", inc(1, t, { restricted: true })); await put("incident", "INC-2", inc(2, t, { reporterId: t.casey.id, reporter: "Casey Morgan" }));
    const mine = await work(t.priya.cookie); expect(mine.incidentReports!.map((x) => x.id)).toEqual(["INC-1"]); expect(JSON.stringify(mine.incidentReports)).toContain("As reported 1");
    expect(JSON.stringify(mine)).not.toMatch(/Grace Lin|Ana Ruiz|INC-2/); expect((await work(t.owen.cookie)).incidentReports).toEqual([]);
  });
  it("lists a request only to people who see the incident and may decide it, with the page to read it on", async () => {
    const t = await team(); const ana = { id: t.ana.id, name: "Ana Ruiz", role: "analyst" };
    await put("incident", "INC-1", inc(1, t, { status: "In review" })); await put("incident", "INC-2", inc(2, t, { status: "In review", restricted: true })); await put("incident", "INC-3", inc(3, t, { status: "In review", ledIds: [t.ana.id, t.owen.id] }));
    for (const n of [1, 2, 3]) await ask(ana, CLOSE_KIND, `INC-${n}`, closeTitle(`INC-${n}`), { incidentId: `INC-${n}`, outcomeKind: "Resolved", text: "Free text about Grace Lin" }, [t.ana.id]);
    await ask({ id: t.owen.id, name: "Owen Hart", role: "owner" }, RULE_KIND, "NR-0", "Retire notification rule NR-0", { ruleId: "NR-0", version: 1, retire: true }, [t.owen.id], ["admin"]);
    const asked = async (c: string) => (await work(c)).tasks.filter((x) => x.kind === "approval").map((x) => `${x.title} ${x.path}`).sort();
    expect(await asked(t.jordan.cookie)).toEqual(["Close INC-1 /ws/incidents/INC-1", "Close INC-2 /ws/incidents/INC-2", "Close INC-3 /ws/incidents/INC-3", "Retire notification rule NR-0 /ws/incidents/rules"]);
    expect(await asked(t.olga.cookie)).toEqual(["Close INC-1 /ws/incidents/INC-1", "Close INC-3 /ws/incidents/INC-3"]); expect(await asked(t.owen.cookie)).toEqual(["Close INC-1 /ws/incidents/INC-1"]); // Owen led INC-3 once
    expect(await asked(t.ana.cookie)).toEqual([]); for (const p of Object.values(t)) expect(JSON.stringify(await work(p.cookie))).not.toContain("Free text about");
  });
  it("on the Regulated plan a Compliance Lead gets the request of an incident they are named on, to read in full, and a rule's request with its facts", async () => {
    dir.govPlatform.set(ACME, { tier: "regulated", locks: {} }); const t = await team(); duty(t.priya.id, ["compliance_lead"]);
    const mine = (n: number, o: Partial<Incident>) => inc(n, t, { status: "In review", reporterId: t.ana.id, reporter: "Ana Ruiz", ...o }); await put("incident", "INC-1", mine(1, { accessIds: [t.priya.id] })); await put("incident", "INC-2", mine(2, {}));
    for (const n of [1, 2]) await ask({ id: t.ana.id, name: "Ana Ruiz", role: "analyst" }, CLOSE_KIND, `INC-${n}`, closeTitle(`INC-${n}`), { incidentId: `INC-${n}`, outcomeKind: "Resolved", text: "Free text about Grace Lin" }, [t.ana.id]);
    await ask({ id: t.owen.id, name: "Owen Hart", role: "owner" }, RULE_KIND, "NR-0", "Retire notification rule NR-0", { ruleId: "NR-0", version: 1, retire: true }, [t.owen.id], ["admin"]);
    const a = await work(t.priya.cookie); const asked = a.tasks.filter((x) => x.kind === "approval"); expect(asked.map((x) => [x.title, x.path, !!x.own]).sort()).toEqual([["Close INC-1", "/ws/work/INC-1", false], ["Retire notification rule NR-0", null, true]]);
    expect(a.owned!.requests!.map((x) => x.subject)).toEqual(["NR-0"]); expect(JSON.stringify(a.owned)).toContain("Customer breach notice"); expect(JSON.stringify(a)).not.toMatch(/INC-2|Free text/);
    expect((await work(t.jordan.cookie)).tasks.filter((x) => x.kind === "approval")).toEqual([]); // not a Company Admin there
  });
  it("opens also when the reminders fail", async () => {
    const t = await team(); const quiet = vi.spyOn(console, "error").mockImplementation(() => {}); const ran = vi.spyOn(incidentStore, "sweepIncidents").mockRejectedValue(new Error("synthetic failure")); await work(t.priya.cookie); ran.mockRestore(); quiet.mockRestore();
  });
  it("runs the incidents' sweep when it is opened", async () => {
    const t = await team(); const ran = vi.spyOn(incidentStore, "sweepIncidents"); await work(t.priya.cookie); expect(ran).toHaveBeenCalledTimes(1); expect(ran.mock.calls[0][1]).toMatchObject({ id: t.priya.id, tenantId: ACME }); ran.mockRestore();
  });
});

describe("the scheduled jobs", () => {
  it("job 35 runs the same sweep for each company, as the system, every time the scheduler runs", async () => {
    await team(); const ran = vi.spyOn(incidentStore, "sweepIncidents"); const job = JOBS.find((j) => j.id === "incident-deadlines")!; expect(job).toMatchObject({ n: 35, cadence: "hourly", ready: true });
    const out = await runTick(d, ["incident-deadlines"]); expect(out.jobs["incident-deadlines"].failed).toBe(0); expect(ran.mock.calls.map(([, a]) => [a.tenantId, a.role])).toEqual(expect.arrayContaining([[ACME, "system"]])); ran.mockRestore();
  });
  it("job 35 and My Work remind of the same deadline once: the lead and the Company Admins, not a Process Owner who does not see it", async () => {
    const t = await team(); await put("incident", "INC-1", inc(1, t, { restricted: true, nextDueAt: clock - HOUR })); await put("incident-notice", "INC-1.n1", notice("INC-1", { dueAt: clock - HOUR, notified: {} }));
    await work(t.owen.cookie); await runTick(d, ["incident-deadlines"]); await work(t.ana.cookie); const got = (id: string) => told(id).filter((n) => /the deadline has passed/.test(n.text)).map((n) => n.link);
    expect(got(t.ana.id)).toEqual(["/ws/work/INC-1"]); for (const p of [t.jordan, t.casey]) expect(got(p.id)).toEqual(["/ws/incidents/INC-1"]); for (const p of [t.owen, t.olga, t.priya]) expect(got(p.id)).toEqual([]); expect((await events("INC-1")).filter((e) => e.code === "notice.reminder")).toHaveLength(1);
  });
  it("a request to close that ran out is closed by job 21, on the timeline too, and whoever asked is told", async () => {
    const t = await team(); await put("incident", "INC-1", inc(1, t, { status: "In review" })); await ask({ id: t.ana.id, name: "Ana Ruiz", role: "analyst" }, CLOSE_KIND, "INC-1", closeTitle("INC-1"), { incidentId: "INC-1", outcomeKind: "Resolved", text: "Synthetic" }, [t.ana.id]);
    clock += 73 * HOUR; await runTick(d, ["approval-reminders"]); expect((await events("INC-1")).map((e) => [e.code, e.by])).toEqual([["close.ended", "System"]]); expect(told(t.ana.id).some((n) => /Nobody decided "Close INC-1" in time/.test(n.text))).toBe(true);
  });
  it("job 21 reminds only people who see the incident and may decide it", async () => {
    const t = await team(); const ana = { id: t.ana.id, name: "Ana Ruiz", role: "analyst" };
    await put("incident", "INC-1", inc(1, t, { status: "In review", restricted: true })); await put("incident", "INC-2", inc(2, t, { status: "In review", ledIds: [t.ana.id, t.olga.id] })); await put("incident", "INC-3", inc(3, t, { personalData: "yes" }));
    for (const n of [1, 2]) await ask(ana, CLOSE_KIND, `INC-${n}`, closeTitle(`INC-${n}`), { incidentId: `INC-${n}`, outcomeKind: "Resolved", text: "Synthetic" }, [t.ana.id]);
    await ask({ id: t.casey.id, name: "Casey Morgan", role: "admin" }, BREACH_KIND, "INC-3", breachTitle("INC-3"), { incidentId: "INC-3" }, [t.casey.id], ["admin"]);
    clock += 40 * HOUR; await runTick(d, ["approval-reminders"]);
    const got = (id: string) => told(id).filter((n) => n.text.startsWith("Reminder:")).map((n) => `${/INC-\d/.exec(n.text)![0]} ${n.link}`).sort();
    expect(got(t.jordan.id)).toEqual(["INC-1 /ws/incidents/INC-1", "INC-2 /ws/incidents/INC-2", "INC-3 /ws/incidents/INC-3"]); expect(got(t.casey.id)).toEqual(["INC-1 /ws/incidents/INC-1", "INC-2 /ws/incidents/INC-2"]);
    expect(got(t.owen.id)).toEqual(["INC-2 /ws/incidents/INC-2"]); expect(got(t.olga.id)).toEqual([]); expect(got(t.ana.id)).toEqual([]); expect(JSON.stringify(store.notices)).not.toContain("Grace Lin");
  });
});

describe("offboarding", () => {
  const leave = (id: string, to: string, cookie: string) => call("POST", `ws/people/${id}/offboard`, { transferToId: to }, cookie);
  it("moves the open incidents the leaver leads, keeps them as a former lead, and tells the new one", async () => {
    const t = await team(); await put("incident", "INC-1", inc(1, t)); await put("incident-event", "INC-1.e1", { id: "INC-1.e1", incidentId: "INC-1", at: clock, byId: t.priya.id, by: "Priya Nair", code: "reported", text: "Reported." });
    await put("incident", "INC-2", inc(2, t, { status: "Closed" })); await put("incident", "INC-3", inc(3, t, { status: "Triage", ledIds: [], personalData: "unknown" }));
    expect(offboardLeftText((await call("GET", `ws/people/${t.ana.id}/offboard`, {}, t.jordan.cookie)).body as OffboardLeft)).toBe("2 incidents they lead");
    expect((await leave(t.ana.id, t.owen.id, t.jordan.cookie)).status).toBe(200);
    expect(await get("incident", "INC-1")).toMatchObject({ leadId: t.owen.id, lead: "Owen Hart", ledIds: [t.ana.id, t.owen.id], title: `${SECRET} 1` }); expect(await get("incident", "INC-2")).toMatchObject({ leadId: null, lead: "Ana Ruiz", ledIds: [t.ana.id], status: "Closed" }); // it keeps who led it, and opens to them no more
    expect(await get("incident", "INC-3")).toMatchObject({ leadId: t.owen.id, ledIds: [] }); // it was never investigated under them
    expect((await events("INC-1")).map((e) => [e.id, e.code, e.by])).toEqual([["INC-1.e1", "reported", "Priya Nair"], ["INC-1.e2", "lead.changed", "Jordan Avery"]]);
    expect(told(t.owen.id).filter((n) => /You lead/.test(n.text)).map((n) => n.link).sort()).toEqual(["/ws/incidents/INC-1", "/ws/incidents/INC-3"]);
    expect(log("person.offboarded")[0].target).toContain("2 incident(s) with a new lead"); expect(log("incident.lead.changed").map((x) => x.target).sort()).toEqual(["INC-1: lead changed", "INC-3: lead changed"]);
  });
  it("leaves one without a lead when the receiver decided about the breach, or the proposal that waits is theirs; its managers see that in My Work", async () => {
    const t = await team(); await put("incident", "INC-1", inc(1, t, { personalData: "yes" })); await put("incident", "INC-2", inc(2, t, { personalData: "yes" }));
    await put("incident-decision", "INC-1.d1", { id: "INC-1.d1", incidentId: "INC-1", at: clock, deciderId: t.casey.id, decider: "Casey Morgan", as: "admin", setting: "duty", outcome: { breach: false, authority: false, people: false, customers: false }, reasons: "Synthetic", severity: "High", type: "Other", awareAt: clock });
    await ask({ id: t.casey.id, name: "Casey Morgan", role: "admin" }, BREACH_KIND, "INC-2", breachTitle("INC-2"), { incidentId: "INC-2" }, [t.casey.id], ["admin"]);
    expect((await leave(t.ana.id, t.casey.id, t.jordan.cookie)).status).toBe(200);
    for (const id of ["INC-1", "INC-2"]) { expect(await get("incident", id)).toMatchObject({ leadId: null, lead: null, ledIds: [t.ana.id] }); expect((await events(id)).map((e) => e.text)).toEqual(["Ana Ruiz left the company. Nobody leads this incident now."]); }
    expect(log("person.offboarded")[0].target).toContain("2 incident(s) without a lead now"); expect((await work(t.olga.cookie)).tasks.find((x) => x.id === "incident:INC-1")?.detail).toBe("Nobody leads this incident. Choose a lead");
  });
  it("says nothing of a restricted incident to people who may not know of it, and never shows it to a receiver who does not see it", async () => {
    const t = await team(); await put("incident", "INC-1", inc(1, t, { restricted: true })); await put("incident", "INC-2", inc(2, t, { restricted: true, accessIds: [t.olga.id] }));
    expect((await call("GET", `ws/people/${t.ana.id}/offboard`, {}, t.owen.cookie)).body).toMatchObject({ incidents: 0 }); expect((await call("GET", `ws/people/${t.ana.id}/offboard`, {}, t.jordan.cookie)).body).toMatchObject({ incidents: 2 });
    const r = await leave(t.ana.id, t.olga.id, t.owen.cookie); expect(r.status).toBe(200); expect(JSON.stringify(r.body)).not.toMatch(/incident/i);
    expect(await get("incident", "INC-1")).toMatchObject({ leadId: null }); expect(await get("incident", "INC-2")).toMatchObject({ leadId: t.olga.id });
    expect(log("person.offboarded")[0].target).not.toMatch(/incident/); expect(told(t.olga.id).map((n) => n.text).join()).not.toMatch(/INC-1|Grace Lin/); expect(told(t.olga.id).some((n) => n.text === "You lead the incident INC-2.")).toBe(true);
  });
  it("takes the leaver's name off every incident, also an ended one, without their name in the audit log", async () => {
    const t = await team(); await put("incident", "INC-1", inc(1, t, { restricted: true, accessIds: [t.priya.id, t.olga.id] })); await put("incident", "INC-2", inc(2, t, { status: "Closed", accessIds: [t.priya.id] }));
    await put("incident", "INC-3", { id: "INC-3", summary: "An old row", startedAt: clock - DAY, started: "2027-01-01", startedBy: "Priya Nair", startedById: t.priya.id, deadline: clock + DAY }); const old = await get("incident", "INC-3");
    expect((await leave(t.priya.id, t.owen.id, t.jordan.cookie)).status).toBe(200);
    expect(await get("incident", "INC-1")).toMatchObject({ accessIds: [t.olga.id], leadId: t.ana.id }); expect(await get("incident", "INC-2")).toMatchObject({ accessIds: [], status: "Closed" }); expect(await get("incident", "INC-3")).toEqual(old);
    expect(log("incident.people.changed").map((x) => x.target).sort()).toEqual(["INC-1: 1 person removed", "INC-2: 1 person removed"]);
  });
  it("finishes the incidents in the first run, also when the other work needs another one", async () => {
    const t = await team(); await put("incident", "INC-1", inc(1, t, { restricted: true })); for (let i = 0; i < 501; i++) await put("grant", `G-${i}`, { id: `G-${i}`, userId: t.ana.id, user: "Ana Ruiz", system: `S${i}`, level: "Read" });
    const r = body<{ remaining: OffboardLeft }>(await leave(t.ana.id, t.casey.id, t.jordan.cookie)); expect(r.remaining).toMatchObject({ grants: 1, incidents: 0 }); expect(await get("incident", "INC-1")).toMatchObject({ leadId: t.casey.id });
  });
});

describe("the export", () => {
  it("has the incidents the person sees, with the list's filters; asks who it is first; nobody without the module", async () => {
    const t = await team(); await put("incident", "INC-1", inc(1, t)); await put("incident", "INC-2", inc(2, t, { restricted: true })); await put("incident", "INC-3", inc(3, t, { restricted: true, accessIds: [t.owen.id], status: "Closed" }));
    const exp = async (p: { cookie: string }, extra = {}) => call("POST", "ws/exports/incidents", { stepUp: await mintStepUp(d, p.cookie, "export:incidents"), ...extra }, p.cookie); const text = (r: Res) => { expect(r.status).toBe(200); return new TextDecoder().decode(r.bytes); }; const ids = (s: string) => [...new Set(s.match(/INC-\d/g) ?? [])].sort();
    const bare = await exp(t.jordan, { stepUp: "not-a-confirmation" }); expect(bare.status).toBe(403);
    expect(ids(text(await exp(t.jordan)))).toEqual(["INC-1", "INC-2", "INC-3"]); const owen = text(await exp(t.owen)); expect(ids(owen)).toEqual(["INC-1", "INC-3"]); expect(owen).not.toMatch(/Synthetic description|Priya Nair/);
    expect(ids(text(await exp(t.jordan, { filter: { tab: "Closed" } })))).toEqual(["INC-3"]); expect(ids(text(await exp(t.owen, { filter: { filters: { lead: "Ana Ruiz" } } })))).toEqual(["INC-1", "INC-3"]);
    for (const p of [t.ana, t.priya]) expect((await exp(p)).status).toBe(403);
  });
});

describe("nothing about an incident leaves the product", () => {
  it("no webhook event comes from any change of an incident", () => {
    for (const code of Object.keys(EVENT_LABEL)) expect(eventOf(auditAction(code), "INC-7: risk R-1 linked → Failing by x → Complete by y"), code).toBeNull();
    for (const a of ["approval.incident.close.approved", "approval.incident.breach.requested", "incident.started"]) expect(eventOf(a, "INC-7")).toBeNull();
    const sent = eventsOf([{ action: "incident.action.created", target: "INC-7: action R-61 created", recordId: "INC-7" }, { action: "issue.created", target: "R-61 (High) by Ana Ruiz", recordId: "R-61" }] as never); expect(sent).toEqual([{ ev: "issue.created", action: "issue.created", records: ["R-61"] }]);
  });
  it("the company API has no incidents, and an issue that follows one up does not name it", async () => {
    expect(Object.values(V1_COLLECTIONS).filter((k) => k.startsWith("incident"))).toEqual([]);
    const t = await team(); await put("issue", "R-61", { id: "R-61", title: "Correct the list", sev: "High", status: "Open", owner: "Ana Ruiz", ownerId: t.ana.id, source: "INC-7", dueDate: "2027-02-01" }); await put("issue", "R-62", { id: "R-62", title: "From an audit", sev: "High", status: "Open", owner: "Ana Ruiz", ownerId: t.ana.id, source: "AUD-1/F-2", dueDate: "2027-02-01" });
    const { full } = body<{ full: string }>(await call("POST", "ws/api-keys", { label: "Reader", scope: "Read", days: 30 }, t.jordan.cookie));
    const v1 = (p: string) => handle(d, { method: "GET", path: ["v1", p], body: {}, ip: "198.51.100.9", cookies: {}, headers: { authorization: `Bearer ${full}` } });
    const rows = body<{ data: { id: string; source?: string }[] }>(await v1("issues")).data; expect(rows.map((x) => [x.id, x.source])).toEqual(expect.arrayContaining([["R-61", undefined], ["R-62", "AUD-1/F-2"]])); expect(JSON.stringify(rows)).not.toContain("INC-7");
    for (const p of ["incidents", "incident"]) expect((await v1(p)).status).toBe(404);
  });
  it("the AI Assistant reads no incident and is not told which one an issue follows up", () => {
    expect(project({ id: "R-61", title: "Correct the list", source: "INC-7" })).toEqual({ title: "Correct the list" }); expect(project({ id: "R-62", title: "From an audit", source: "AUD-1/F-2" })).toEqual({ title: "From an audit", source: "AUD-1/F-2" });
  });
});
