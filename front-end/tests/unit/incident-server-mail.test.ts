import { afterEach, describe, expect, it, vi } from "vitest";
import { error, incidentWorld, SECRET, type IncidentWorld } from "./incidentWorld";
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
  it("lists what is overdue first, and says how many more there are", () => {
    const due = (i: number, stage: "half" | "overdue"): OneMail => ({ what: "deadline", id: `INC-${i}`, notice: `INC-${i}.n1`, recipient: "authority", dueAt: Date.UTC(2027, 0, 3), stage, waiting: false }); const m = incidentMailText({ what: "several", mails: [{ what: "triage", id: "INC-90", title: null }, ...Array.from({ length: 44 }, (_, i) => due(i + 1, i === 43 ? "overdue" : "half"))] });
    expect(m.subject).toBe("Incidents: 45 reminders, 1 overdue"); expect(m.lines[0]).toMatch(/^INC-44: the deadline has passed/); expect(m.lines[1]).toBe("INC-90: the report still waits for triage."); expect(m.lines.slice(-2)).toEqual(["And 5 more.", expect.stringMatching(/does not send the notice/)]);
  });
});
