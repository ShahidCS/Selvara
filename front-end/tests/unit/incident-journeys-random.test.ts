import { expect, it, vi } from "vitest";
import { body, error, incidentWorld, type Name } from "./incidentWorld";
import { asIncident, isFinal, seesIncident, type Incident, type IncidentDecision, type IncidentNotice, type IncidentStatus } from "@/lib/incidents";
import { breachDeciders, currentDecision } from "@/lib/incidentDecision";
import { confirmRule, isOpenNotice, newRule, rulesInForce, rulesOf, type IncidentRule } from "@/lib/incidentRules";
import { dutiesOf } from "@/lib/duties";
import { sweepIncidents } from "@/server/ws/incidents";

/* Incidents on the server, in random order (SOD_MATRIX section 41): many people do many things, allowed or not, and after each step nothing that must always
   be true is broken. Every sequence comes from its seed, so a failure comes again: its message is the whole sequence. Synthetic people only. */
const H = 3600_000, WHY = "A good reason for it.", FIRST = 30, SEEDS = 24, STEPS = 60;
const COMPANIES: Name[][] = [["ada", "rosa"], ["ada", "ben"], ["ada", "ben", "rosa"], ["ada", "rosa", "finn"], ["ada", "ben", "finn"], ["ada", "ben", "rosa", "omar", "ana", "finn"]];
const LEADS = ["admin", "owner", "analyst", "employee"];
const NEXT: Partial<Record<IncidentStatus, string>> = { Reported: "Triage", Triage: "Investigating", Investigating: "Contained", Contained: "Recovered", Recovered: "In review", "In review": "Investigating" };
const random = (seed: number) => () => { seed = (seed + 0x6d2b79f5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
interface Snap { x: Incident; notices: IncidentNotice[]; decisions: IncidentDecision[] }

async function journey(seed: number): Promise<{ done: string[]; log: string[]; broken: string[]; early: number }> {
  const r = random(seed), pick = <T,>(xs: readonly T[]): T => xs[Math.floor(r() * xs.length)], chance = (p: number) => r() < p; const people = COMPANIES[seed % COMPANIES.length];
  const x = await incidentWorld(people); const setting = pick(["duty", "admin", "two"] as const), regulated = chance(0.35), tier = regulated ? "regulated" : "standard"; await x.setting(setting); if (regulated) x.regulated();
  const log = [`seed ${seed}: ${people.join(", ")}; ${setting}, ${tier}`], done: string[] = [], broken: string[] = []; const names = new Map(people.map((n) => [x.who[n].id, n])); const roleOf = (n: Name) => x.dir.memberships.find((m) => m.userId === x.who[n].id && m.tenantId === x.NORTH)!;
  const officer = chance(0.7) ? pick(people) : null; if (officer) { x.duty(officer, "privacy_officer"); log.push(`${officer} is Privacy Officer`); }
  // one more rule of the company in every other sequence, confirmed before anything is reported
  const more: IncidentRule[] = seed % 2 ? [confirmRule(newRule("NR-1", { name: "Tell the authority", recipient: "authority", recipientName: "Authority", hours: 72, personalData: true, minSeverity: null, source: "Our policy" }, ""), { id: "", name: "Counsel" }, x.w.clock)] : []; if (more.length) log.push("with rule NR-1");
  await x.d.ws.tx(x.system(x.NORTH), x.w.clock, async (t) => { for (const k of more) await t.insert("incident-rule", k.id, k); }); const byData = rulesInForce(rulesOf(more)).filter((k) => k.personalData);
  const members = () => people.map((n) => ({ id: x.who[n].id, name: n, role: roleOf(n).role, active: true, duties: dutiesOf(roleOf(n).role, roleOf(n).duties ?? [], tier).effective }));
  const read = () => x.d.ws.tx(x.system(x.NORTH), x.w.clock, async (t) => {
    const notices = (await t.find<IncidentNotice>("incident-notice", {})).map((k) => k.data), decisions = (await t.find<IncidentDecision>("incident-decision", {})).map((k) => k.data); const of = <T extends { incidentId: string }>(xs: T[], id: string) => xs.filter((k) => k.incidentId === id);
    return { all: new Map((await t.find<Record<string, unknown>>("incident", {})).map((k): [string, Snap] => [k.id, structuredClone({ x: asIncident(k.data), notices: of(notices, k.id), decisions: of(decisions, k.id) })])), asked: structuredClone(await t.pendingApprovals(["incident.close", "incident.breach"], false, 50)) }; });
  let early = 0; const led = new Map<string, Set<string>>(), yes = new Set<string>(); let was = await read();
  for (let i = 0; i < STEPS; i++) {
    const open = [...was.all.values()].filter((k) => !isFinal(k.x.status)).map((k) => k.x.id); const by = chance(0.6) ? pick(people.filter((n) => ["admin", "owner"].includes(roleOf(n).role))) : pick(people); let op: string, id = "", r1: Awaited<ReturnType<typeof x.op>>; let what: unknown = null;
    if (!open.length || (open.length < 4 && chance(0.15))) { op = "report"; what = { personalData: pick(["yes", "unknown", "no"]), restricted: chance(0.3) }; r1 = await x.post(by, "ws/incident-reports", { title: "A synthetic title", description: "A synthetic description.", noticedAt: x.w.clock - Math.floor(r() * 40) * H, ...(what as object) }); }
    else if (was.asked.length && chance(0.3)) { const a = pick(was.asked); op = `${pick(["approve", "approve", "approve", "reject", "withdraw"])}`; id = a.subject ?? ""; what = a.kind; r1 = await x.decide(by, a.id, op as "approve"); }
    else if (chance(0.04)) { const n = pick(people), on = chance(0.5); op = on ? "duty" : "duty taken"; what = n; if (on) { x.duty(n, "privacy_officer"); r1 = { status: 200, body: {} } as unknown as typeof r1; } else r1 = await x.post(by, `team/members/${x.who[n].id}/duties`, { duty: "privacy_officer", on }); }
    else {
      id = pick(open); const s = was.all.get(id)!, n = s.notices.find((k) => isOpenNotice(k)) ?? s.notices[0], review = s.x.status === "In review"; const breach = chance(0.5), someone = x.who[pick(people)].id;
      op = s.x.status === "Investigating" && open.length > 1 && chance(0.25) ? "merge" : s.x.status === "Triage" && chance(0.6) ? (!s.x.severity ? "details" : !s.x.leadId ? "lead" : "move") : review && chance(0.8) ? (!s.x.impact ? "review" : s.x.personalData !== "no" && !currentDecision(s.decisions) ? "decide" : n && isOpenNotice(n) ? "notice-sent" : "close")
        : pick(["move", "move", "move", "details", "lead", "lead", "decide", "decide", "personal-data", "aware", "notice", "notice-sent", "notice-waive", "notice-waive", "merge", "merge", "not-incident", "people", "restrict", "ask-decision"]);
      what = ({ move: { to: NEXT[s.x.status], note: "A note that is long enough." }, details: { severity: pick(["Low", "High"]), type: "Other" }, lead: { memberId: someone }, decide: { outcome: { breach, authority: breach && chance(0.5), people: false, customers: breach && chance(0.5) }, reasons: x.reasons }, "personal-data": { answer: pick(["yes", "no"]), why: WHY },
        aware: { at: Math.min(x.w.clock, s.x.awareAt + (chance(0.5) ? -1 : 1) * Math.floor(r() * 30) * H), why: WHY }, notice: { recipient: pick(["authority", "other"]), name: "By hand", hours: 24, source: "By hand" }, "notice-sent": { noticeId: n?.id, sentAt: x.w.clock, channel: "Email" }, "notice-waive": { noticeId: n?.id, why: WHY }, merge: { into: pick(open), why: WHY }, "not-incident": { why: WHY },
        people: { remove: [someone] }, review: { impact: "Nobody was harmed.", rootCause: "The desk was open.", lessons: "Lock the desks.", noActionsWhy: "They are locked now." }, close: { kind: "Resolved", text: "It was handled well." }, "ask-decision": { why: WHY } } as Record<string, unknown>)[op] ?? {};
      r1 = await x.op(by, id, op, what as Record<string, unknown>);
    }
    const line = `${by} ${op} ${id} ${JSON.stringify(what)}`.replace(/[0-9a-f]{8}-[0-9a-f-]{27}/g, (u) => names.get(u) ?? u); const bad = (why: string) => broken.push(`${why}, after: ${line}`);
    if (r1.status >= 500) bad(`an error ${error(r1)}`); if (r1.status !== 200) continue; log.push(line); done.push(op); if (op === "notice-sent" && was.all.get(id)?.x.status === "Reported") early++; if (op === "duty") await x.get("ada", "ws/data/actionable"); if (chance(0.1)) await x.later(pick([1, 5]) * H); await sweepIncidents(x.d, x.system(x.NORTH));
    const now = await read(), ms = members(), me = x.who[by].id;
    for (const [I, s] of now.all) {
      const p = was.all.get(I), y = s.x, decided = currentDecision(s.decisions), leads = led.get(I) ?? new Set<string>(); led.set(I, leads); if (y.leadId && ["Investigating", "Contained", "Recovered", "In review", "Closed"].includes(y.status)) leads.add(y.leadId);
      if (y.status === "Merged" && p?.x.status !== "Merged") { const to = led.get(y.mergedInto!) ?? new Set<string>(); led.set(y.mergedInto!, to); leads.forEach((u) => to.add(u)); }
      if ([...leads].some((u) => !y.ledIds.includes(u))) bad(`${I} forgot who led it`); if (y.personalData === "yes") yes.add(I); else if (yes.has(I)) bad(`${I} forgot its personal data`);
      for (const n of s.notices) { if (n.hours !== null && n.status !== "Not needed" && n.dueAt! > y.awareAt + n.hours * H) bad(`${n.id} is due too late`); if (isFinal(y.status) && isOpenNotice(n)) bad(`${I} ended with an open notice`); }
      if (p && s.decisions.length > p.decisions.length) { const d = decided!; for (const u of [d.deciderId, d.confirmedById]) if (u && leads.has(u)) bad(`${names.get(u)} led ${I} and decided`); if (d.setting === "two" && (!d.confirmedById || d.confirmedById === d.deciderId)) bad(`${I} was decided by one person`); }
      if (p && y.status === "Closed" && p.x.status !== "Closed" && (leads.has(me) || (y.personalData !== "no" && !decided))) bad(`${I} was closed by a lead or undecided`);
      if (p) for (const n of p.notices) { const k = s.notices.find((z) => z.id === n.id); if (!k) bad(`${n.id} is gone`); else if (op === "notice-waive" && k.status !== n.status && (leads.has(me) || (n.data && y.personalData !== "no" && !decided))) bad(`${n.id} was set aside before the decision or by a lead`); }
      if (y.personalData === "yes") for (const k of byData) { const ns = s.notices.filter((n) => n.ruleId === k.id); if (!ns.length || (y.status === "Reported" && (ns.length !== 1 || ns[0].status === "Not needed" || ns[0].dueAt !== y.awareAt + k.hours! * H))) bad(`${I} involves personal data without the deadline of ${k.id}`); } // also while it waits for triage
      if (y.status === "Reported" && y.personalData !== "yes" && s.notices.length) bad(`${I} has a notice before its triage`);
      if (isFinal(y.status)) { if (now.asked.some((a) => a.subject === I)) bad(`${I} ended while a request waits`); continue; }
      const due = s.notices.filter((n) => isOpenNotice(n) && n.dueAt !== null).map((n) => n.dueAt!); if ((due.length ? Math.min(...due) : null) !== y.nextDueAt) bad(`${I} has another next deadline`);
      if ((y.status !== "Reported" || y.personalData === "yes") && y.personalData !== "no" && !decided && s.notices.some((n) => n.data && n.status === "Not needed")) bad(`a notice about personal data is not needed on ${I}, which is undecided`);
      if (decided?.outcome.breach) for (const to of ["authority", "customers"] as const) if (decided.outcome[to] && !s.notices.some((n) => n.recipient === to && n.status !== "Not needed")) bad(`${I} has no notice to ${to}`);
      const d = breachDeciders(setting, ms, y); if (p && ["lead", "merge"].includes(op)) { const d0 = breachDeciders(setting, ms, p.x); if (d0.as !== null && d.as !== d0.as && (op === "merge" || d.as !== null || ms.some((m) => LEADS.includes(m.role) && breachDeciders(setting, ms, { ...p.x, leadId: m.id }).as === d0.as))) bad(`the decision on ${I} went from ${d0.as} to ${d.as}`); }
      if (y.status !== "Reported" && y.personalData !== "no" && !decided && d.deciders.length && !d.deciders.some((k) => seesIncident(ms.find((m) => m.id === k.id)!, y))) bad(`nobody who decides sees ${I}`);
    }
    if (chance(0.15)) { const n = pick(people), I = pick([...now.all.keys()]), m = ms.find((k) => k.name === n)!, y = now.all.get(I)!.x, g = await x.get(n, `ws/incidents/${I}`); if ((g.status === 200 && body<{ kind: string }>(g).kind === "record") !== seesIncident(m, y)) bad(`${n} reads ${I}: ${g.status}`); }
    if (broken.length) break; was = now;
  }
  return { done, log, broken, early };
}

it("keeps what must always be true through random journeys", async () => {
  for (const k of ["error", "warn", "log"] as const) vi.spyOn(console, k).mockImplementation(() => {}); const seen = new Set<string>(); let early = 0; // notices recorded as sent before the triage
  for (let seed = FIRST; seed < FIRST + SEEDS; seed++) { const j = await journey(seed); expect(j.broken.length ? [...j.broken, ...j.log].join("\n") : "").toBe(""); j.done.forEach((k) => seen.add(k)); early += j.early; }
  expect([...seen]).toEqual(expect.arrayContaining(["merge", "decide", "approve", "notice-waive", "close", "duty taken"])); expect(early).toBeGreaterThan(0); // so that the sequences reach what they are for
}, 30_000);
