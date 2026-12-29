/* Server-only. Control assurance jobs the scheduler keeps (phase 4c; ROLE_JOURNEYS_REVIEW.md section 13.4, jobs 1 and 3). Run daily, one
   company at a time, as "System", each job in its own unit of work (server/scheduler.ts).
   - Job 1, control test due: a manual test with a frequency (Controls › test › Frequency) is announced to the owners of the controls it
     covers 7 days before its next-due day and on the day. Seven days after it, still not recorded, it is Overdue: announced again, to the
     manager of each owner as well (Team & Rules › Members, migration 0044), or the company admins for an owner with no active manager.
     BP-004: more than 14 days after it (TEST_PASS_GRACE_DAYS), a Pass no longer counts: the test needs data and its controls follow. A Fail
     stays a Fail. The owner of several such tests gets one notice for them all.
     A test with a Pass that waits for sign-off is announced to the people who may sign it off instead, saying so, and they are reminded once
     a week while it waits (owner decision of 2026-12-29: it never lapses): one notice a run for each person, for all that wait for them.
     When that Pass is returned, the owners (and the managers, when it is overdue) hear with the next run of the stage the test is in.
   - Job 3, evidence validity: accepted evidence is dated when it is accepted (the company's validity for its type, Team & Rules ›
     Governance); older accepted items are dated here from their acceptance. Its collector and reviewer are told 30 and 7 days before the
     day; the owner of a control that leaves Pass is told as well. After it the evidence no longer supports a Pass: a manual test Pass that named it falls to Needs data (its controls follow), and a
     control set to Pass by hand that has no other unexpired independent evidence moves to Needs evidence.
   Every announcement goes once per day and stage (a `job-stamp`), and is in the company's audit log. Recommendations, for compliance review. */
import { isIntegrationTest, isoDayOf, passWaitsNote, runTestsBlock, TEST_PASS_GRACE_DAYS, testPassLapsed, testPassUntil, testSignoffNobodyText, testSignoffWaitsText } from "@/lib/rulesWs";
import { stamp, UNIT_MAX, unstamped } from "./jobStamp";
import { managerOf } from "@/lib/managers";
import { admins, stageOf, tell as tellAll } from "./reviewJobs";
import { readsModule } from "./ws/common";
import type { JobCtx } from "./scheduler";
import type { WsTx } from "./ws/store";
import { archivedControls, evidenceStopped, followTests, signersOf, tellLost, type Control, type Lost, type Test } from "./ws/assurance";
import { defaultValidUntil, type Evidence } from "./ws/evidence";

const DAY = 86_400_000;
/** Days before a test's next-due day at which it is announced (0: on the day); days after it at which it is Overdue. */
export const TEST_DUE = { before: [7, 0], overdueAfter: 7 } as const;
/** The most Passes one run takes away in a company, longest overdue first: the rest wait for the next run, so a large backlog (the first run
 *  after an upgrade) is not one unit of work too long to finish. */
export const LAPSES_PER_RUN = 300;
/** Days before accepted evidence stops counting at which its collector and reviewer are told. */
export const EVIDENCE_NOTICE = [30, 7] as const;
const daysTo = (iso: string, now: number) => Math.round((Date.parse(`${iso}T00:00:00Z`) - Date.parse(`${isoDayOf(now)}T00:00:00Z`)) / DAY);
const testLink = (id: string) => `/ws/controls/test/${encodeURIComponent(id)}`;

/** `text` and its link for the people who may open `mod` (Controls or Evidence), by their role or a duty; the others get no link, and `noPage`
 *  in place of the text when it would ask them for a step only that page has. */
async function tell(t: WsTx, c: JobCtx, mod: "controls" | "evidence", ids: readonly (string | undefined)[], text: string, link: string, noPage = text) {
  const opens = (id: string | undefined) => { const m = c.members.find((x) => x.id === id); return !!m && readsModule({ role: m.role, duties: [...(c.duties.get(m.id) ?? [])] }, mod); };
  await tellAll(t, c, ids.filter(opens), text, link); await tellAll(t, c, ids.filter((id) => !opens(id)), noPage);
}

async function ownersOf(t: WsTx, ids: readonly string[]): Promise<string[]> {
  const out: string[] = [];
  for (const id of ids) { const c = await t.get<Control>("control", id); if (c?.data.ownerId && !c.data.archived) out.push(c.data.ownerId); }
  return out;
}

/** Gap G4 (0044): who hears of overdue work besides its owners: each owner's manager; the company admins when an owner has no active
 *  manager, or when there is no owner at all. */
export function escalateTo(c: JobCtx, owners: readonly string[]): string[] {
  const facts = c.members.map((m) => ({ userId: m.id, role: m.role, status: "Active", manager: m.manager ?? null }));
  const out = new Set<string>(); let noManager = !owners.length;
  for (const o of owners) { const b = managerOf(facts, o); if (b) out.add(b); else noManager = true; }
  if (noManager) for (const a of admins(c)) out.add(a.id);
  return [...out];
}
/** Job 1: manual tests due in 7 days, due today, Overdue 7 days after, and a Pass that no longer counts 14 days after (BP-004). */
export async function controlTestDue(t: WsTx, c: JobCtx): Promise<number> {
  const due: Test[] = []; const held: Test[] = []; // held: a Pass waits for sign-off
  await t.scan<Test>("test", {}, (b) => { for (const { data: x } of b) if (!isIntegrationTest(x.id)) { if (x.nextDue) due.push(x); if (x.pending) held.push(x); } }, { batch: 500 });
  const gone = new Set((await archivedControls(t)).map((x) => x.id)); // BP-015: a test of archived controls only is not due
  if (gone.size) for (const l of [due, held]) l.splice(0, l.length, ...l.filter((x) => !x.controls.length || x.controls.some((id) => !gone.has(id))));
  due.sort((a, b) => a.nextDue!.localeCompare(b.nextDue!));
  let n = 0; let lapses = 0; const follow: string[] = []; const today = isoDayOf(t.now); const ask = new Set<Test>(); const lapsedOf = new Map<string, Test[]>(); // by owner, the tests whose Pass was taken away
  const keyOf = (x: Test) => { const day = x.nextDue!; if (daysTo(day, t.now) <= -TEST_DUE.overdueAfter) return `test-overdue.${x.id}.${day}`; const s = stageOf(day, t.now, TEST_DUE.before); return s === null ? null : `test-due.${x.id}.${day}.${s}`; };
  const fresh = new Set(await unstamped(t, due, keyOf)); // announced to the owners, or not yet
  // a stage reached while a Pass waits is stamped apart: when that Pass is returned, the test is unrecorded and the owners hear of the stage it is in
  const waitKeyOf = (x: Test) => { const k = x.pending ? keyOf(x) : null; return k && `${k}.waits`; };
  const freshWait = new Set(await unstamped(t, due.filter((x) => x.pending && fresh.has(x)), waitKeyOf));
  for (const x of due) {
    const day = x.nextDue!; const left = daysTo(day, t.now);
    const lapsed = testPassLapsed(x, today);
    if (lapsed && lapses < LAPSES_PER_RUN) { // whatever was announced before: read again, so a result recorded meanwhile is never overwritten
      const rec = await t.get<Test>("test", x.id);
      if (rec && testPassLapsed(rec.data, today)) {
        rec.data.result = "Needs data"; rec.data.note = `This Pass was due again on ${day} and no new result ${x.pending ? "was signed off" : "was recorded"} within ${TEST_PASS_GRACE_DAYS} days. ${x.pending ? passWaitsNote(passDay(x)) : "Test again."}`;
        await t.update("test", x.id, rec.data, rec.version); n++; lapses++;
        await t.audit("test.result.lapsed", `${x.id} ${x.name} (${x.cadence}): Pass → Needs data by System: due ${day}, no new result ${x.pending ? "signed off " : ""}within ${TEST_PASS_GRACE_DAYS} days${waitsText(x)}`, "Control", true);
        for (const o of new Set(await ownersOf(t, x.controls))) lapsedOf.set(o, [...(lapsedOf.get(o) ?? []), x]);
        follow.push(...x.controls);
      }
    }
    if (!(x.pending ? freshWait : fresh).has(x) || n - lapses >= UNIT_MAX) continue; // over the limit: the next run announces it
    await stamp(t, x.pending ? waitKeyOf(x)! : keyOf(x)!); n++;
    if (x.pending) ask.add(x); // recorded in time or late, it is not theirs to record: the people who may sign it off are told below
    if (left <= -TEST_DUE.overdueAfter) {
      await t.audit("test.overdue", `${x.id} ${x.name} (${x.cadence}): due ${day}, ${x.pending ? `not signed off since${waitsText(x)}` : "not recorded since"}`, "Control", true);
      if (x.pending) continue;
      const owners = await ownersOf(t, x.controls);
      // each is told what they can do: an owner never records it, and somebody it is escalated to does only when their role records results
      const over = (step: string) => `Test ${x.id} ${x.name.slice(0, 80)} is overdue: it was due ${day} (${x.cadence}). ${step}${x.result === "Pass" && !lapsed ? ` Its Pass stops counting after ${testPassUntil(x)}.` : ""}`;
      const up = escalateTo(c, owners).filter((id) => !owners.includes(id)); const records = (id: string) => c.members.some((m) => m.id === id && !runTestsBlock(m.role));
      await tell(t, c, "controls", owners, over("Have someone other than you record its result."), testLink(x.id));
      await tell(t, c, "controls", up.filter(records), over("Record its result, or ask someone who does not own the control."), testLink(x.id));
      await tell(t, c, "controls", up.filter((id) => !records(id)), over("Have someone who does not own the control record its result."), testLink(x.id));
      continue;
    }
    const when = left < 0 ? `was due (${day})` : left === 0 ? `is due (${day})` : `is due in ${left} day${left === 1 ? "" : "s"} (${day})`;
    await t.audit("test.due", `${x.id} ${x.name} (${x.cadence}) ${when}${waitsText(x)}`, "Control", true);
    if (x.pending) continue;
    await tell(t, c, "controls", await ownersOf(t, x.controls), `Test ${x.id} ${x.name.slice(0, 80)} ${when}. Have someone other than you record its result.`, testLink(x.id));
  }
  await signoffReminders(t, c, held, ask);
  for (const [owner, xs] of lapsedOf) {
    await tell(t, c, "controls", [owner], xs.length === 1 && xs[0].pending ? `The Pass on test ${xs[0].id} ${xs[0].name.slice(0, 80)} no longer counts: it was due ${xs[0].nextDue}. A new Pass, recorded on ${passDay(xs[0])}, waits for sign-off by someone other than you.`
      : xs.length === 1 ? `The Pass on test ${xs[0].id} ${xs[0].name.slice(0, 80)} no longer counts: it was due ${xs[0].nextDue} and was not recorded within ${TEST_PASS_GRACE_DAYS} days. Have someone other than you record its result.`
      : `The Pass on ${xs.length} of your tests no longer counts: ${xs.slice(0, 5).map((x) => x.id).join(", ")}${xs.length > 5 ? ` and ${xs.length - 5} more` : ""}. They were due more than ${TEST_PASS_GRACE_DAYS} days ago. Have someone other than you record their results.`, xs.length === 1 ? testLink(xs[0].id) : "/ws/controls");
  }
  if (follow.length) await followTests(t, follow, c.members);
  return n;
}
/** The day a waiting Pass was recorded, and the words an entry adds for it. */
const passDay = (x: Test) => (x.pending?.at ?? "").slice(0, 10);
const waitsText = (x: Test) => (x.pending ? `; a Pass recorded on ${passDay(x)} by ${x.pending.by} waits for sign-off` : "");
/** Job 1: the people who may sign off a waiting Pass are told on the test's due stages (`ask`) and once a week from its recording (this
 *  week's reminder only: weeks missed are not sent afterwards). With nobody who may, the company admins are told. */
async function signoffReminders(t: WsTx, c: JobCtx, held: Test[], ask: Set<Test>) {
  const week = (x: Test) => Math.floor((t.now - Date.parse(x.pending!.at)) / (7 * DAY));
  const keyOf = (x: Test) => (week(x) >= 1 ? `test-signoff.${x.id}.${Date.parse(x.pending!.at)}.w${week(x)}` : null); // an unreadable date gives none
  for (const x of (await unstamped(t, held, keyOf)).slice(0, UNIT_MAX)) { await stamp(t, keyOf(x)!); ask.add(x); await t.audit("test.signoff.reminded", `${x.id} ${x.name}${waitsText(x)}`, "Control", true); }
  const byPerson = new Map<string, Test[]>(); const nobody: Test[] = [];
  for (const x of ask) { const who = await signersOf(t, x, c.members); if (!who.length) nobody.push(x); for (const m of who) byPerson.set(m.id, [...(byPerson.get(m.id) ?? []), x]); }
  for (const [id, xs] of byPerson) await tellAll(t, c, [id], testSignoffWaitsText(xs.map((x) => ({ id: x.id, name: x.name, by: x.pending!.by, on: passDay(x), ...(x.nextDue && x.nextDue <= isoDayOf(t.now) ? { due: x.nextDue } : {}) }))), xs.length === 1 ? testLink(xs[0].id) : "/ws/work");
  if (nobody.length) await tellAll(t, c, admins(c).map((m) => m.id), testSignoffNobodyText(nobody), nobody.length === 1 ? testLink(nobody[0].id) : "/ws/controls");
}

/** The day an item was accepted (`today` when it is not known). */
const acceptedOn = (e: Evidence, today: string) => (/^\d{4}-\d{2}-\d{2}/.test(e.review.at ?? "") ? e.review.at!.slice(0, 10) : today);
/** Job 3: dates accepted evidence that has no day yet, announces the day 30 and 7 days before, and applies its expiry. */
export async function evidenceValidity(t: WsTx, c: JobCtx): Promise<number> {
  const items: { id: string; version: number; data: Evidence }[] = []; const fell: Lost[] = []; // the controls that left Pass, told once for each owner
  await t.scan<Evidence>("evidence", { reviewStatus: "Accepted" }, (b) => { items.push(...b); }, { batch: 500 });
  let n = 0; const today = isoDayOf(t.now);
  const dayOf = (e: Evidence) => e.validUntil || defaultValidUntil(e, acceptedOn(e, today), c.settings); // accepted before phase 4c: dated from its acceptance
  const keyOf = (e: Evidence) => { const day = dayOf(e); if (daysTo(day, t.now) < 0) return `evidence-expired.${e.id}.${day}`; const s = stageOf(day, t.now, EVIDENCE_NOTICE); return s === null ? null : `evidence-valid.${e.id}.${day}.${s}`; };
  const fresh = new Set(await unstamped(t, items, (r) => keyOf(r.data)));
  for (const rec of items) {
    if (n >= UNIT_MAX) { c.more = true; break; }
    const e = rec.data; const key = keyOf(e);
    if (!e.validUntil) {
      const from = acceptedOn(e, today); e.validUntil = dayOf(e); await t.update("evidence", e.id, e, rec.version); n++;
      await t.audit("evidence.validity.set", `${e.id} v${e.ver}: valid until ${e.validUntil} (accepted ${from})`, "Control", true);
    }
    const day = e.validUntil; const left = daysTo(day, t.now); const who = [e.byId, e.review.byId];
    if (key === null || !fresh.has(rec)) continue;
    await stamp(t, key); n++;
    if (left < 0) {
      await t.audit("evidence.expired", `${e.id} v${e.ver} ${e.name}: valid until ${day}; it no longer supports a Pass`, "Control", true);
      await tell(t, c, "evidence", who, `Evidence ${e.id} ${e.name.slice(0, 80)} expired (valid until ${day}). Add a new version and have it reviewed.`, "/ws/evidence", `Evidence ${e.id} ${e.name.slice(0, 80)}, which you added or reviewed, expired (valid until ${day}). Ask a Company Admin or Process Owner whether they need a new version.`);
      await evidenceStopped(t, e, c.members, { why: `expired on ${day}`, action: "test.result.expired", into: fell });
      continue;
    }
    const stage = stageOf(day, t.now, EVIDENCE_NOTICE);
    await t.audit("evidence.validity.due", `${e.id} v${e.ver} ${e.name}: valid until ${day} (${stage} days)`, "Control", true);
    await tell(t, c, "evidence", who, `Evidence ${e.id} ${e.name.slice(0, 80)} stops counting after ${day} (in ${stage} days or fewer). Add a new version and have it reviewed.`, "/ws/evidence", `Evidence ${e.id} ${e.name.slice(0, 80)}, which you added or reviewed, stops counting after ${day} (in ${stage} days or fewer). Ask a Company Admin or Process Owner whether they need a new version.`);
  }
  await tellLost(t, c.members, fell);
  return n;
}
