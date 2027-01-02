import { afterEach, describe, expect, it, vi } from "vitest";
import { error, incidentWorld, SECRET, type IncidentWorld } from "./incidentWorld";
import { confirmRule, newRule, type RuleContent } from "@/lib/incidentRules";
import { incidentMailText, type OneMail } from "@/lib/incidentTexts";
import { runTick } from "@/server/scheduler";
import { PAGE_MAIL_MS } from "@/server/ws/incidentMail";
import { sweepIncidents } from "@/server/ws/incidents";

/* The emails about incidents (server/ws/incidentMail.ts; SOD_MATRIX sections 10 and 41): they never hold anything up, each person gets one, and one that
   did not go goes later while it is still true. Synthetic people and companies only. */
const H = 3600_000;
afterEach(() => { vi.useRealTimers(); });
const sweep = (x: IncidentWorld) => sweepIncidents(x.d, x.system(x.NORTH));
const mine = (x: IncidentWorld) => x.outbox.filter((m) => m.to === x.who.ada.email).map((m) => m.subject);
const kept = (x: IncidentWorld) => x.d.ws.tx(x.system(x.NORTH), x.w.clock, async (t) => JSON.stringify((await t.getMany("job-stamp", ["incident-mail"]))[0]?.data ?? null));
const down = (x: IncidentWorld) => { const send = x.d.mail!.send; let tried = 0; x.d.mail!.send = async () => { tried++; throw new Error("the provider is down"); }; return { up: () => { x.d.mail!.send = send; }, tried: () => tried }; };
/** Waits for `p`, and moves the clock of the timers only while one is pending, so a busy machine does not count; answers how long it took by that clock. */
const timed = async <T,>(p: Promise<T>): Promise<[T, number]> => { let over = false, ms = 0; const end = () => { over = true; }; p.then(end, end); while (!over) { await new Promise((r) => setImmediate(r)); if (!over && vi.getTimerCount()) { await vi.advanceTimersByTimeAsync(250); ms += 250; } } return [await p, ms]; };

describe("a provider that does not answer", () => {
  it("keeps neither My Work nor a report waiting, and the run counts what was not finished", async () => {
    const x = await incidentWorld(["ada", "ben", "rosa", "omar", "eve"]); for (let i = 0; i < 3; i++) await x.investigated("rosa", { noticedAt: x.w.clock - 30 * H }); x.d.mail!.send = () => new Promise(() => {}); vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const [r, took] = await timed(x.get("ada", "ws/data/actionable")); expect(r.status).toBe(200); expect(took).toBeLessThanOrEqual(PAGE_MAIL_MS); const [made, wait] = await timed(x.post("eve", "ws/incident-reports", { title: SECRET, description: "A synthetic laptop was taken.", noticedAt: x.w.clock, personalData: "no", restricted: false })); expect(error(made)).toBe(""); expect(wait).toBeLessThanOrEqual(PAGE_MAIL_MS);
    x.w.clock += 30 * H; const [out] = await timed(runTick(x.d, ["incident-deadlines"])); expect(out.jobs["incident-deadlines"].failed).toBeGreaterThan(0);
  });
});

describe("an email that did not go", () => {
  it("goes with a later sweep, an hour later at the earliest, as what is true then", async () => {
    const x = await incidentWorld(["ada", "rosa", "eve"]); const id = await x.investigated("rosa", { noticedAt: x.w.clock - 47 * H, restricted: true }); const off = down(x); expect((await sweep(x)).failed).toBe(2); off.up(); x.outbox.length = 0; expect(await kept(x)).toContain(`${id}.n1`); expect(await kept(x)).not.toContain(SECRET);
    await sweep(x); expect(mine(x)).toEqual([]); x.w.clock += 1.5 * H; await sweep(x); expect(mine(x)).toEqual([`${id}: a notice is overdue`]); expect(await kept(x)).not.toContain(id); await sweep(x); expect(mine(x)).toHaveLength(1);
  });
  it("is dropped when the notice was sent meanwhile, and after three refusals", async () => {
    const x = await incidentWorld(["ada", "rosa", "eve"]); const id = await x.investigated("rosa", { noticedAt: x.w.clock - 40 * H }); const off = down(x); await sweep(x); off.up(); x.outbox.length = 0; await x.did("rosa", id, "notice-sent", { noticeId: `${id}.n1`, sentAt: x.w.clock, channel: "Email" }); x.w.clock += 2 * H; await sweep(x); expect(x.outbox).toEqual([]); expect(await kept(x)).not.toContain(id);
    await x.later(0); const other = await x.investigated("rosa", { noticedAt: x.w.clock - 30 * H }); const again = down(x); for (let i = 0; i < 5; i++) { await sweep(x); x.w.clock += 1.01 * H; } expect(again.tried()).toBe(6); expect(await kept(x)).not.toContain(other); // Ada and Rosa, three times each
  });
  it("waits while the address has its limit, and that is no refusal", async () => {
    const x = await incidentWorld(["ada", "eve"]); const hit = x.store.hit.bind(x.store); let full = true; x.store.hit = async (b, k, ms) => (full && k.startsWith("incident:") ? 999 : hit(b, k, ms)); for (let i = 0; i < 2; i++) await x.report("eve"); expect(x.outbox.filter((m) => m.to === x.who.ada.email)).toEqual([]);
    for (let i = 0; i < 5; i++) { x.w.clock += 1.1 * H; expect((await sweep(x)).failed).toBe(0); } full = false; x.w.clock += 1.1 * H; await sweep(x); expect(mine(x)).toEqual(["Incidents: 2 reminders"]);
  });
});

describe("several things at once", () => {
  it("are one email for each person, which lists them and names no restricted one", async () => {
    const x = await incidentWorld(["ada", "ben", "rosa", "eve"]); for (let i = 0; i < 12; i++) await x.investigated("rosa", { noticedAt: x.w.clock - 50 * H, restricted: i % 2 === 0 }); await x.later(25 * H); x.outbox.length = 0; await sweep(x);
    for (const k of ["ada", "ben", "rosa"] as const) expect(x.outbox.filter((m) => m.to === x.who[k].email).map((m) => m.subject)).toEqual(["Incidents: 12 reminders, 12 overdue"]); const text = x.outbox[0].text; for (let i = 1; i <= 12; i++) expect(text).toContain(`INC-${i}:`); expect(text).toContain("/ws/work"); expect(text).not.toContain(SECRET);
  });
  it("lists the incidents somebody works on first, then the reports nobody triaged, in each part what is overdue first, and says how many more there are", () => {
    const due = (i: number, stage: "half" | "overdue", untriaged?: true): OneMail => ({ what: "deadline", id: `INC-${i}`, notice: `INC-${i}.n1`, recipient: "authority", dueAt: Date.UTC(2027, 0, 3), stage, waiting: false, ...(untriaged ? { untriaged } : {}) }); const ids = (m: { lines: string[] }) => m.lines.map((l) => /^INC-\d+/.exec(l)?.[0]);
    const m = incidentMailText({ what: "several", mails: [{ what: "triage", id: "INC-90", title: null }, ...[91, 92, 93].map((i) => due(i, "overdue", true)), ...Array.from({ length: 38 }, (_, i) => due(i + 1, i === 37 ? "overdue" : "half"))] });
    expect(m.subject).toBe("Incidents: 42 reminders, 4 overdue"); expect(ids(m).slice(0, 2)).toEqual(["INC-38", "INC-1"]); expect(ids(m).slice(37, 40)).toEqual(["INC-37", "INC-91", "INC-92"]); expect(m.lines.slice(-2)).toEqual(["And 2 more.", expect.stringMatching(/does not send the notice/)]);
    const flood = incidentMailText({ what: "several", mails: [...Array.from({ length: 60 }, (_, i) => due(i + 100, "overdue", true)), due(7, "half")] }); expect(ids(flood)[0]).toBe("INC-7"); expect(flood.lines).toContain("And 21 more.");
  });
  it("many reports with personal data give one message each, and never hide the incident somebody works on", async () => {
    const x = await incidentWorld(["ada", "ben", "rosa", "eve"]); const rules = [1, 2].map((i) => confirmRule(newRule(`NR-${i}`, { name: `Rule ${i}`, recipient: "authority", recipientName: "Example authority", hours: 72 * i, personalData: true, minSeverity: null, source: "Our policy" } as RuleContent, ""), { id: "", name: "Casey Morgan" }, x.w.clock));
    await x.d.ws.tx(x.system(x.NORTH), x.w.clock, async (t) => { for (const r of rules) await t.insert("incident-rule", r.id, r); }); const real = await x.investigated("rosa", { noticedAt: x.w.clock - 25 * H }); for (let i = 0; i < 20; i++) await x.report("eve", { personalData: "yes", noticedAt: x.w.clock - 90 * 24 * H });
    for (const day of [0, 1]) {
      x.w.clock += day * 24 * H; x.store.notices.length = 0; x.outbox.length = 0; await sweep(x); const text = x.outbox.find((m) => m.to === x.who.ada.email)!.text; expect(mine(x)).toEqual([`Incidents: ${day ? 22 : 21} reminders, ${day ? 21 : 20} overdue`]); expect(text.indexOf(`${real}:`)).toBeGreaterThan(-1); expect(text.indexOf(`${real}:`)).toBeLessThan(text.indexOf("Nobody has started the triage")); expect(text).not.toContain("more.\n"); expect(text).toContain("2 more of its notices are due soon or overdue.");
      expect(x.store.notices.filter((n) => n.userId === x.who.ada.id && n.text.includes("triage yet"))).toHaveLength(20);
    }
  });
  it("one that did not go and a newer one about the same report are one line", async () => {
    const x = await incidentWorld(["ada", "rosa", "eve"]); const r = confirmRule(newRule("NR-1", { name: "Rule", recipient: "authority", recipientName: "Example authority", hours: 50, personalData: true, minSeverity: null, source: "Our policy" } as RuleContent, ""), { id: "", name: "Casey Morgan" }, x.w.clock); await x.d.ws.tx(x.system(x.NORTH), x.w.clock, (t) => t.insert("incident-rule", r.id, r));
    const id = await x.report("eve", { personalData: "yes", noticedAt: x.w.clock - 48.5 * H }); const off = down(x); await sweep(x); off.up(); x.outbox.length = 0; x.w.clock += 2 * H; await sweep(x); expect(mine(x)).toEqual([`${id}: a notice is overdue`]); expect(x.outbox[0].text).toContain("notice to customers"); expect(x.outbox[0].text).toContain("1 more of its notices is due soon or overdue."); expect(await kept(x)).not.toContain(id);
  });
});
