/* Server-only. Control assurance jobs the scheduler keeps (phase 4c; ROLE_JOURNEYS_REVIEW.md section 13.4, jobs 1 and 3). Run daily, one
   company at a time, as "System", each job in its own unit of work (server/scheduler.ts).
   - Job 1, control test due: a manual test with a frequency (Controls › test › Frequency) is announced to the owners of the controls it
     covers 7 days before its next-due day and on the day. Seven days after it, still not recorded, it is Overdue: announced again, to the
     manager of each owner as well (Team & Rules › Members, migration 0044), or the company admins for an owner with no active manager.
     BP-004: more than 14 days after it (TEST_PASS_GRACE_DAYS), a Pass no longer counts: the test needs data and its controls follow. A Fail
     stays a Fail. The owner of several such tests gets one notice for them all.
   - Job 3, evidence validity: accepted evidence is dated when it is accepted (the company's validity for its type, Team & Rules ›
     Governance); older accepted items are dated here from their acceptance. Its collector and reviewer are told 30 and 7 days before the
     day. After it the evidence no longer supports a Pass: a manual test Pass that named it falls to Needs data (its controls follow), and a
     control set to Pass by hand that has no other unexpired independent evidence moves to Needs evidence.
   Every announcement goes once per day and stage (a `job-stamp`), and is in the company's audit log. Recommendations, for compliance review. */
import { isIntegrationTest, isoDayOf, TEST_PASS_GRACE_DAYS, testPassLapsed, testPassUntil } from "@/lib/rulesWs";
import { stamp, UNIT_MAX, unstamped } from "./jobStamp";
import { managerOf } from "@/lib/managers";
import { admins, stageOf, tell } from "./reviewJobs";
import type { JobCtx } from "./scheduler";
import type { WsTx } from "./ws/store";
import { archivedControls, evidenceStopped, followTests, type Control, type Test } from "./ws/assurance";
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
  const due: Test[] = [];
  await t.scan<Test>("test", {}, (b) => { for (const { data: x } of b) if (x.nextDue && !isIntegrationTest(x.id)) due.push(x); }, { batch: 500 });
  const gone = new Set((await archivedControls(t)).map((x) => x.id)); // BP-015: a test of archived controls only is not due
  if (gone.size) due.splice(0, due.length, ...due.filter((x) => !x.controls.length || x.controls.some((id) => !gone.has(id))));
  due.sort((a, b) => a.nextDue!.localeCompare(b.nextDue!));
  let n = 0; let lapses = 0; const follow: string[] = []; const today = isoDayOf(t.now); const lapsedOf = new Map<string, Test[]>(); // by owner, the tests whose Pass was taken away
  const keyOf = (x: Test) => { const day = x.nextDue!; if (daysTo(day, t.now) <= -TEST_DUE.overdueAfter) return `test-overdue.${x.id}.${day}`; const s = stageOf(day, t.now, TEST_DUE.before); return s === null ? null : `test-due.${x.id}.${day}.${s}`; };
  const fresh = new Set(await unstamped(t, due, keyOf));
  for (const x of due) {
    const day = x.nextDue!; const left = daysTo(day, t.now);
    const lapsed = testPassLapsed(x, today);
    if (lapsed && lapses < LAPSES_PER_RUN) { // whatever was announced before: read again, so a result recorded meanwhile is never overwritten
      const rec = await t.get<Test>("test", x.id);
      if (rec && testPassLapsed(rec.data, today)) {
        rec.data.result = "Needs data"; rec.data.note = `This Pass was due again on ${day} and no new result was recorded within ${TEST_PASS_GRACE_DAYS} days. Test again.`;
        await t.update("test", x.id, rec.data, rec.version); n++; lapses++;
        await t.audit("test.result.lapsed", `${x.id} ${x.name} (${x.cadence}): Pass → Needs data by System: due ${day}, no new result within ${TEST_PASS_GRACE_DAYS} days`, "Control", true);
        for (const o of new Set(await ownersOf(t, x.controls))) lapsedOf.set(o, [...(lapsedOf.get(o) ?? []), x]);
        follow.push(...x.controls);
      }
    }
    if (!fresh.has(x) || n - lapses >= UNIT_MAX) continue; // over the limit: the next run announces it
    await stamp(t, keyOf(x)!); n++;
    if (left <= -TEST_DUE.overdueAfter) {
      const owners = await ownersOf(t, x.controls);
      await t.audit("test.overdue", `${x.id} ${x.name} (${x.cadence}): due ${day}, not recorded since`, "Control", true);
      await tell(t, c, [...owners, ...escalateTo(c, owners)], `Test ${x.id} ${x.name.slice(0, 80)} is overdue: it was due ${day} (${x.cadence}). Record its result.${x.result === "Pass" && !lapsed ? ` Its Pass stops counting after ${testPassUntil(x)}.` : ""}`, testLink(x.id));
      continue;
    }
    const stage = stageOf(day, t.now, TEST_DUE.before);
    const when = stage === 0 ? `is due (${day})` : `is due in ${stage} days (${day})`;
    await t.audit("test.due", `${x.id} ${x.name} (${x.cadence}) ${when}`, "Control", true);
    await tell(t, c, await ownersOf(t, x.controls), `Test ${x.id} ${x.name.slice(0, 80)} ${when}. Have someone other than you record its result.`, testLink(x.id));
  }
  for (const [owner, xs] of lapsedOf) {
    await tell(t, c, [owner], xs.length === 1 ? `The Pass on test ${xs[0].id} ${xs[0].name.slice(0, 80)} no longer counts: it was due ${xs[0].nextDue} and was not recorded within ${TEST_PASS_GRACE_DAYS} days. Have someone other than you record its result.`
      : `The Pass on ${xs.length} of your tests no longer counts: ${xs.slice(0, 5).map((x) => x.id).join(", ")}${xs.length > 5 ? ` and ${xs.length - 5} more` : ""}. They were due more than ${TEST_PASS_GRACE_DAYS} days ago. Have someone other than you record their results.`, xs.length === 1 ? testLink(xs[0].id) : "/ws/controls");
  }
  if (follow.length) await followTests(t, follow, c.members);
  return n;
}

/** The day an item was accepted (`today` when it is not known). */
const acceptedOn = (e: Evidence, today: string) => (/^\d{4}-\d{2}-\d{2}/.test(e.review.at ?? "") ? e.review.at!.slice(0, 10) : today);
/** Job 3: dates accepted evidence that has no day yet, announces the day 30 and 7 days before, and applies its expiry. */
export async function evidenceValidity(t: WsTx, c: JobCtx): Promise<number> {
  const items: { id: string; version: number; data: Evidence }[] = [];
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
      await tell(t, c, who, `Evidence ${e.id} ${e.name.slice(0, 80)} expired (valid until ${day}). Add a new version and have it reviewed.`, "/ws/evidence");
      await evidenceStopped(t, e, c.members, { why: `expired on ${day}`, action: "test.result.expired" });
      continue;
    }
    const stage = stageOf(day, t.now, EVIDENCE_NOTICE);
    await t.audit("evidence.validity.due", `${e.id} v${e.ver} ${e.name}: valid until ${day} (${stage} days)`, "Control", true);
    await tell(t, c, who, `Evidence ${e.id} ${e.name.slice(0, 80)} stops counting after ${day} (in ${stage} days or fewer). Add a new version and have it reviewed.`, "/ws/evidence");
  }
  return n;
}
