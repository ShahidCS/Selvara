import { describe, expect, it } from "vitest";
import { body, error, incidentWorld, SECRET, type IncidentWorld, type Name } from "./incidentWorld";
import { STALE_COPY } from "@/lib/rulesWs";

/* Incidents on the server: every operation, allowed and refused (docs/security/SOD_MATRIX.md section 41). Synthetic people and companies only. */
const no = async (x: IncidentWorld, by: Name, id: string, op: string, b: Record<string, unknown>, status: number, why: RegExp) => { const r = await x.op(by, id, op, b); expect(`${op} ${r.status} ${error(r)}`).toMatch(new RegExp(`^${op} ${status} .*(?:${why.source})`)); };
const H = 3600_000;

describe("states, details and people", () => {
  it("moves one step at a time, with what each step needs, and back with a reason", async () => {
    const x = await incidentWorld(["ada", "rosa", "ana", "eve"]); const id = await x.report();
    await no(x, "ada", id, "move", { to: "Contained" }, 403, /does not go to/); await no(x, "ada", id, "move", { to: "Closed" }, 403, /does not go to/); await x.did("rosa", id, "move", { to: "Triage" });
    await no(x, "ada", id, "move", { to: "Investigating" }, 403, /Set a severity, a type and a lead first/); await no(x, "ada", id, "details", {}, 400, /Nothing to change/); await no(x, "ada", id, "details", { severity: "Huge" }, 400, /severity/); await no(x, "ada", id, "details", { title: 7 }, 400, /title/);
    await x.did("ada", id, "details", { severity: "Medium", type: "Other" }); await no(x, "ada", id, "details", { severity: "Medium" }, 400, /Nothing to change/); await x.did("rosa", id, "lead", { memberId: x.who.ana.id });
    await x.did("ana", id, "move", { to: "Investigating" }); await no(x, "ana", id, "move", { to: "Contained" }, 400, /How it was contained/); await x.did("ana", id, "move", { to: "Contained", note: "It was locked from afar." });
    await no(x, "ana", id, "move", { to: "Investigating", note: "no" }, 400, /reason/); await x.did("ana", id, "move", { to: "Investigating", note: "A second laptop is missing." });
    const v = await x.view("ana", id); expect(v.status).toBe("Investigating"); expect(v.events.map((e) => e.n)).toEqual(Array.from({ length: v.events.length }, (_, i) => v.events.length - i)); expect(v.events[0].text).toContain("A second laptop is missing.");
    expect((await x.op("ada", id, "__proto__", {})).status).toBe(404); expect((await x.op("ada", id, "constructor", {})).status).toBe(404);
  });
  it("only managers set the lead, and never somebody from outside, the same person again or somebody who decided", async () => {
    const x = await incidentWorld(); const id = await x.investigated("ana"); await no(x, "ana", id, "lead", { memberId: x.who.eve.id }, 403, /Only a Company Admin or a Process Owner/);
    for (const k of ["aud", "ven", "vis", "bill"] as const) await no(x, "ada", id, "lead", { memberId: x.who[k].id }, 400, /cannot lead/); await no(x, "ada", id, "lead", { memberId: x.who.cara.id }, 400, /active member/); await no(x, "ada", id, "lead", { memberId: x.who.ana.id }, 400, /already leads/);
    x.leave("finn"); await no(x, "ada", id, "lead", { memberId: x.who.finn.id }, 400, /active member/); await x.did("ben", id, "decide", { outcome: x.NONE, reasons: x.reasons }); await no(x, "ada", id, "lead", { memberId: x.who.ben.id }, 400, /decided whether/);
    await x.did("rosa", id, "lead", { memberId: x.who.eve.id }); expect(x.tell("eve", /You lead the incident/)).toHaveLength(1); expect((await x.view("eve", id)).leadId).toBe(x.who.eve.id); expect((await x.get("ana", `ws/incidents/${id}`)).status).toBe(404);
  });
  it("named people read, write notes and fill in the assessment, and nothing else", async () => {
    const x = await incidentWorld(); const id = await x.investigated("rosa"); await no(x, "ada", id, "people", {}, 400, /Nothing to change/); await no(x, "ada", id, "people", { add: [x.who.aud.id] }, 400, /cannot be named/); await no(x, "ada", id, "people", { add: [x.who.cara.id] }, 400, /active member/);
    await x.did("rosa", id, "people", { add: [x.who.finn.id, x.who.finn.id] }); await no(x, "ada", id, "people", { add: [x.who.finn.id] }, 400, /already named/); await x.did("finn", id, "note", { text: "I can help.", occurredAt: x.w.clock - H }); await no(x, "finn", id, "note", { text: "" }, 400, /note is required/); await no(x, "finn", id, "note", { text: "x", occurredAt: x.w.clock + H }, 400, /future/);
    await x.did("finn", id, "assessment", { people: "About ten synthetic people" }); await no(x, "finn", id, "assessment", { people: "About ten synthetic people" }, 400, /Nothing to change/); await no(x, "finn", id, "assessment", { nope: "x" }, 400, /Unknown/); await no(x, "finn", id, "assessment", { people: 7 }, 400, /enter text/);
    const more: [string, Record<string, unknown>][] = [["move", { to: "Contained", note: "It was contained now." }], ["details", { title: "Another" }], ["lead", { memberId: x.who.eve.id }], ["people", { add: [x.who.eve.id] }], ["restrict", {}], ["unrestrict", { why: "Open it again now" }], ["aware", { at: 1, why: "Known earlier than that" }], ["personal-data", { answer: "yes", why: "There was some data" }],
      ["attach", { kind: "risk", id: "R-1" }], ["detach", { kind: "risk", id: "R-1" }], ["decide", { outcome: x.NONE, reasons: x.reasons }], ["ask-decision", { why: "Look at it again" }], ["notice", { recipient: "other", name: "Tell", source: "Contract" }], ["review", { impact: "None at all here" }], ["action", {}], ["close", {}], ["not-incident", { why: "It was nothing at all" }], ["merge", { into: "INC-1", why: "The same as before" }]];
    for (const [op, b] of more) await no(x, "finn", id, op, b, 403, /Only|decides? this|Company Admin/);
  });
  it("restricting, lifting it, and who names people then", async () => {
    const x = await incidentWorld(["ada", "rosa", "omar", "ana", "eve"]); const id = await x.investigated("ana"); await no(x, "rosa", id, "restrict", {}, 403, /lead or a Company Admin/); await no(x, "ada", id, "unrestrict", { why: "Nothing to hide here" }, 403, /not restricted/);
    await x.did("rosa", id, "people", { add: [x.who.rosa.id] }); await x.did("ana", id, "restrict"); await no(x, "ada", id, "restrict", {}, 403, /already/); expect((await x.get("omar", `ws/incidents/${id}`)).status).toBe(404);
    await no(x, "rosa", id, "people", { add: [x.who.omar.id] }, 403, /only its lead or a Company Admin/); await x.did("ana", id, "people", { add: [x.who.omar.id] }); await no(x, "ana", id, "unrestrict", { why: "Nothing to hide here" }, 403, /Only a Company Admin/); await no(x, "ada", id, "unrestrict", { why: "ok" }, 400, /reason/);
    await x.did("ada", id, "unrestrict", { why: "Nothing to hide here" }); expect((await x.view("rosa", id)).restricted).toBe(false);
  });
  it("not an incident: early, by one manager, and never with personal data, a sent notice or a decision", async () => {
    const x = await incidentWorld(["ada", "ben", "rosa", "eve"]); const a = await x.report(); await no(x, "rosa", a, "not-incident", { why: "no" }, 400, /reason/); const yes = await x.report("eve", { personalData: "yes" }); await no(x, "ada", yes, "not-incident", { why: "It was nothing at all" }, 403, /Personal data was involved/);
    await x.did("rosa", a, "not-incident", { why: "It was nothing at all" }); expect(await x.view("ada", a)).toMatchObject({ status: "Not an incident", closedBy: "Rosa Owner", outcome: "It was nothing at all" });
    const late = await x.investigated("rosa"); await no(x, "ada", late, "not-incident", { why: "It was nothing at all" }, 403, /investigation has started/); await no(x, "ada", a, "note", { text: "One more thing" }, 403, /no longer changes/);
    const d = await x.report(); await x.did("ada", d, "move", { to: "Triage" }); await x.did("ben", d, "decide", { outcome: x.NONE, reasons: x.reasons }); await no(x, "ada", d, "not-incident", { why: "It was nothing at all" }, 403, /decision exists/);
  });
  it("merging joins two open incidents the person sees, settles what was open, and keeps who led the first", async () => {
    const x = await incidentWorld(["ada", "ben", "rosa", "omar", "eve"]); const a = await x.investigated("rosa"), b = await x.investigated("omar"); const why = "They are the same thing."; const shut = await x.report("eve", { restricted: true });
    await no(x, "omar", a, "merge", { into: shut, why }, 400, /open incident you can see/); await no(x, "omar", a, "merge", { into: "INC-99", why }, 400, /open incident you can see/); await no(x, "ada", a, "merge", { into: a, why }, 400, /another incident/); await no(x, "ada", a, "merge", { into: b, why: "" }, 400, /reason/);
    await x.did("ada", a, "merge", { into: b, why }); const was = await x.view("ada", a); expect(was).toMatchObject({ status: "Merged", mergedInto: { id: b, opens: true } }); expect(was.notices.map((n) => n.status)).toEqual(["Not needed"]); expect(was.notices[0].waivedWhy).toContain(b); expect((await x.view("ada", b)).events.some((e) => e.code === "merged.in")).toBe(true);
    await no(x, "rosa", b, "decide", { outcome: x.NONE, reasons: x.reasons }, 403, /you led this incident/); await no(x, "ada", b, "merge", { into: a, why }, 400, /no longer open/);
    const yes = await x.report("eve", { personalData: "yes" }), none = await x.report("eve", { personalData: "no" }); await no(x, "ada", yes, "merge", { into: none, why }, 400, /says it was not/); await x.did("ben", b, "decide", { outcome: x.NONE, reasons: x.reasons }); await no(x, "ada", b, "merge", { into: none, why }, 403, /decision was made/);
  });
});

describe("personal data, the time of awareness and the breach decision", () => {
  it("the answer goes to yes by a handler; to no only early, by a manager with a reason", async () => {
    const x = await incidentWorld(["ada", "ben", "rosa", "ana", "eve"]); const a = await x.report(); await x.did("ada", a, "move", { to: "Triage" }); await no(x, "ada", a, "personal-data", { answer: "no" }, 400, /reason/); await no(x, "ada", a, "personal-data", { answer: "unknown" }, 400, /yes or no/);
    await x.did("ada", a, "personal-data", { answer: "no", why: "The laptop was brand new." }); let v = await x.view("ada", a); expect(v.breach).toMatchObject({ open: false, missing: false }); expect(v.notices.map((n) => n.status)).toEqual(["Not needed"]); await no(x, "ada", a, "assessment", { people: "x" }, 403, /nothing to assess/); await no(x, "ben", a, "decide", { outcome: x.NONE, reasons: x.reasons }, 403, /nothing to assess/);
    await no(x, "ada", a, "personal-data", { answer: "yes" }, 400, /reason/); await x.did("ada", a, "personal-data", { answer: "yes", why: "It was not new after all." }); v = await x.view("ada", a); expect(v.breach).toMatchObject({ open: true, missing: true }); await no(x, "ada", a, "personal-data", { answer: "no", why: "It was brand new again." }, 403, /Only the breach decision/);
    const b = await x.investigated("ana"); await no(x, "ada", b, "personal-data", { answer: "no", why: "The laptop was brand new." }, 403, /Only the breach decision/); await x.did("ana", b, "personal-data", { answer: "yes", why: "A list was found on it." });
  });
  it("a later time of awareness is not the lead's to set; open deadlines move with it", async () => {
    const x = await incidentWorld(["ada", "ben", "rosa", "ana", "eve"]); const id = await x.investigated("rosa"); const at = (await x.view("ada", id)).awareAt; const due = (await x.view("ada", id)).notices[0].dueAt!; expect(due).toBe(at + 48 * H);
    await no(x, "rosa", id, "aware", { at: at + 500, why: "We only knew it later." }, 403, /lead cannot set it/); await no(x, "ada", id, "aware", { at: x.w.clock + H, why: "We only knew it later." }, 400, /future/); await no(x, "ada", id, "aware", { at: at - H, why: "" }, 400, /reason/); await no(x, "ada", id, "aware", { at: "now", why: "We only knew it later." }, 400, /valid date/);
    await x.did("rosa", id, "aware", { at: at - 10 * H, why: "It was seen the day before." }); await x.did("ada", id, "aware", { at: at - 9 * H, why: "We only knew it later." }); expect((await x.view("ada", id)).notices[0].dueAt).toBe(due - 9 * H);
    const n = (await x.view("ada", id)).notices[0].id; await x.did("rosa", id, "notice-sent", { noticeId: n, sentAt: at - 8 * H, channel: "Email" }); await no(x, "ada", id, "aware", { at: at - H, why: "We only knew it later." }, 403, /already sent before/);
  });
  it("by duty: the Privacy Officer, else the Compliance Lead, else another Company Admin; never the lead; whoever decides is named and told", async () => {
    const x = await incidentWorld(); x.duty("finn", "privacy_officer"); x.duty("ana", "compliance_lead"); const id = await x.investigated("rosa", { restricted: false }); expect(x.tell("finn", /Decide whether the incident INC-1/)).toHaveLength(1); expect(x.outbox.some((m) => m.to === x.who.finn.email && /decide/.test(m.subject))).toBe(true);
    const named = await x.view("finn", id); expect(named.named.map((m) => m.name)).toEqual(["Finn Member"]); expect(named.breach.deciders).toMatch(/Finn Member can decide, as Privacy Officer/); await no(x, "ben", id, "decide", { outcome: x.NONE, reasons: x.reasons }, 403, /Privacy Officer decides this: Finn Member/);
    await no(x, "finn", id, "decide", { outcome: x.NONE, reasons: "short" }, 400, /reasons/); await no(x, "finn", id, "decide", { outcome: { ...x.NONE, people: true }, reasons: x.reasons }, 400, /tells nobody/); await no(x, "finn", id, "decide", { outcome: { breach: "yes" }, reasons: x.reasons }, 400, /Say whether/);
    expect(await x.did("finn", id, "decide", { outcome: x.BREACH, reasons: x.reasons })).toMatchObject({ status: "Recorded" }); const v = await x.view("ada", id); expect(v.decisions[0]).toMatchObject({ decider: "Finn Member", as: "privacy_officer", setting: "duty", fallbackWhy: null, inForce: true });
    expect(v.notices.map((n) => [n.recipient, n.status])).toEqual([["customers", "Not needed"], ["authority", "Due"]]); expect(x.tell("rosa", /There is a breach decision/)).toHaveLength(1);
    x.duty("finn"); const led = await x.investigated("finn"); x.duty("finn", "privacy_officer"); await no(x, "finn", led, "decide", { outcome: x.NONE, reasons: x.reasons }, 403, /you lead this incident/); expect((await x.view("ana", led)).breach.deciders).toMatch(/Ana Analyst or .*can decide, as Compliance Lead. The only Privacy Officer leads/);
    await x.did("ana", led, "decide", { outcome: x.NONE, reasons: x.reasons }); expect((await x.view("ada", led)).decisions[0].fallbackWhy).toMatch(/only Privacy Officer leads/);
  });
  it("any other Company Admin, when the company chose that", async () => {
    const x = await incidentWorld(["ada", "ben", "rosa", "finn", "eve"]); x.duty("finn", "privacy_officer"); await x.setting("admin"); const id = await x.investigated("ada", { restricted: true }); expect((await x.get("finn", `ws/incidents/${id}`)).status).toBe(404); await no(x, "ada", id, "decide", { outcome: x.NONE, reasons: x.reasons }, 403, /you lead/);
    await x.did("ben", id, "decide", { outcome: x.NONE, reasons: x.reasons }); const again = await x.investigated("ada"); x.leave("ben"); expect((await x.view("ada", again)).breach).toMatchObject({ nobody: true, deciders: expect.stringMatching(/Nobody can decide/) });
  });
  it("asks for a fresh confirmation only from somebody who may decide, and for this incident only", async () => {
    const x = await incidentWorld(["ada", "ben", "rosa", "eve"]); const id = await x.investigated("rosa"), other = await x.investigated("rosa"); const b = { outcome: x.NONE, reasons: x.reasons }; const say = (by: Name, i: string, more = {}) => x.plain("POST", `ws/incidents/${i}/decide`, { ...b, ...more }, x.who[by].cookie);
    expect(body<{ code?: string }>(await say("rosa", id)).code).toBeUndefined(); const r = await say("ben", id); expect(r.status).toBe(403); expect(r.body).toMatchObject({ code: "STEP_UP_REQUIRED", purpose: "incident.decide:i-inc-1" }); expect((await x.view("ada", id)).decisions).toEqual([]);
    const { mintStepUp } = await import("./confirmedHandle"); const token = await mintStepUp(x.d, x.who.ben.cookie, "incident.decide:i-inc-1"); expect((await say("ben", other, { stepUp: token })).status).toBe(403); const good = await mintStepUp(x.d, x.who.ben.cookie, "incident.decide:i-inc-1"); expect((await say("ben", id, { stepUp: good })).status).toBe(200);
    expect((await say("ben", id, { stepUp: good })).status).toBe(403);
  });
  it("a later decision replaces the earlier one; both stay and nothing can change them", async () => {
    const x = await incidentWorld(["ada", "ben", "rosa", "eve"]); const id = await x.investigated("rosa"); await no(x, "rosa", id, "ask-decision", { why: "There is something new." }, 403, /no decision yet/); await x.did("ben", id, "decide", { outcome: x.BREACH, reasons: x.reasons }); await no(x, "rosa", id, "ask-decision", { why: "" }, 400, /reason/); const before = x.tell("ben", /new breach decision/).length;
    await x.did("rosa", id, "ask-decision", { why: "There is something new." }); expect(x.tell("ben", /new breach decision/)).toHaveLength(before + 1); await x.did("ada", id, "decide", { outcome: x.NONE, reasons: "The disk was found and it was empty." });
    const v = await x.view("ada", id); expect(v.decisions.map((d) => [d.id, d.inForce, d.supersedes])).toEqual([[`${id}.d2`, true, `${id}.d1`], [`${id}.d1`, false, null]]); expect(v.notices.every((n) => n.status === "Not needed")).toBe(true);
    for (const [kind, rid] of [["incident-decision", `${id}.d1`], ["incident-event", `${id}.e1`]]) { await expect(x.d.ws.tx(x.system(x.NORTH), x.w.clock, (t) => t.update(kind, rid, {}, 1))).rejects.toThrow(/kept as it was written/); await expect(x.d.ws.tx(x.system(x.NORTH), x.w.clock, (t) => t.remove(kind, rid, 1))).rejects.toThrow(/kept/); }
  });
});

describe("a report that says that personal data was involved (owner decision 83)", () => {
  it("has its deadlines at once, in the same write, and its reporter learns nothing of them", async () => {
    const x = await incidentWorld(["ada", "ben", "rosa", "eve"]); const r = await x.post("eve", "ws/incident-reports", { title: SECRET, description: "A synthetic laptop was taken from a desk.", noticedAt: x.w.clock - 5 * H, personalData: "yes", restricted: false }); const id = body<{ id: string }>(r).id; expect(Object.keys(body<object>(r)).sort()).toEqual(["id", "text"]);
    const v = await x.view("rosa", id); expect(v).toMatchObject({ status: "Reported", leadId: null }); expect(v.notices).toEqual([expect.objectContaining({ id: `${id}.n1`, ruleId: "NR-0", status: "Waiting for decision", dueAt: v.awareAt + 48 * H })]); expect(v.awareAt).toBe(x.w.clock - 5 * H); expect(x.tell("rosa", /A new incident was reported.*First deadline: /)).toHaveLength(1);
    expect(JSON.stringify([r.body, await x.receipt("eve", id)])).not.toMatch(/notice|deadline|NR-0|due/i); expect(body<{ rows: { id: string; nextDueAt: number }[] }>(await x.get("ada", "ws/query/incidents")).rows.find((k) => k.id === id)!.nextDueAt).toBe(v.awareAt + 48 * H);
    await x.did("ada", id, "move", { to: "Triage" }); expect((await x.view("ada", id)).notices).toHaveLength(1); await x.did("ada", id, "details", { severity: "Critical", type: "Other" }); expect((await x.view("ada", id)).notices.map((n) => [n.id, n.status])).toEqual([[`${id}.n1`, "Due"]]);
  });
  it("gets them when the answer becomes yes before the triage; any other answer waits for it", async () => {
    const x = await incidentWorld(["ada", "ben", "rosa", "eve"]); for (const personalData of ["unknown", "no"]) expect((await x.view("ada", await x.report("eve", { personalData }))).notices, personalData).toEqual([]);
    const id = await x.report("eve"); await x.did("rosa", id, "personal-data", { answer: "yes", why: "The laptop held synthetic names." }); expect(await x.view("rosa", id)).toMatchObject({ status: "Reported", notices: [{ ruleId: "NR-0", status: "Waiting for decision" }] });
  });
  it("a notice can be recorded as sent before the triage; then it is neither no incident nor merged away", async () => {
    const x = await incidentWorld(["ada", "ben", "rosa", "eve"]); const id = await x.report("eve", { personalData: "yes" }); await no(x, "eve", id, "notice-sent", { noticeId: `${id}.n1`, sentAt: x.w.clock, channel: "Email" }, 404, /not found/i); await x.did("rosa", id, "notice-sent", { noticeId: `${id}.n1`, sentAt: x.w.clock, channel: "Email" }); expect(await x.view("rosa", id)).toMatchObject({ status: "Reported", notices: [{ state: "Sent" }] });
    const other = await x.investigated("rosa"); expect((await x.op("ada", id, "merge", { into: other, why: "They are the same thing." })).status).toBe(403); await x.did("ada", id, "move", { to: "Triage" }); expect((await x.view("ada", id)).notices).toHaveLength(1);
  });
  it("merging it settles its open notice, as after the triage", async () => {
    const x = await incidentWorld(["ada", "ben", "rosa", "eve"]); const into = await x.investigated("rosa"), id = await x.report("eve", { personalData: "yes", noticedAt: x.w.clock - 9 * H }); await x.did("ada", id, "merge", { into, why: "They are the same thing." }); const v = await x.view("ada", id); expect(v).toMatchObject({ status: "Merged" }); expect(v.notices.map((n) => n.status)).toEqual(["Not needed"]); const w = await x.view("ada", into); expect(w.notices.filter((n) => n.ruleId === "NR-0")).toEqual([expect.objectContaining({ dueAt: x.w.clock - 9 * H + 48 * H })]);
  });
});

describe("notices, links and the review", () => {
  it("a rule's notice runs from the start; a severe incident makes it due; sending is recorded, later sends too", async () => {
    const x = await incidentWorld(["ada", "ben", "rosa", "ana", "eve"]); const id = await x.investigated("ana"); let n = (await x.view("ana", id)).notices[0]; expect(n).toMatchObject({ ruleId: "NR-0", status: "Waiting for decision", waiting: true }); await no(x, "ada", id, "notice-waive", { noticeId: n.id, why: "We do not need this." }, 403, /breach decision settles/);
    await x.did("ana", id, "details", { severity: "Critical" }); n = (await x.view("ana", id)).notices[0]; expect(n.status).toBe("Due"); await no(x, "ana", id, "notice-waive", { noticeId: n.id, why: "We do not need this." }, 403, /Only a Company Admin/); await no(x, "ada", id, "notice-waive", { noticeId: n.id, why: "We do not need this." }, 403, /breach decision settles/); await no(x, "ada", id, "notice-sent", { noticeId: "INC-9.n1", sentAt: 1, channel: "Email" }, 404, /Notice not found/);
    const aware = (await x.view("ana", id)).awareAt; await no(x, "ana", id, "notice-sent", { noticeId: n.id, sentAt: aware - H, channel: "Email" }, 400, /cannot be before/); await no(x, "ana", id, "notice-sent", { noticeId: n.id, sentAt: x.w.clock + H, channel: "Email" }, 400, /future/); await no(x, "ana", id, "notice-sent", { noticeId: n.id, sentAt: x.w.clock, channel: "" }, 400, /How it was sent/); await no(x, "ada", id, "notice-sent", { noticeId: n.id, sentAt: x.w.clock, channel: "Email", evidenceId: "E-9" }, 404, /Evidence not found/);
    await x.later(51 * H); await x.did("ana", id, "notice-sent", { noticeId: n.id, sentAt: aware + 49 * H, channel: "Email", reference: "REF-1" }); await x.did("ada", id, "notice-sent", { noticeId: n.id, sentAt: aware + 50 * H, channel: "Phone", note: "They asked for more." });
    n = (await x.view("ana", id)).notices[0]; expect(n.state).toBe("Sent late"); expect(n.sends.map((s) => [s.channel, s.late, s.by])).toEqual([["Email", true, "Ana Analyst"], ["Phone", false, "Ada Admin"]]); await no(x, "ada", id, "notice-waive", { noticeId: n.id, why: "We do not need this." }, 403, /already sent/);
  });
  it("one added by hand, also from a contract commitment; a manager who does not lead sets it aside", async () => {
    const x = await incidentWorld(["ada", "ben", "rosa", "ana", "eve"]); const id = await x.investigated("rosa"); const f = { recipient: "customers", name: "Tell Globex Test", hours: 24, source: "Globex contract" }; await no(x, "ada", id, "notice", { ...f, hours: 0 }, 400, /whole number/); await no(x, "ada", id, "notice", { ...f, dueAt: x.w.clock + H }, 400, /not both/); await no(x, "ada", id, "notice", { ...f, commitmentId: "CM-1" }, 404, /Commitment not found/);
    await x.post("ada", "ws/commitments", { name: "Globex", detail: "24 hours" }); const { noticeId } = await x.did("rosa", id, "notice", { ...f, commitmentId: "CM-1" }); expect((await x.view("ada", id)).notices.find((n) => n.id === noticeId)).toMatchObject({ commitmentId: "CM-1", status: "Due" });
    await no(x, "rosa", id, "notice-waive", { noticeId, why: "We do not need this." }, 403, /You lead this incident/); await x.did("ada", id, "notice-waive", { noticeId, why: "We do not need this." }); await no(x, "ada", id, "notice-sent", { noticeId, sentAt: x.w.clock, channel: "Email" }, 403, /not needed/);
    await x.did("ben", id, "decide", { outcome: x.BREACH, reasons: x.reasons }); const asked = (await x.view("ada", id)).notices.find((n) => n.recipient === "authority")!; await no(x, "ada", id, "notice-waive", { noticeId: asked.id, why: "We do not need this." }, 403, /breach decision asks/);
  });
  it("links only records the person's role opens, once", async () => {
    const x = await incidentWorld(["ada", "ben", "rosa", "finn", "eve"]); const id = await x.investigated("finn"); await x.d.ws.tx(x.system(x.NORTH), x.w.clock, (t) => t.insert("risk", "R-1", { id: "R-1", title: "Synthetic risk" }));
    await no(x, "finn", id, "attach", { kind: "risk", id: "R-1" }, 404, /Record not found/); await no(x, "ada", id, "attach", { kind: "risk", id: "R-9" }, 404, /Record not found/); await no(x, "ada", id, "attach", { kind: "person", id: "R-1" }, 400, /Choose a record/); await x.did("rosa", id, "attach", { kind: "risk", id: "R-1" }); await no(x, "ada", id, "attach", { kind: "risk", id: "R-1" }, 400, /already linked/);
    expect((await x.view("finn", id)).links[0]).toMatchObject({ id: "R-1", name: null, opens: false }); await no(x, "ada", id, "detach", { kind: "risk", id: "R-9" }, 400, /not linked/); await x.did("finn", id, "detach", { kind: "risk", id: "R-1" }); expect((await x.view("ada", id)).links).toEqual([]);
  });
  it("the review and its actions only in review; an action is an issue that names the incident", async () => {
    const x = await incidentWorld(["ada", "ben", "rosa", "ana", "aud", "eve"]); const early = await x.investigated("rosa"); await no(x, "rosa", early, "review", { impact: "Nobody was harmed." }, 403, /Start the review/); await no(x, "rosa", early, "action", {}, 403, /Start the review/); const id = await x.reviewed("rosa");
    await no(x, "rosa", id, "review", { impact: "short" }, 400, /at least/); await no(x, "rosa", id, "review", {}, 400, /Nothing to change/); await no(x, "rosa", id, "review", { other: "x" }, 400, /Unknown/); const a = { title: "Lock the desks", severity: "High", ownerId: x.who.ana.id, dueDate: "2027-03-01" };
    await no(x, "rosa", id, "action", { ...a, ownerId: "" }, 400, /who does it/); await no(x, "rosa", id, "action", { ...a, ownerId: x.who.aud.id }, 400, /./); await no(x, "rosa", id, "action", { ...a, ownerId: x.who.cara.id }, 400, /active member/); await no(x, "rosa", id, "action", { ...a, dueDate: "soon" }, 400, /due date/);
    const { issueId } = await x.did("rosa", id, "action", a); const v = await x.view("ada", id); expect(v.actions).toEqual([{ id: issueId, title: "Lock the desks", status: "Open", dueDate: "2027-03-01", opens: true }]); await no(x, "rosa", id, "detach", { kind: "issue", id: issueId }, 400, /stays on the incident/);
    const issue = await x.d.ws.tx(x.system(x.NORTH), x.w.clock, (t) => t.get<{ source: string; ownerId: string }>("issue", issueId)); expect(issue!.data).toMatchObject({ source: id, ownerId: x.who.ana.id }); expect(x.tell("ana", new RegExp(issueId))).toHaveLength(1);
  });
});

describe("two people at once", () => {
  it("a change made on an older copy is refused, for every operation, and nothing of it is kept", async () => {
    const x = await incidentWorld(["ada", "ben", "rosa", "eve"]); const id = await x.investigated("rosa"); const v = (await x.view("ada", id))._v; const { handle } = await import("./confirmedHandle"); const { COOKIE } = await import("@/server/core");
    const at = (by: Name, op: string, b: Record<string, unknown>, version: number) => handle(x.d, { method: "POST", path: ["ws", "incidents", id, op], body: b, ip: "198.51.100.7", cookies: { [COOKIE]: x.who[by].cookie }, headers: { origin: "https://app.example.test", "content-type": "application/json", "x-record-version": String(version) } });
    const both = await Promise.all([at("ada", "details", { title: "From Ada" }, v), at("rosa", "details", { title: "From Rosa" }, v)]); expect(both.map((r) => r.status).sort()).toEqual([200, 409]); expect(error(both.find((r) => r.status === 409)!)).toBe(STALE_COPY); const now = await x.view("ada", id); expect(now._v).toBe(v + 1); expect(now.events.filter((e) => e.code === "details.changed" && /title/.test(e.text))).toHaveLength(1);
    for (const [op, b] of [["note", { text: "A note" }], ["decide", { outcome: x.NONE, reasons: x.reasons }], ["move", { to: "Contained", note: "It was contained." }], ["lead", { memberId: x.who.ada.id }]] as const) expect((await at("ben", op, b, v)).status, op).toBe(409);
    expect(await x.view("ada", id)).toMatchObject({ _v: v + 1, decisions: [], status: "Investigating" });
  });
  it("changes without a version queue up: every entry has its own number", async () => {
    const x = await incidentWorld(["ada", "ben", "rosa", "eve"]); const id = await x.report(); const r = await Promise.all(Array.from({ length: 12 }, (_, i) => x.op((["ada", "ben", "rosa"] as const)[i % 3], id, "note", { text: `Note ${i}` }))); expect(r.every((k) => k.status === 200)).toBe(true);
    const v = await x.view("ada", id); expect(v.events.map((e) => e.n)).toEqual([13, 12, 11, 10, 9, 8, 7, 6, 5, 4, 3, 2, 1]); expect(new Set(r.map((k) => body<{ version: number }>(k).version)).size).toBe(12);
  });
  it("the timeline goes on page by page", async () => {
    const x = await incidentWorld(["ada", "eve"]); const id = await x.report(); for (let i = 0; i < 52; i++) await x.did("ada", id, "note", { text: `Note ${i}` }); const one = await x.view("ada", id); expect(one.events).toHaveLength(50); expect(one.eventsNext).toBe(4);
    const two = await x.view("ada", id, `?eventsBefore=${one.eventsNext}`); expect(two.events.map((e) => e.n)).toEqual([3, 2, 1]); expect(two.eventsNext).toBeNull(); expect((await x.view("ada", id, "?eventsBefore=-4")).events).toHaveLength(50);
  });
});
