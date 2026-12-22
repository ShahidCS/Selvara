/* Server-only. Control assurance jobs the scheduler keeps (phase 4c; ROLE_JOURNEYS_REVIEW.md section 13.4, jobs 1 and 3). Run daily, one
   company at a time, as "System", each job in its own unit of work (server/scheduler.ts).
   - Job 1, control test due: a manual test with a frequency (Controls › test › Frequency) is announced to the owners of the controls it
     covers 7 days before its next-due day and on the day. Seven days after it, still not recorded, it is Overdue: announced again, to the
     manager of each owner as well (Team & Rules › Members, migration 0044), or the company admins for an owner with no active manager.
   - Job 3, evidence validity: accepted evidence is dated when it is accepted (the company's validity for its type, Team & Rules ›
     Governance); older accepted items are dated here from their acceptance. Its collector and reviewer are told 30 and 7 days before the
     day. After it the evidence no longer supports a Pass: a manual test Pass that named it falls to Needs data (its controls follow), and a
     control set to Pass by hand that has no other unexpired independent evidence moves to Needs evidence.
   Every announcement goes once per day and stage (a `job-stamp`), and is in the company's audit log. Recommendations, for compliance review. */
import { CONTROL_STATUSES, independentEvidence, isIntegrationTest, isoDayOf } from "@/lib/rulesWs";
import { once } from "./jobStamp";
import { managerOf } from "@/lib/managers";
import { admins, stageOf, tell } from "./reviewJobs";
import type { JobCtx } from "./scheduler";
import type { WsTx } from "./ws/store";
import { followTests, testsOf, type Control, type Test } from "./ws/assurance";
import { defaultValidUntil, type Evidence } from "./ws/evidence";

const DAY = 86_400_000;
/** Days before a test's next-due day at which it is announced (0: on the day); days after it at which it is Overdue. */
export const TEST_DUE = { before: [7, 0], overdueAfter: 7 } as const;
/** Days before accepted evidence stops counting at which its collector and reviewer are told. */
export const EVIDENCE_NOTICE = [30, 7] as const;
const daysTo = (iso: string, now: number) => Math.round((Date.parse(`${iso}T00:00:00Z`) - Date.parse(`${isoDayOf(now)}T00:00:00Z`)) / DAY);
const testLink = (id: string) => `/ws/controls/test/${encodeURIComponent(id)}`;

async function ownersOf(t: WsTx, ids: readonly string[]): Promise<string[]> {
  const out: string[] = [];
  for (const id of ids) { const c = await t.get<Control>("control", id); if (c?.data.ownerId) out.push(c.data.ownerId); }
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
/** Job 1: manual tests due in 7 days, due today, and Overdue 7 days after. */
export async function controlTestDue(t: WsTx, c: JobCtx): Promise<number> {
  const due: Test[] = [];
  await t.scan<Test>("test", {}, (b) => { for (const { data: x } of b) if (x.nextDue && !isIntegrationTest(x.id)) due.push(x); }, { batch: 500 });
  let n = 0;
  for (const x of due) {
    const day = x.nextDue!; const left = daysTo(day, t.now);
    if (left <= -TEST_DUE.overdueAfter) {
      if (!(await once(t, `test-overdue.${x.id}.${day}`))) continue;
      n++;
      const owners = await ownersOf(t, x.controls);
      await t.audit("test.overdue", `${x.id} ${x.name} (${x.cadence}): due ${day}, not recorded since`, "Control", true);
      await tell(t, c, [...owners, ...escalateTo(c, owners)], `Test ${x.id} ${x.name.slice(0, 80)} is overdue: it was due ${day} (${x.cadence}). Record its result.`, testLink(x.id));
      continue;
    }
    const stage = stageOf(day, t.now, TEST_DUE.before); if (stage === null) continue;
    if (!(await once(t, `test-due.${x.id}.${day}.${stage}`))) continue;
    n++;
    const when = stage === 0 ? `is due (${day})` : `is due in ${stage} days (${day})`;
    await t.audit("test.due", `${x.id} ${x.name} (${x.cadence}) ${when}`, "Control", true);
    await tell(t, c, await ownersOf(t, x.controls), `Test ${x.id} ${x.name.slice(0, 80)} ${when}. Have someone other than you record its result.`, testLink(x.id));
  }
  return n;
}

/** What happens when accepted evidence stops counting: the tests and hand-set controls that rested on it. */
async function onExpired(t: WsTx, e: Evidence) {
  const today = isoDayOf(t.now); const follow = new Set<string>();
  for (const cid of e.controls ?? []) {
    const tests = await testsOf(t, cid);
    for (const x of tests) {
      if (x.result !== "Pass" || x.evidenceId !== e.id || isIntegrationTest(x.id)) continue;
      const rec = await t.get<Test>("test", x.id); if (!rec || rec.data.result !== "Pass") continue;
      rec.data.result = "Needs data"; rec.data.note = `The evidence this Pass named (${e.id}) expired on ${e.validUntil}. Test again.`;
      await t.update("test", x.id, rec.data, rec.version);
      await t.audit("test.result.expired", `${x.id} ${x.name}: Pass → Needs data, evidence ${e.id} expired ${e.validUntil}`, "Control", true);
      for (const k of x.controls) follow.add(k);
    }
    if (tests.length) continue; // a control with tests follows them
    const rec = await t.get<Control>("control", cid); if (!rec || rec.data.status !== "Pass") continue;
    const linked: Evidence[] = [];
    await t.scan<Evidence>("evidence", { controls: { contains: [cid] }, reviewStatus: "Accepted" }, (b) => { linked.push(...b.map((y) => y.data)); });
    if (independentEvidence(linked, cid, (y) => y.review.byId === rec.data.ownerId, today).length) continue;
    const to: (typeof CONTROL_STATUSES)[number] = "Needs evidence"; rec.data.status = to; await t.update("control", cid, rec.data, rec.version);
    await t.audit("control.status.changed", `${cid}: Pass → ${to} by System: evidence ${e.id} expired ${e.validUntil} and no other unexpired independent evidence supports it`, "Control", true);
  }
  if (follow.size) await followTests(t, [...follow]);
}

/** Job 3: dates accepted evidence that has no day yet, announces the day 30 and 7 days before, and applies its expiry. */
export async function evidenceValidity(t: WsTx, c: JobCtx): Promise<number> {
  const items: { id: string; version: number; data: Evidence }[] = [];
  await t.scan<Evidence>("evidence", { reviewStatus: "Accepted" }, (b) => { items.push(...b); }, { batch: 500 });
  let n = 0;
  for (const rec of items) {
    const e = rec.data;
    if (!e.validUntil) { // accepted before phase 4c: dated from its acceptance
      const from = /^\d{4}-\d{2}-\d{2}/.test(e.review.at ?? "") ? e.review.at!.slice(0, 10) : isoDayOf(t.now);
      e.validUntil = defaultValidUntil(e, from, c.settings); await t.update("evidence", e.id, e, rec.version); n++;
      await t.audit("evidence.validity.set", `${e.id} v${e.ver}: valid until ${e.validUntil} (accepted ${from})`, "Control", true);
    }
    const day = e.validUntil; const left = daysTo(day, t.now); const who = [e.byId, e.review.byId];
    if (left < 0) {
      if (!(await once(t, `evidence-expired.${e.id}.${day}`))) continue;
      n++;
      await t.audit("evidence.expired", `${e.id} v${e.ver} ${e.name}: valid until ${day}; it no longer supports a Pass`, "Control", true);
      await tell(t, c, who, `Evidence ${e.id} ${e.name.slice(0, 80)} expired (valid until ${day}). Add a new version and have it reviewed.`, "/ws/evidence");
      await onExpired(t, e);
      continue;
    }
    const stage = stageOf(day, t.now, EVIDENCE_NOTICE); if (stage === null) continue;
    if (!(await once(t, `evidence-valid.${e.id}.${day}.${stage}`))) continue;
    n++;
    await t.audit("evidence.validity.due", `${e.id} v${e.ver} ${e.name}: valid until ${day} (${stage} days)`, "Control", true);
    await tell(t, c, who, `Evidence ${e.id} ${e.name.slice(0, 80)} stops counting after ${day} (in ${stage} days or fewer). Add a new version and have it reviewed.`, "/ws/evidence");
  }
  return n;
}
