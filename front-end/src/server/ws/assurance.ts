/* Server-only. Frameworks, Controls and Tests on the server (production programme group 1; inventory: docs/architecture/inventory/group1-*.md).
   Every rule is the shared one in src/lib/rulesWs.ts (the demonstration explains with the same functions); people are compared by user id.
   Differences from the demonstration, on purpose (listed in the PR): the requirement-side and control-side mappings are kept in step (the
   demonstration lets them drift), a framework's version is stored, a company adopts controls from the shared library instead of starting
   with synthetic ones, nothing is seeded by hashing, a manual test's result is recorded by a person, and there is no simulated ticketing. Also: frameworks start out of
   scope, only one exception request may be pending per control and its requester may withdraw it, custom control ids never take a library id.
   BP-015: a control is archived with a reason, never while an engagement holds it frozen or a request about it is open; restoring it needs a
   second admin or owner; only a custom control that nothing ever named is deleted. */
import { NO_EXCEPTION_DECIDER, requestDecidedText } from "@/lib/requestPath";
import {
  endOfLocalDay, CONTROL_STATUSES, EXCEPTION_TTL_H, FW_KINDS, FW_MAX_LINES, TEST_RESULTS, attestBlock, decideExceptionBlock, exceptionInputBlock, exceptionStateOf, fwAddBlock,
  fwAdminBlock, fwIdFor, fwNaBlock, independentEvidence, INTEGRATION_DEACTIVATE_BLOCK, INTEGRATION_RESULT_BLOCK, passReturnedNote, isIntegrationTest, isoDayOf, isTestFrequency, manageControlsBlock, nextDueOf, passEvidenceBlock, sampleBlock, TEST_ARCHIVED_BLOCK, TEST_EVIDENCE_BLOCK, testSignedOffText, testSignoffAskText, testSignoffBlock, evidenceExpired, requestExceptionBlock, runTestsBlock, setStatusBlock, statusFromTests, textBlock,
  controlTitleBlock,
  CONTROL_ARCHIVE_REASON, CONTROL_DELETE_REASON, CONTROL_RESTORE, CONTROL_RESTORE_REASON, CONTROL_RESTORE_TTL_H, archiveControlBlock, archivedControlBlock, controlOwnerGainedText, controlOwnerLostText, controlUseText, controlsFailedAdminText, controlsFailedText, controlsLostAdminText, controlsLostText, controlsUnbackedAdminText, controlsUnbackedText, controlRestoredText, LAST_CHECK,
  deleteControlBlock, frozenBlock, withFile, type ControlArchived, type ControlUse,
  recordTitleBlock,
} from "@/lib/rulesWs";
import { approvalBlock, reasonBlock } from "@/lib/rules";
import { settingOf } from "@/lib/governance";
import { neutralNote, PASS_UNBACKED } from "@/lib/evidenceVersions";
import { requirementRows } from "@/lib/exportDatasets";
import type { Deps } from "../types";
import { LIB_CONTROLS, LIB_FRAMEWORKS, LIB_REQS } from "./catalogue";
import { assertNotFrozen, auditorScope, frozenIn, scopeGuard, withoutMemberIds, withoutUnsharedEvidence, type Audit, type AuditorScope } from "./audits";
import { controlForAuditor, requestForAuditor } from "@/lib/engagementWork";
import { pendingOf, registerFourEyes } from "./foureyes";
import type { Where } from "./fields";
import { approvalsView, approversFor, noApproverText, governanceIn, invalid, memberIn, memberRef, membersOf, missing, modAllowed, namesOf, ok, refuse, str, sweepApprovals, sweepDue, txt, wsRoute, type Member, type WsHelpers, baseOf, decidingRole, tellAbout, assertApprovers } from "./common";
import { WsConflict, WsRefused, isoUtc, type Actor, type Rec, type RecordAuditEntry, type WsTx } from "./store";
import type { Evidence } from "./evidence";
import { createRequest, type EvidenceRequest } from "./evidenceRequests";

export interface Exception { id: string; requestedBy: string; requestedById: string; at: string; reason: string; compensating: string; expires: string; /** EDGE-16: the UTC instant the expiry day ends where it was chosen */ expiresAt?: number; approvalId: string; expiryLogged?: boolean; /** who decided it and, for a rejection, why (absent on one decided before it was kept) */ decidedBy?: string; decidedReason?: string }
export interface Control { id: string; title: string; domain: string; owner: string; ownerId: string; status: string; map: Record<string, string[]>; custom?: boolean; library?: boolean; attestation?: { by: string; byId: string; at: string; note: string }; exceptions?: Exception[]; /** BP-007: a hand-set Pass that lost its evidence while an engagement held the control frozen (why); decided when the engagement completes */ backingLost?: string;
  /** BP-015: archived (by whom, when and why): it leaves every list, count, coverage and reminder until a second person restores it. */ archived?: ControlArchived;
  /** BP-015: evidence, a test or an audit named it at some time, so it is archived, never deleted (absent on older controls: their entries say). */ used?: true }
export interface Test { id: string; name: string; source: string; controls: string[]; logic: string; result: string; cadence: string; last: string; items: { item: string; result: string }[]; note?: string; /** Automated (integration) tests: when the provider last answered. */ syncedAt?: number;
  /** GAP-006: when Run now or Sync all last re-evaluated the controls from this test's result. `last` stays when the result was recorded (a
   *  person's result, or the integration's sync), so re-evaluating never makes an old result look new. */ evaluated?: string;
  /** Phase 4c: how often a manual test is due (`cadence` shows it) and the day it is next due (set from each recorded result). */
  nextDue?: string;
  /** Phase 4c: the evidence a Pass rests on, and the population and sample checked. */
  evidenceId?: string; population?: number; sample?: number;
  /** Phase 4c: who recorded the result (a manual one) and, when sign-off applies, who signed the Pass off. */
  by?: { name: string; id: string }; signedOff?: { name: string; id: string; at: string };
  /** Phase 4c: a Pass waiting for a second person's sign-off; the result above is unchanged until then. */
  pending?: { note: string; evidenceId?: string; population?: number; sample?: number; by: string; byId: string; at: string };
}
/** An integration's automated test (server/ws/integrations.ts): recorded only by its sync, never by hand. */
export const isAutomated = isIntegrationTest;
const AUTOMATED_STALE = 3 * 86_400_000;
export interface FwState { scope?: boolean; snooze?: boolean; na: Record<string, { reason: string; by: string; byId: string; date: string }>; mod: Record<string, { by: string; date: string }>; reqCtrl: Record<string, string[]>; audit?: string }
export interface FwCustom { name: string; short: string; kind: string; region: string; version: string; reqs: string[][] }

const EXC = ["control.exception"];
export const CONTROL_DOMAINS = ["Governance", "Identity & Access", "Operations", "Cryptography", "Network", "Logging", "Business Continuity", "Third Party", "Privacy", "AI"];
const stamp = (ms: number) => new Date(ms).toISOString().slice(0, 16).replace("T", " ") + " UTC";

/* ---------- helpers over the records ---------- */
const fwExists = async (t: WsTx, fw: string) => LIB_FRAMEWORKS.some((f) => f.id === fw) || !!(await t.get("fw-custom", fw));
async function reqsOf(t: WsTx, fw: string): Promise<string[][] | null> {
  if (LIB_REQS[fw]) return LIB_REQS[fw].r;
  const c = await t.get<FwCustom>("fw-custom", fw); return c ? c.data.reqs : null;
}
async function fwState(t: WsTx, fw: string): Promise<Rec<FwState> | { id: string; data: FwState; version: 0 }> {
  return (await t.get<FwState>("fw", fw)) ?? { id: fw, data: { na: {}, mod: {}, reqCtrl: {} }, version: 0 };
}
async function saveFw(t: WsTx, s: { id: string; data: FwState; version: number }) {
  if (s.version === 0) await t.insert("fw", s.id, s.data); else await t.update("fw", s.id, s.data, s.version);
}
async function control(t: WsTx, id: string) { return (await t.get<Control>("control", id)) ?? missing("Control"); }
/** The tests linked to a control: every one (paging phase 1b: read by containment on their controls, never from a list cut at 5,000). */
export async function testsOf(t: WsTx, controlId: string): Promise<Test[]> {
  const out: Test[] = [];
  await t.scan<Test>("test", { controls: { contains: [controlId] } }, (b) => { for (const x of b) if (Array.isArray(x.data.controls) && x.data.controls.includes(controlId)) out.push(x.data); });
  return out;
}
/** Paging phase 1b: past this many controls, followTests reads every test once (a batch at a time) instead of the tests of each control. */
const FOLLOW_ONE_READ = 50;
/** Re-derives the status of these controls from their linked tests (automatic; audited when it changes). Paging phase 1b: the tests of each
 *  control are read by containment, or for many controls every test once (refused past the scan's maximum, never cut). `ms`: the active
 *  members, read before the unit of work (connGuard.ts): the admins are told of a failure whose owner is not one of them. The person acting
 *  is not told what they did themselves, except after an integration's sync (`synced`): the provider decided the result, and opening
 *  Integrations is enough to start one. Returns the controls that left Pass without failing. */
export async function followTests(t: WsTx, ids: string[], ms: readonly Member[], synced = false): Promise<Control[]> {
  const left: Control[] = []; const want = [...new Set(ids)]; let byControl: Map<string, Test[]> | null = null;
  if (want.length > FOLLOW_ONE_READ) {
    const m = new Map<string, Test[]>(want.map((id) => [id, []]));
    await t.scan<Test>("test", {}, (b) => { for (const x of b) for (const id of Array.isArray(x.data.controls) ? new Set(x.data.controls) : []) m.get(id)?.push(x.data); });
    byControl = m;
  }
  const failed = new Map<string, Control[]>(); // BP-014: by owner, the controls that now fail
  for (const id of want) {
    const c = await t.get<Control>("control", id); if (!c || c.data.archived) continue; // BP-015: an archived control waits until it is restored
    const next = statusFromTests((byControl?.get(id) ?? await testsOf(t, id)).map((x) => x.result));
    if (next && next !== c.data.status) {
      if (await frozenIn(t, "control", id)) continue; // GAP-025: held as frozen; the tests move it when the engagement completes (controlsReleased)
      const from = c.data.status; c.data.status = next; await t.update("control", id, c.data, c.version);
      await t.audit("control.status.followed-tests", `${id}: ${from} → ${next} (automated tests)`, "Control", false, next === "Fail" ? { hook: { event: "control.failed", records: [id] } } : undefined);
      if (from === "Pass" && next !== "Fail") left.push(c.data);
      if (next === "Fail" && c.data.ownerId && (synced || c.data.ownerId !== t.actor.id)) failed.set(c.data.ownerId, [...(failed.get(c.data.ownerId) ?? []), c.data]);
    }
  }
  // one notice an owner for everything that failed in this sync or result; a control that already failed is not told again
  for (const [owner, list] of failed) await tellOwner(t, ms, owner, list, (opens) => controlsFailedText(list, opens), controlsFailedAdminText(list, list[0].owner), synced);
  return left;
}
/** The page of a control or a test, for somebody whose role opens Controls; nobody gets a link that is refused. */
export const linkFor = (ms: readonly Member[], id: string | undefined, link: string) => (modAllowed(ms.find((m) => m.id === id)?.role ?? "", "controls") ? link : undefined);
/** One notice to the owner of these controls. BP-028: a suspended owner reads nothing here, so the admins are told; the one acting too when
 *  there is no other. */
async function tellOwner(t: WsTx, ms: readonly Member[], owner: string, list: readonly Control[], text: (opens: boolean) => string, adminText: string, synced = false) {
  const link = list.length === 1 ? controlPath(list[0].id) : "/ws/controls";
  const o = ms.find((m) => m.id === owner); if (o) return t.notify(owner, text(modAllowed(o.role, "controls")), linkFor(ms, owner, link));
  const admins = ms.filter((m) => m.role === "admin"); const others = admins.filter((m) => synced || m.id !== t.actor.id);
  for (const m of others.length ? others : admins) await t.notify(m.id, adminText, link);
}
/** Checks were taken off these controls (unlinked, their integration disconnected, or the test deactivated): each follows the tests it still
 *  has. Owner decision 2026-12-29: a Pass with no test left falls to Needs evidence, unless other independent evidence supports it; its owner
 *  is told, in one notice for all that fell. A control an engagement holds frozen is decided when that engagement completes. */
export async function checksRemoved(t: WsTx, ids: readonly string[], ms: readonly Member[], how: keyof typeof LAST_CHECK) {
  await followTests(t, [...ids], ms); const fell: Control[] = [];
  for (const id of new Set(ids)) if (!(await testsOf(t, id)).length) { const c = await backingLost(t, id, LAST_CHECK[how]); if (c) fell.push(c); }
  await tellUnbacked(t, ms, fell, LAST_CHECK[how]);
}
async function tellUnbacked(t: WsTx, ms: readonly Member[], fell: readonly Control[], why: string) {
  for (const owner of new Set(fell.map((c) => c.ownerId))) {
    const list = fell.filter((c) => c.ownerId === owner);
    if (owner && owner !== t.actor.id) await tellOwner(t, ms, owner, list, (opens) => controlsUnbackedText(list, why, opens), controlsUnbackedAdminText(list, list[0].owner, why));
  }
}
/** What a webhook says of a failed test: the test, then the controls it covers. */
export const failedHook = (x: Test) => (x.result === "Fail" ? { hook: { event: "control.failed", records: [x.id, ...x.controls] } } : undefined);
const controlPath = (id: string) => `/ws/controls/${encodeURIComponent(id)}`;
/** BP-015: evidence, a test or an audit now names these controls: kept on each, so none of them is ever deleted. */
export async function controlsUsed(t: WsTx, ids: readonly string[]) {
  for (const id of new Set(ids)) { const c = await t.get<Control>("control", id); if (c && !c.data.used) { c.data.used = true; await t.update("control", id, c.data, c.version); } }
}
/** BP-007: what happens when accepted evidence stops counting: it expired, was changed (so it waits for review again), lost a control or was
 *  deleted. Every manual test Pass that names it needs data and its controls follow; a control without tests that was set to Pass by hand
 *  keeps it only while other accepted, unexpired evidence from someone other than its owner supports it. Called after the item is stored.
 *  `controls`: the links before and after the change (default: the item's own). `counted`: false when the item was not accepted, so no
 *  hand-set Pass rested on it (a test that still names it is corrected all the same). The owners of the controls that left Pass are told, in
 *  one notice each (never the person acting); `into`: they are added there instead, for a caller that tells them once for several items. */
export async function evidenceStopped(t: WsTx, e: Evidence, ms: readonly Member[], x: { why: string; action?: string; controls?: readonly string[]; counted?: boolean; into?: Lost[] }) {
  const follow = new Set<string>(); const fell: Lost[] = x.into ?? []; const reason = `evidence ${e.id} ${x.why}`;
  for (const cid of new Set(x.controls ?? e.controls ?? [])) {
    const tests = await testsOf(t, cid);
    for (const y of tests) {
      if (y.result !== "Pass" || y.evidenceId !== e.id || isAutomated(y.id)) continue;
      const rec = await t.get<Test>("test", y.id); if (!rec || rec.data.result !== "Pass") continue;
      rec.data.result = "Needs data"; rec.data.note = `The evidence this Pass named (${e.id}) ${x.why}. Test again.`;
      await t.update("test", y.id, rec.data, rec.version);
      await t.audit(x.action ?? "test.result.reset", `${y.id} ${y.name}: Pass → Needs data, evidence ${e.id} ${x.why}`, "Control", true);
      for (const k of y.controls) follow.add(k);
    }
    const c = !tests.length && x.counted !== false ? await backingLost(t, cid, reason) : null; if (c) fell.push({ ...c, why: reason }); // a control with tests follows them
  }
  if (follow.size) for (const c of await followTests(t, [...follow], ms)) fell.push({ ...c, why: `${reason}, so its test needs a new result` });
  if (!x.into) await tellLost(t, ms, fell);
}
/** A control that left Pass because evidence stopped counting, and why. */
export type Lost = Control & { why: string };
/** One notice to each owner for the controls of theirs that left Pass (the admins when the owner is not an active member). */
export async function tellLost(t: WsTx, ms: readonly Member[], fell: readonly Lost[]) {
  for (const owner of new Set(fell.map((c) => c.ownerId))) {
    const list = fell.filter((c) => c.ownerId === owner);
    if (owner && owner !== t.actor.id) await tellOwner(t, ms, owner, list, (opens) => controlsLostText(list, opens), controlsLostAdminText(list, list[0].owner));
  }
}
/** The active members who may sign off the Pass waiting on this test (testSignoffBlock), read against the controls' owners as they are now. */
export async function signersOf(t: WsTx, x: Test, ms: readonly Member[]): Promise<Member[]> {
  const owners = (await t.getMany<Control>("control", x.controls)).map((c) => ({ id: c.id, ownerId: c.data.ownerId }));
  return ms.filter((m) => testSignoffBlock(m.role, m.id === x.pending?.byId, owners.filter((o) => o.ownerId === m.id).map((o) => o.id)) === null);
}
/** A control without tests lost evidence, or its last test: its Pass falls to Needs evidence unless other independent evidence supports it.
 *  Returns the control when it fell. */
async function backingLost(t: WsTx, cid: string, why: string): Promise<Control | null> {
  const rec = await t.get<Control>("control", cid); if (!rec || rec.data.archived || rec.data.status !== "Pass") return null;
  const linked: Evidence[] = [];
  await t.scan<Evidence>("evidence", { controls: { contains: [cid] }, reviewStatus: "Accepted" }, (b) => { linked.push(...b.map((y) => y.data)); });
  if (independentEvidence(linked, cid, (y) => y.review.byId === rec.data.ownerId, isoDayOf(t.now)).length) return null;
  if (await frozenIn(t, "control", cid)) { // GAP-025: held as frozen, and decided when the engagement completes
    rec.data.backingLost = why; await t.update("control", cid, rec.data, rec.version);
    await t.audit("control.status.held", `${cid}: Pass kept while its populations are frozen: ${why} and no other unexpired independent evidence supports it`, "Control", true);
    return null;
  }
  const to: (typeof CONTROL_STATUSES)[number] = "Needs evidence"; rec.data.status = to; await t.update("control", cid, rec.data, rec.version);
  await t.audit("control.status.changed", `${cid}: Pass → ${to} by System: ${why} and no other unexpired independent evidence supports it`, "Control", true);
  return rec.data;
}
/** BP-004, BP-007: an engagement completed, so the controls it held frozen take the status their tests and evidence give them now. */
export async function controlsReleased(t: WsTx, ids: readonly string[], ms: readonly Member[]) {
  await tellLost(t, ms, (await followTests(t, [...ids], ms)).map((c) => ({ ...c, why: "the engagement that held it frozen completed, and its test needs a new result" })));
  for (const id of ids) {
    const c = await t.get<Control>("control", id); const why = c?.data.backingLost; if (!c || !why) continue;
    delete c.data.backingLost; await t.update("control", id, c.data, c.version);
    if (!(await testsOf(t, id)).length) { const fell = await backingLost(t, id, why); if (fell) await tellUnbacked(t, ms, [fell], why); }
  }
}
/** Adds or removes a control on a requirement, on both sides: the framework's requirement map (readiness) and the control's mappings. */
async function setMapping(t: WsTx, fw: string, req: string, ctrlId: string, on: boolean, by: string) {
  const s = await fwState(t, fw); const list = s.data.reqCtrl[req] ?? [];
  const has = list.includes(ctrlId);
  if (on && !has) s.data.reqCtrl[req] = [...list, ctrlId];
  if (!on && has) { s.data.reqCtrl[req] = list.filter((x) => x !== ctrlId); if (!s.data.reqCtrl[req].length) delete s.data.reqCtrl[req]; }
  s.data.mod[req] = { by, date: isoUtc(t.now) }; // WS7: the instant (older edits keep their day)
  await saveFw(t, s);
  const c = await t.get<Control>("control", ctrlId); if (!c) return;
  const refs = c.data.map[fw] ?? [];
  if (on && !refs.includes(req)) c.data.map[fw] = [...refs, req];
  else if (!on && refs.includes(req)) { c.data.map[fw] = refs.filter((x) => x !== req); if (!c.data.map[fw].length) delete c.data.map[fw]; }
  else return;
  await t.update("control", ctrlId, c.data, c.version);
}
async function newControlId(t: WsTx, domain: string) {
  const pre = (domain.match(/[A-Z]/g) || ["C"]).slice(0, 3).join("");
  for (let i = 0; i < 1000; i++) { const id = `${pre}-${await t.next(`control-${pre.toLowerCase()}`, 0)}`; if (!LIB_CONTROLS.some((l) => l.id === id) && !(await t.get("control", id))) return id; } // library ids stay free for adoption
  throw new WsConflict("Could not find a free control id. Try again.");
}

/* ---------- reads ---------- */
/** Scheduler job 7 (and every read of the controls): exception requests that ran out, and approved exceptions past their date recorded once.
 *  Returns how many exceptions were recorded as expired. */
export async function sweepExceptions(t: WsTx): Promise<number> {
  await sweepApprovals(t, EXC);
  const today = isoDayOf(t.now); let n = 0;
  // an approved exception that ran out is recorded once. Paging phase 1b: only the controls with an exception whose expiry is not recorded are
  // read (every one, a batch at a time, never the oldest 5,000); paging phase 1c: each exception's request by its id
  await t.scan<Control>("control", { exceptionOpen: true, archived: false }, async (batch) => {
    const aps = new Map((await t.approvalsById(batch.flatMap((c) => (c.data.exceptions ?? []).filter((x) => !x.expiryLogged).map((x) => x.approvalId)), EXC)).map((a) => [a.id, a]));
    for (const c of batch) {
      let changed = false;
      for (const x of c.data.exceptions ?? []) {
        const a = aps.get(x.approvalId);
        if (!x.expiryLogged && a?.status === "Approved" && exceptionStateOf(a.status, x.expires, today, { now: t.now, expiresAt: x.expiresAt }) === "Expired") { x.expiryLogged = true; changed = true; n++; await t.audit("control.exception.expired", `${c.id} ${x.id} expired ${x.expires}`, "Control", true); }
      }
      if (changed) await t.update("control", c.id, c.data, c.version);
    }
  });
  return n;
}
/** Scheduler job 2 (and every read of the controls): an automated Pass not synced for 3 days needs data again. Returns how many decayed. */
export async function decayStale(t: WsTx, ms: readonly Member[]): Promise<number> {
  // an automated Pass not refreshed for 3 days needs data again (syncs run when an admin opens Integrations; the scheduler's daily run records the decay too). Paging phase 1b:
  // only the tests that passed and were last synced before then are read; at most SWEEP_MAX a request, the next continues
  const stale: string[] = []; let n = 0;
  await sweepDue<Test>(t, "test", { result: "Pass", syncedAt: { lt: t.now - AUTOMATED_STALE } }, async (x) => {
    if (!(isAutomated(x.id) && x.data.result === "Pass" && x.data.syncedAt && t.now - x.data.syncedAt > AUTOMATED_STALE)) return false;
    Object.assign(x.data, { result: "Needs data", items: [], note: "Not refreshed for 3 days: an admin opens Integrations to sync it." }); await t.update("test", x.id, x.data, x.version);
    await t.audit("test.result.recorded", `${x.id} ${x.data.name}: Needs data by System: not refreshed for 3 days`, "Control", true); stale.push(...x.data.controls); n++;
    return true;
  });
  if (stale.length) await followTests(t, stale, ms);
  return n;
}

async function controlsData(t: WsTx, members: Member[]) { // members read before the unit of work (connGuard.ts)
  await sweepExceptions(t); await decayStale(t, members); await sweepApprovals(t, [CONTROL_RESTORE]);
  const names = namesOf(members);
  const scope = await auditorScope(t); const sees = (id: string) => !scope || scope.controls.has(id); // an auditor: only what is shared with them
  // automated tests name employees' accounts as evidence: only admins (who see them in Integrations anyway) get those names
  const tests = (await t.list<Test>("test")).map((x) => x.data).map((x) => (isAutomated(x.id) && t.actor.role !== "admin" && x.items.length ? { ...x, items: [{ item: `${x.items.length} item${x.items.length === 1 ? "" : "s"} (an admin sees them in Integrations)`, result: x.result }] } : x));
  const requests = (await approvalsView(t, [...EXC, CONTROL_RESTORE], names)).filter((a) => sees(String(a.subject ?? "")));
  const all = (await t.list<Control>("control")).map((x) => x.data).filter((x) => sees(x.id)).map((x) => (scope ? controlForAuditor({ ...x, backingLost: undefined }, requests.filter((a) => a.subject === x.id).flatMap((a) => a.approvals.map((v) => v.by))) : x)); // why a Pass is held, or who decided an exception and why, is for the company, not its auditor
  const kept = tests.filter((x) => !scope || x.controls.some(sees)).map((x) => (scope ? { ...x, controls: x.controls.filter(sees) } : x)); // an auditor: only shared control ids
  // BP-015: archived controls, and the tests that cover nothing else, are answered apart, so no list, count or roll-up holds them
  const gone = new Set(all.filter((x) => x.archived).map((x) => x.id)); const idle = (x: Test) => x.controls.length > 0 && x.controls.every((id) => gone.has(id));
  const out = { controls: all.filter((x) => !x.archived), archivedControls: all.filter((x) => x.archived), tests: kept.filter((x) => !idle(x)), archivedTests: kept.filter(idle),
    approvals: scope ? requests.map(requestForAuditor) : requests, members, library: LIB_CONTROLS };
  if (scope) for (const x of [...out.tests, ...out.archivedTests]) { // nor the id of evidence that is not shared with them (every row is their own copy, above)
    if (x.evidenceId && !scope.evidence.has(x.evidenceId)) delete x.evidenceId;
    if (x.pending?.evidenceId && !scope.evidence.has(x.pending.evidenceId)) x.pending = { ...x.pending, evidenceId: undefined };
    if (x.note) x.note = withoutUnsharedEvidence(scope, neutralNote(x.note));
    if (x.note === PASS_UNBACKED) delete x.evidenceId; // BP-013: nor which evidence has a newer version
  }
  // an external auditor gets no member list and no member ids; the names on the shared records stay
  return scope ? withoutMemberIds({ ...out, members: [] }) : out;
}
/** Takes a control out of what the frameworks' requirements map to (the answer's own copies; the stored mapping stays for a restore). */
function dropControl(state: Record<string, Pick<FwState, "reqCtrl">>, id: string) {
  for (const st of Object.values(state)) for (const [req, ids] of Object.entries(st.reqCtrl ?? {})) if (ids.includes(id)) { const left = ids.filter((x) => x !== id); if (left.length) st.reqCtrl[req] = left; else delete st.reqCtrl[req]; }
}
/** BP-015: an archived control covers no requirement: readiness is counted without it. */
export async function withoutArchived(t: WsTx, state: Record<string, Pick<FwState, "reqCtrl">>) { for (const x of await archivedControls(t)) dropControl(state, x.id); }
export async function archivedControls(t: WsTx): Promise<Control[]> { const out: Control[] = []; await t.scan<Control>("control", { archived: true }, (b) => { out.push(...b.map((x) => x.data)); }); return out; }
async function frameworksData(t: WsTx) {
  const scope = await auditorScope(t); const sees = (id: string) => !scope || scope.frameworks.has(id); // an auditor: their engagements' frameworks
  const state: Record<string, FwState> = {}; for (const s of await t.list<FwState>("fw")) if (sees(s.id)) state[s.id] = s.data;
  if (scope) for (const [id, st] of Object.entries(state)) { // an auditor: requirement mappings name only the controls shared with them, and no member ids
    const reqCtrl: Record<string, string[]> = {};
    for (const [req, ids] of Object.entries(st.reqCtrl ?? {})) { const keep = ids.filter((x) => scope.controls.has(x)); if (keep.length) reqCtrl[req] = keep; }
    state[id] = withoutMemberIds({ ...st, reqCtrl });
  }
  if (!scope) await withoutArchived(t, state); else for (const x of (await t.getMany<Control>("control", [...scope.controls])).filter((y) => y.data.archived)) dropControl(state, x.id);
  return { library: LIB_FRAMEWORKS.filter((f) => sees(f.id)), state, custom: (await t.list<FwCustom>("fw-custom")).filter((x) => sees(x.id)).map((x) => ({ id: x.id, ...x.data })) };
}
/** One row per requirement of a framework, as the Frameworks page computes them, within what this person may see (none: an empty list). */
export async function frameworkRequirementsOf(t: WsTx, fwId: string): Promise<ReturnType<typeof requirementRows>> {
  const fws = await frameworksData(t); // an auditor: their frameworks, with mappings that name only the controls shared with them
  // only the controls this framework's requirements map to, read by id (paging: never a list of every control)
  const ids = [...new Set(Object.values(fws.state[fwId]?.reqCtrl ?? {}).flat())];
  const controls = (await t.getMany<Control>("control", ids)).map((x) => x.data).filter((x) => !x.archived);
  return requirementRows(fws, { controls }).filter((x) => x.fw === fwId);
}
/** GAP-008: the controls this person's export documents (Control list, matrix) cover: the shared ones that exist for an External Auditor, every
 *  control for anyone else (read a batch at a time, never the first 5,000), without the archived ones. */
export async function documentControls(t: WsTx): Promise<Control[]> {
  const scope = await auditorScope(t); const out: Control[] = [];
  if (scope) out.push(...(await t.getMany<Control>("control", [...scope.controls])).map((x) => x.data).filter((x) => !x.archived));
  else await t.scan<Control>("control", { archived: false }, (b) => { out.push(...b.map((x) => x.data)); });
  return out;
}
/** The frameworks a matrix may show as columns, by id: the library's and the company's own; for an auditor those of their engagements only, and
 *  any other id is refused as an unknown one. */
export async function matrixFrameworks(t: WsTx, want: unknown): Promise<string[]> {
  const scope = await auditorScope(t);
  const all = [...LIB_FRAMEWORKS.map((f) => f.id), ...(await t.list("fw-custom")).map((x) => x.id)].filter((id) => !scope || scope.frameworks.has(id)); if (want === undefined) return all;
  const ids = Array.isArray(want) ? [...new Set(want)] : []; if (!ids.length || ids.some((x) => !all.includes(x as string))) invalid("Choose the frameworks the matrix shows.");
  return ids as string[];
}
/** A test exists for an auditor only when it supports a control in their scope. */
const testInScope = (s: AuditorScope | null, x: Test) => !s || x.controls.some((id) => s.controls.has(id));
/** Phase 4c: a control is high-risk when a High or Extreme risk (its current rating) is mapped to it. */
async function highRisk(t: WsTx, controls: readonly string[]): Promise<boolean> {
  for (const cid of controls) {
    let hit = false;
    await t.scan("risk", { linked: { contains: [cid] }, curBand: { in: ["High", "Extreme"] } }, (b) => { if (b.length) hit = true; });
    if (hit) return true;
  }
  return false;
}
/** Phase 4c: the evidence a Pass names: accepted, unexpired, with a file (BP-016), linked to a control the test covers, and accepted by someone other than the
 *  tester (else a tester could accept their own workpaper and pass on it). */
async function passEvidenceOf(t: WsTx, test: Test, evidenceId: string, testerId: string): Promise<Evidence> {
  const e = (await t.get<Evidence>("evidence", evidenceId))?.data;
  if (!e || e.review.status !== "Accepted" || e.review.byId === testerId || evidenceExpired(e, isoDayOf(t.now)) || !e.attachments?.length || !(e.controls ?? []).some((c) => test.controls.includes(c))) refuse(TEST_EVIDENCE_BLOCK);
  return e!;
}
type ResultIn = { result: string; note: string; evidenceId?: string; population?: number; sample?: number; by: { name: string; id: string }; signedOff?: Test["signedOff"] };
/** Phase 4c: records a manual result (and when the test is next due); the caller audits it and re-evaluates the controls. */
async function applyResult(t: WsTx, rec: Rec<Test>, x: ResultIn) {
  const d = rec.data;
  Object.assign(d, { result: x.result, note: x.note, last: stamp(t.now), evidenceId: x.evidenceId, population: x.population, sample: x.sample, by: x.by, signedOff: x.signedOff });
  delete d.pending;
  if (isTestFrequency(d.cadence)) d.nextDue = nextDueOf(d.cadence, isoDayOf(t.now));
  await t.update("test", d.id, d, rec.version);
}
/* ---------- BP-015: archive, restore and delete ---------- */
/** Everything that names the control now (its impact when it is archived, and what stops its deletion). */
async function controlUse(t: WsTx, id: string): Promise<ControlUse> {
  const ids = async (kind: string, where: Where, label: (x: Record<string, unknown>) => string = () => "") => { const out: string[] = []; await t.scan<Record<string, unknown>>(kind, where, (b) => { for (const x of b) out.push([x.id, label(x.data)].filter(Boolean).join(" ")); }); return out; };
  const name = (x: Record<string, unknown>) => String(x.name ?? x.title ?? "").slice(0, 80); const has = (l: unknown) => Array.isArray(l) && l.includes(id);
  const requirements: string[] = [];
  for (const f of await t.list<FwState>("fw")) for (const [req, list] of Object.entries(f.data.reqCtrl ?? {})) if (has(list)) requirements.push(`${LIB_FRAMEWORKS.find((l) => l.id === f.id)?.name ?? f.id} ${req}`);
  const policies: string[] = []; await t.scan<{ name: string; mappedControls?: string[] }>("policy", {}, (b) => { for (const x of b) if (has(x.data.mappedControls)) policies.push(`${x.id} ${name(x.data)}`); });
  const issues: string[] = []; await t.scan<{ title: string; linkedControls?: string[] }>("issue", {}, (b) => { for (const x of b) if (has(x.data.linkedControls)) issues.push(`${x.id} ${name(x.data)}`); });
  const audits = (await t.list<Audit>("audit")).filter(({ data: a }) => has(a.shared?.controls) || has(a.frozenItems?.controls) || (a.tests ?? []).some((y) => y.ctrl === id)).map(({ data: a }) => `${a.id} ${a.name}`);
  return { requirements, policies, issues, audits, risks: await ids("risk", { linked: { contains: [id] } }, name), tests: await ids("test", { controls: { contains: [id] } }, name),
    evidence: await ids("evidence", { controls: { contains: [id] } }, name), requests: await ids("evidence-request", { controlId: id }) };
}
/** The open requests about the control: an exception that waits for a decision, and evidence asked for it. */
async function openAbout(t: WsTx, x: Control): Promise<string[]> {
  const waits = (await t.approvalsById((x.exceptions ?? []).map((e) => e.approvalId), EXC)).filter((a) => a.status === "Pending" && a.expiresAt > t.now).map((a) => `exception request ${a.id}`);
  const asked: string[] = []; await t.scan<EvidenceRequest>("evidence-request", { controlId: x.id, status: { in: ["Open", "Submitted", "Rejected", "Overdue"] } }, (b) => { asked.push(...b.map((y) => `evidence request ${y.id}`)); });
  return [...waits, ...asked];
}
/** Whether evidence, a test, an exception, an attestation or an audit was ever on it. An older control has no `used`: its own entries say. */
async function deleteBlockOf(t: WsTx, x: Control, use: ControlUse): Promise<string | null> {
  let ever = !!x.used || !!x.exceptions?.length || !!x.attestation || !!x.backingLost;
  for (let before: number | null = null; !ever;) {
    const page: RecordAuditEntry[] = await t.recordAudit({ kind: "control", id: x.id, legacy: ["control."], before, limit: 200 });
    ever = page.some((e) => /^control\.(status\.followed-tests|status\.held|exception\.|attested)/.test(e.action) || (e.action === "control.status.changed" && /\bevidence EV-/.test(e.target)));
    if (page.length < 200) break; before = page[page.length - 1].chainN;
  }
  return deleteControlBlock({ id: x.id, library: !!x.library, ever, use, restoring: !!x.archived && (await pendingOf(t, [CONTROL_RESTORE])).some((a) => a.subject === x.id) });
}
/** A second admin or owner approved the restore: the control is back where it was, and takes the status its tests and evidence give it now. */
registerFourEyes(CONTROL_RESTORE, { mod: "controls", apply: async (_d, t, a, by, ms) => {
  const id = String((a.payload as { controlId?: string }).controlId ?? a.subject ?? ""); const rec = await control(t, id); if (!rec.data.archived) invalid(`Control ${id} is not archived.`);
  const held = await frozenIn(t, "control", id); if (held) throw new WsRefused(frozenBlock("control", id, held), 409); // frozen since it was asked
  const was = rec.data.archived; delete rec.data.archived; await t.update("control", id, rec.data, rec.version);
  await t.audit("control.restored", `${id} approved by ${by}; requested by ${a.requestedByName}; archived ${was!.at.slice(0, 10)} by ${was!.by}: ${was!.reason}`);
  let fell = false; if ((await testsOf(t, id)).length) await followTests(t, [id], ms); else fell = !!(await backingLost(t, id, "the control was archived"));
  if (rec.data.ownerId !== t.actor.id) await t.notify(rec.data.ownerId, controlRestoredText(rec.data, fell), linkFor(ms, rec.data.ownerId, controlPath(id)));
} });
const sampleText = (x: { population?: number; sample?: number; evidenceId?: string }) =>
  `${x.population ? `; sample ${x.sample} of ${x.population}` : ""}${x.evidenceId ? `; evidence ${x.evidenceId}` : ""}`;

export function assuranceRoutes(h: WsHelpers) {
  const tx = <T,>(d: Deps, c: { actor: Actor }, w: (t: WsTx) => Promise<T>) => d.ws.tx(c.actor, d.now(), w);
  /** For an auditor, a framework or control outside their scope does not exist: answered before any other check. */
  const hide = async (d: Deps, c: { actor: Actor }, kind: "frameworks" | "controls", id: string, what: string) => {
    if (c.actor.role === "auditor") await tx(d, c, (t) => scopeGuard(t, kind, id, what));
  };

  /* ----- frameworks ----- */
  const fwData = wsRoute(h, "frameworks", async (d, _r, c) => ok(await tx(d, c, frameworksData)));
  const fwFlag = wsRoute(h, "frameworks", async (d, r, c) => {
    const fw = str(r.path[2], 80); const what = r.path[3]; const on = r.body.on === true;
    await hide(d, c, "frameworks", fw, "Framework");
    if (what !== "scope" && what !== "snooze") return missing("Setting");
    refuse(fwAdminBlock(c.actor.role));
    return tx(d, c, async (t) => {
      if (!(await fwExists(t, fw))) missing("Framework");
      const s = await fwState(t, fw);
      if (what === "scope") s.data.scope = on; else s.data.snooze = on;
      await saveFw(t, s);
      await t.audit(what === "scope" ? (on ? "framework.scope.in" : "framework.scope.out") : on ? "framework.snoozed" : "framework.resumed", fw);
      return ok();
    });
  });
  const fwAdd = wsRoute(h, "frameworks", async (d, r, c) => {
    refuse(fwAdminBlock(c.actor.role));
    const short = txt(r.body.short, 40); const name = txt(r.body.name, 120) || short; const version = txt(r.body.version, 40); { const bad = recordTitleBlock("Framework name", name); if (bad) invalid(bad); }
    const kind = (FW_KINDS as readonly string[]).includes(str(r.body.kind, 20)) ? str(r.body.kind, 20) : "Standard"; const region = txt(r.body.region, 60) || "Global";
    const template = str(r.body.template, 40) || null;
    const raw = Array.isArray(r.body.lines) ? r.body.lines : String(r.body.lines ?? "").split("\n");
    const lines = raw.map((x: unknown) => txt(x, 200)).filter(Boolean);
    if (lines.length > FW_MAX_LINES) invalid(`At most ${FW_MAX_LINES} requirements.`);
    const id = fwIdFor(short, template && /^[a-z0-9-]{2,40}$/.test(template) ? template : null);
    return tx(d, c, async (t) => {
      const bad = fwAddBlock({ short, exists: await fwExists(t, id), lines }); if (bad) invalid(bad);
      await t.insert("fw-custom", id, { name, short, kind, region, version, reqs: lines.map((l: string, i: number) => [`R${i + 1}`, l, "", ""]) } satisfies FwCustom);
      await t.audit("framework.added", name);
      return ok({ id });
    });
  });
  const fwMap = wsRoute(h, "frameworks", async (d, r, c) => {
    const fw = str(r.path[2], 80); const req = str(r.path[4], 80); const ctrl = str(r.body.control, 40); const on = r.body.on !== false;
    await hide(d, c, "frameworks", fw, "Framework");
    refuse(fwAdminBlock(c.actor.role));
    if (!ctrl) invalid("Choose a control first.");
    await assertNotFrozen(d, c.actor, "control", ctrl, `requirement mapping ${fw} ${req}`); // GAP-025: the control's mappings are part of it
    return tx(d, c, async (t) => {
      const reqs = await reqsOf(t, fw); if (!reqs) missing("Framework");
      if (!reqs!.some((x) => x[0] === req)) missing("Requirement");
      const cr = await control(t, ctrl); if (on) refuse(archivedControlBlock(cr.data));
      const before = [...((await fwState(t, fw)).data.reqCtrl[req] ?? [])];
      await setMapping(t, fw, req, ctrl, on, c.actor.name);
      const after = (await fwState(t, fw)).data.reqCtrl[req] ?? [];
      // WS7: the requirement is the record (its Activity), and the control's own Activity finds the entry through `controls`
      await t.audit(on ? "framework.req.map" : "framework.req.unmap", `${fw} ${req} ${on ? "←" : "✕"} ${ctrl}`, "Control", false, { record: { kind: "fw-req", id: `${fw}:${req}` }, changes: { controls: { from: before, to: after } } });
      return ok();
    });
  });
  const fwNa = wsRoute(h, "frameworks", async (d, r, c) => {
    const fw = str(r.path[2], 80); const req = str(r.path[4], 80); const on = r.body.on !== false; const reason = txt(r.body.reason, 500);
    await hide(d, c, "frameworks", fw, "Framework");
    refuse(fwAdminBlock(c.actor.role));
    if (on) { const bad = fwNaBlock(reason); if (bad) invalid(bad); }
    return tx(d, c, async (t) => {
      const reqs = await reqsOf(t, fw); if (!reqs) missing("Framework");
      if (!reqs!.some((x) => x[0] === req)) missing("Requirement");
      const s = await fwState(t, fw); const was = s.data.na[req]?.reason ?? null;
      if (on) s.data.na[req] = { reason, by: c.actor.name, byId: c.actor.id, date: isoUtc(t.now) };
      else if (s.data.na[req]) delete s.data.na[req]; else return ok();
      await saveFw(t, s);
      await t.audit(on ? "framework.req.na" : "framework.req.applicable", `${fw} ${req}`, "Control", false, { record: { kind: "fw-req", id: `${fw}:${req}` }, changes: { notApplicable: { from: was, to: on ? reason : null } } });
      return ok();
    });
  });

  /* ----- controls ----- */
  const ctrlData = wsRoute(h, "controls", async (d, _r, c) => { const members = await membersOf(d, c.actor); return ok(await tx(d, c, (t) => controlsData(t, members))); });
  const ctrlCreate = wsRoute(h, "controls", async (d, r, c) => {
    refuse(manageControlsBlock(c.actor.role));
    const title = txt(r.body.title, 200); { const bad = controlTitleBlock(title); if (bad) invalid(bad); } // longer titles are refused, never cut short
    const domain = CONTROL_DOMAINS.includes(str(r.body.domain, 40)) ? str(r.body.domain, 40) : CONTROL_DOMAINS[0];
    const owner = await memberRef(d, c.actor, { id: r.body.ownerId, name: r.body.owner });
    return tx(d, c, async (t) => {
      const id = await newControlId(t, domain);
      await t.insert("control", id, { id, title, domain, owner: owner.name, ownerId: owner.id, status: "Needs evidence", map: {}, custom: true } satisfies Control);
      await t.audit("control.created", `${id}, ${title}`);
      return ok({ id });
    });
  });
  /** Adopts controls from the shared library: the company's own copy, owned by a member, with the library's framework mappings. */
  const ctrlAdopt = wsRoute(h, "controls", async (d, r, c) => {
    refuse(manageControlsBlock(c.actor.role));
    const ids = (Array.isArray(r.body.ids) ? r.body.ids : []).map((x: unknown) => str(x, 40)).slice(0, 200) as string[];
    const picks = LIB_CONTROLS.filter((l) => ids.includes(l.id)); if (!picks.length) invalid("Choose at least one control from the library.");
    const owner = await memberRef(d, c.actor, { id: r.body.ownerId });
    return tx(d, c, async (t) => {
      const added: string[] = [];
      for (const l of picks) {
        if (await t.get("control", l.id)) continue; // already adopted
        await t.insert("control", l.id, { id: l.id, title: l.title, domain: l.domain, owner: owner.name, ownerId: owner.id, status: "Needs evidence", map: structuredClone(l.map), library: true } satisfies Control);
        for (const [fw, refs] of Object.entries(l.map)) { // the library's mappings that name a catalogue requirement count towards readiness
          const known = new Set((LIB_REQS[fw]?.r ?? []).map((x) => x[0]));
          for (const ref of refs) if (known.has(ref)) { const s = await fwState(t, fw); if (!(s.data.reqCtrl[ref] ?? []).includes(l.id)) { s.data.reqCtrl[ref] = [...(s.data.reqCtrl[ref] ?? []), l.id]; await saveFw(t, s); } }
        }
        added.push(l.id);
      }
      if (added.length) await t.audit("control.adopted", `${added.length} from the library: ${added.join(", ")}; owner ${owner.name}`);
      return ok({ added });
    });
  });
  const ctrlAction = wsRoute(h, "controls", async (d, r, c) => {
    const id = str(r.path[2], 40); const action = r.path[3]; const me = c.actor;
    await hide(d, c, "controls", id, "Control");
    // WS4: "Request evidence" creates an evidence request for this control (also the Controls bulk action); asking changes nothing on the control
    if (action === "evidence-request") return createRequest(d, me, { ...r.body, controlId: id, fw: undefined, ref: undefined, engagementId: undefined, title: undefined });
    await assertNotFrozen(d, me, "control", id, `control ${action}`); // GAP-025
    if (action === "archive" || action === "restore" || action === "delete") return lifecycle(d, c, id, action, r.body);
    const able = action === "exceptions" ? await approversFor(d, me, "controls", { kind: "control.exception", approverRoles: ["admin", "owner"] }) : [];
    const members = action === "owner" ? await membersOf(d, me) : []; // read before the unit of work (connGuard.ts)
    return tx(d, c, async (t) => {
      const rec = await control(t, id); const x = rec.data; const isOwner = x.ownerId === me.id; refuse(archivedControlBlock(x));
      if (action === "attestation") {
        refuse(attestBlock(me.role, isOwner, x.owner));
        const note = txt(r.body.note, 500); const bad = textBlock(note, 1, "A statement"); if (bad) invalid(bad);
        x.attestation = { by: me.name, byId: me.id, at: isoUtc(t.now), note };
        await t.update("control", id, x, rec.version); await t.audit("control.attested", `${id} by ${me.name}`);
        return ok(x.attestation);
      }
      if (action === "status") {
        const linked = (await testsOf(t, id)).length; // every linked test (paging phase 1b)
        refuse(setStatusBlock(me.role, isOwner, x.owner, linked));
        const status = str(r.body.status, 30); if (!(CONTROL_STATUSES as readonly string[]).includes(status)) invalid("Unknown status.");
        const reason = txt(r.body.reason, 500); const bad = textBlock(reason, 10); if (bad) invalid(bad);
        // GAP-091: Pass only on evidence linked to this control and accepted by someone other than its owner
        // paging phase 1b: the accepted evidence linked to this control, every item (read by containment), not the oldest 5,000
        // BP-016: an item without a file supports no new Pass
        const linkedEvidence: Evidence[] = [];
        if (status === "Pass") await t.scan<Evidence>("evidence", { controls: { contains: [id] }, reviewStatus: "Accepted" }, (b) => { linkedEvidence.push(...b.map((y) => y.data)); });
        const backing = status === "Pass" ? independentEvidence(withFile(linkedEvidence), id, (e) => e.review.byId === x.ownerId, isoDayOf(t.now)) : []; // phase 4c: unexpired
        refuse(passEvidenceBlock(status, backing.length));
        const from = x.status; x.status = status;
        const on = backing.length ? `; evidence ${backing.slice(0, 5).map((e) => `${e.id} accepted by ${e.review.by}`).join(", ")}` : "";
        await t.update("control", id, x, rec.version); await t.audit("control.status.changed", `${id}: ${from} → ${status} by ${me.name}: ${reason}${on}`);
        return ok(true);
      }
      if (action === "exceptions") {
        refuse(requestExceptionBlock(me.role));
        const input = { reason: txt(r.body.reason, 500), compensating: txt(r.body.compensating, 500), expires: str(r.body.expires, 10) };
        const bad = exceptionInputBlock(input, t.now, t.actor.tz); if (bad) invalid(bad);
        const aps = new Map((await t.approvalsById((x.exceptions ?? []).map((e) => e.approvalId), EXC)).map((a) => [a.id, a])); // by id (paging phase 1c)
        if ((x.exceptions ?? []).some((e) => exceptionStateOf(aps.get(e.approvalId)?.status, e.expires, isoDayOf(t.now), { now: t.now, expiresAt: e.expiresAt }) === "Pending")) invalid("An exception request for this control is already pending.");
        assertApprovers(me, able, { kind: "control.exception", forbid: [x.ownerId], needs: 1, none: NO_EXCEPTION_DECIDER });
        const a = await t.request({ kind: "control.exception", title: `Exception for ${id} ${x.title}`, subject: id, payload: { controlId: id, expires: input.expires }, needs: 1, approverRoles: ["admin", "owner"], forbid: [x.ownerId], ttlMs: EXCEPTION_TTL_H * 3600_000 });
        (x.exceptions ??= []).push({ id: `EX-${await t.next("exception", 0)}`, requestedBy: me.name, requestedById: me.id, at: isoUtc(t.now), ...input, expiresAt: endOfLocalDay(input.expires, t.actor.tz), approvalId: a.id });
        await t.update("control", id, x, rec.version); await t.audit("control.exception.requested", `${id} ${a.id} until ${input.expires} by ${me.name}`);
        return ok(a.id);
      }
      if (action === "mappings") {
        refuse(manageControlsBlock(me.role));
        const fw = str(r.body.fw, 80); const ref = txt(r.body.ref, 40); if (!ref) invalid("Requirement code is required.");
        if (r.body.on === false) { // whoever may add a code may take it off again; a catalogue code leaves the requirement's map too
          if ((await reqsOf(t, fw))?.some((q) => q[0] === ref) && ((await fwState(t, fw)).data.reqCtrl[ref] ?? []).includes(id)) await setMapping(t, fw, ref, id, false, me.name);
          const mapped = (m: Control["map"]) => (Object.hasOwn(m, fw) ? m[fw] : []); const now = await control(t, id); const refs = mapped(now.data.map);
          if (refs.includes(ref)) { now.data.map[fw] = refs.filter((y) => y !== ref); if (!now.data.map[fw].length) delete now.data.map[fw]; await t.update("control", id, now.data, now.version); }
          else if (!mapped(x.map).includes(ref)) return ok(x.map); // off already
          await t.audit("control.mapping.removed", `${id} ✕ ${fw} ${ref}`);
          return ok((await control(t, id)).data.map);
        }
        if (!(await fwExists(t, fw))) missing("Framework");
        if ((x.map[fw] ?? []).includes(ref)) return ok(x.map);
        x.map[fw] = [...(x.map[fw] ?? []), ref];
        await t.update("control", id, x, rec.version);
        const reqs = await reqsOf(t, fw);
        if (reqs?.some((q) => q[0] === ref)) await setMapping(t, fw, ref, id, true, me.name); // a catalogue requirement: it counts towards readiness too
        await t.audit("control.mapping.added", `${id} → ${fw} ${ref}`);
        return ok((await control(t, id)).data.map);
      }
      if (action === "owner") {
        refuse(manageControlsBlock(me.role));
        const o = memberIn(members, me, { id: r.body.ownerId }, false);
        if (o.id === x.ownerId) return ok();
        // As for policies: an admin cannot take a control over and then attest it or set its status alone (SOD_MATRIX section 3, Control).
        if (o.id === me.id) refuse("Segregation of duties: you cannot make yourself the owner of a control. Ask another admin or owner to assign it to you.");
        const from = x.owner; const was = x.ownerId; x.owner = o.name; x.ownerId = o.id;
        await t.update("control", id, x, rec.version); await t.audit("control.owner.changed", `${id}: ${from} → ${o.name}`);
        await t.notify(o.id, controlOwnerGainedText(me.name, x), linkFor(members, o.id, controlPath(id))); // BP-014 (the new owner is never the person asking)
        if (was && was !== me.id && members.some((m) => m.id === was)) await t.notify(was, controlOwnerLostText(me.name, x, o.name), linkFor(members, was, controlPath(id)));
        return ok();
      }
      return missing("Action");
    });
  });
  /** BP-015: what archiving the control would take out, shown before it is archived, and why it cannot be archived or deleted now. */
  const ctrlImpact = wsRoute(h, "controls", async (d, r, c) => {
    const id = str(r.path[2], 40); await hide(d, c, "controls", id, "Control"); refuse(manageControlsBlock(c.actor.role));
    return ok(await tx(d, c, async (t) => {
      const x = (await control(t, id)).data; const use = await controlUse(t, id); const held = await frozenIn(t, "control", id);
      return { use, archiveBlock: held ? frozenBlock("control", id, held) : archiveControlBlock({ id, archived: !!x.archived, open: await openAbout(t, x) }), deleteBlock: held ? frozenBlock("control", id, held) : await deleteBlockOf(t, x, use),
        restorePending: (await pendingOf(t, [CONTROL_RESTORE])).some((a) => a.subject === id) };
    }));
  });
  /** BP-015: archive (a reason; at once), restore (a reason; a second admin or owner approves) and delete (a reason; only a custom control that
   *  nothing ever named). Not while an engagement holds the control frozen (the caller checks it). */
  const lifecycle = async (d: Deps, c: { actor: Actor }, id: string, action: "archive" | "restore" | "delete", b: Record<string, unknown>) => {
    refuse(manageControlsBlock(c.actor.role)); const me = c.actor; const reason = txt(b.reason, 500);
    const others = action === "restore" ? await approversFor(d, me, "controls", { kind: CONTROL_RESTORE, approverRoles: ["admin", "owner"] }) : []; const members = action === "archive" ? await membersOf(d, me) : []; // read before the unit of work (connGuard.ts)
    return tx(d, c, async (t) => {
      const rec = await control(t, id); const x = rec.data;
      const bad = textBlock(reason, 10, action === "archive" ? CONTROL_ARCHIVE_REASON : action === "restore" ? CONTROL_RESTORE_REASON : CONTROL_DELETE_REASON); if (bad) invalid(bad);
      if (action === "restore") {
        if (!x.archived) invalid(`Control ${id} is not archived.`);
        if ((await pendingOf(t, [CONTROL_RESTORE])).some((a) => a.subject === id)) invalid(`Restoring control ${id} already waits for approval.`);
        if (!others.length) invalid(noApproverText(me, CONTROL_RESTORE, "No other company admin or owner can approve this. Invite one first."));
        const a = await t.request({ kind: CONTROL_RESTORE, title: `Restore control ${id} ${x.title.slice(0, 80)}`, subject: id, payload: { controlId: id, reason }, needs: 1, approverRoles: ["admin", "owner"], forbid: [], ttlMs: CONTROL_RESTORE_TTL_H * 3600_000 });
        await t.audit("control.restore.requested", `${id} (${a.id}) by ${me.name}: ${reason}`);
        return ok({ approvalId: a.id });
      }
      const use = await controlUse(t, id);
      if (action === "archive") {
        const why = archiveControlBlock({ id, archived: !!x.archived, open: await openAbout(t, x) }); if (why) throw new WsRefused(why, 409);
        x.archived = { at: isoUtc(t.now), by: me.name, byId: me.id, reason };
        await t.update("control", id, x, rec.version); await t.audit("control.archived", `${id} ${x.title} (${x.status}, owner ${x.owner}) by ${me.name}: ${reason}; linked when archived: ${controlUseText(use)}`);
        if (x.ownerId !== me.id) await t.notify(x.ownerId, `${me.name} archived control ${id} ${x.title.slice(0, 80)}, which you own.`, linkFor(members, x.ownerId, controlPath(id)));
        return ok({ use });
      }
      const why = await deleteBlockOf(t, x, use); if (why) throw new WsRefused(why, 409);
      await t.remove("control", id, rec.version); await t.audit("control.deleted", `${id} ${x.title} (owner ${x.owner}) by ${me.name}: ${reason}`);
      return ok(true);
    });
  };
  const exceptionDecide = wsRoute(h, "controls", async (d, r, c) => {
    const id = str(r.path[2], 40); const exId = str(r.path[4], 60); const decision = str(r.body.decision, 10); const me = c.actor;
    await hide(d, c, "controls", id, "Control");
    if (!["approve", "reject", "withdraw"].includes(decision)) invalid("Choose approve, reject or withdraw.");
    if (decision === "approve") await assertNotFrozen(d, me, "control", id, "exception approval"); // GAP-025: rejecting or withdrawing leaves it as it was
    return tx(d, c, async (t) => {
      const rec = await control(t, id); const x = (rec.data.exceptions ?? []).find((e) => e.id === exId) ?? missing("Exception"); refuse(archivedControlBlock(rec.data));
      const a = (await t.approval(x.approvalId, EXC)) ?? missing("Request");
      if (decision === "withdraw") {
        if (a.requestedBy !== me.id) refuse("Only the requester can withdraw a request.");
        if (a.status !== "Pending") refuse(`Request is ${a.status.toLowerCase()}.`);
        await t.setApproval(a.id, "Withdrawn"); await t.audit("approval.control.exception.withdrawn", `${a.title} (${a.id})`, "Approval");
        await t.audit("control.exception.withdrawn", `${id} ${x.id} by ${me.name}`);
        return ok(true);
      }
      const state = exceptionStateOf(a.status === "Pending" && a.expiresAt <= t.now ? "Expired" : a.status, x.expires, isoDayOf(t.now), { now: t.now, expiresAt: x.expiresAt });
      refuse(decideExceptionBlock(state, decidingRole(me, a), me.id === x.requestedById || me.id === rec.data.ownerId),
        approvalBlock({ key: me.id, base: baseOf(me, a) }, { status: a.status, expiresAt: a.expiresAt, approverRoles: a.approverRoles, requestedBy: a.requestedBy, forbid: a.forbid, votes: a.votes.map((v) => v.by) }, t.now));
      const reason = txt(r.body.reason, 300); const bad = reasonBlock(reason); if (bad) invalid(bad);
      if (decision === "approve") { await t.vote(a.id, reason); await t.setApproval(a.id, "Approved", reason); await t.audit("approval.control.exception.approved", `${a.title} (${a.id}); reason: ${reason}`, "Approval"); }
      else { await t.setApproval(a.id, "Rejected", reason); await t.audit("approval.control.exception.rejected", `${a.title} (${a.id}); reason: ${reason}`, "Approval"); }
      await t.audit(`control.exception.${decision === "approve" ? "approved" : "rejected"}`, `${id} ${x.id} by ${me.name} (requester ${x.requestedBy}), expires ${x.expires}`);
      x.decidedBy = me.name; x.decidedReason = reason; await t.update("control", id, rec.data, rec.version);
      await tellAbout(t, a.requestedBy, a, requestDecidedText(me.name, a.title, decision === "approve" ? "approved" : "rejected", reason));
      return ok(true);
    });
  }, { decides: true });

  /* ----- tests ----- */
  const testCreate = wsRoute(h, "controls", async (d, r, c) => {
    refuse(manageControlsBlock(c.actor.role));
    const name = txt(r.body.name, 200); if (!name) invalid("Test name is required."); { const bad = recordTitleBlock("Test name", name); if (bad) invalid(bad); }
    const ctrl = str(r.body.control, 40);
    return tx(d, c, async (t) => {
      if (ctrl) { refuse(archivedControlBlock((await control(t, ctrl)).data)); await controlsUsed(t, [ctrl]); }
      const id = `TST-${String(await t.next("test", 6)).padStart(2, "0")}`;
      await t.insert("test", id, { id, name, source: txt(r.body.source, 80) || "Custom", controls: ctrl ? [ctrl] : [], logic: txt(r.body.logic, 500) || "Custom condition", result: "Needs data", cadence: "On demand", last: "Not yet run", items: [] } satisfies Test);
      await t.audit("test.created", name);
      return ok({ id });
    });
  });
  const testAction = wsRoute(h, "controls", async (d, r, c) => {
    const id = str(r.path[2], 40); const action = r.path[3];
    // phase 4c: the governance settings and the active members (those who may sign a Pass off are told of it), read before the unit of work (connGuard.ts)
    const g = action === "result" || action === "signoff" ? await governanceIn(d, c.actor) : null;
    const members = await membersOf(d, c.actor);
    return tx(d, c, async (t) => {
      const rec = (await t.get<Test>("test", id)) ?? missing("Test");
      if (!testInScope(await auditorScope(t), rec.data)) missing("Test");
      if (["run", "result", "signoff", "frequency"].includes(action) && rec.data.controls.length) { // BP-015: a result would set the control's status on its restore
        const covered = await t.getMany<Control>("control", rec.data.controls); refuse(covered.length && covered.every((x) => x.data.archived) ? TEST_ARCHIVED_BLOCK : null);
      }
      if (action === "run") {
        refuse(runTestsBlock(c.actor.role));
        // GAP-006: re-evaluates the controls from the result as recorded; the result's time (`last`) is never re-stamped, for a manual test or
        // an integration's (which only its sync records)
        rec.data.evaluated = stamp(t.now); await t.update("test", id, rec.data, rec.version);
        await t.audit("test.run", `${id} ${rec.data.name}: re-evaluated from its result ${rec.data.result} (recorded ${rec.data.last})`);
        await followTests(t, rec.data.controls, members); return ok(true);
      }
      // The controls this test covers that the caller owns: the owner of a control neither tests it nor removes its tests.
      const ownedBy = async () => { const out: string[] = []; for (const cid of rec.data.controls) { const cr = await t.get<Control>("control", cid); if (cr?.data.ownerId === c.actor.id) out.push(cid); } return out; };
      if (action === "result") { // a manual test: a person records what they found
        refuse(runTestsBlock(c.actor.role));
        if (isAutomated(id)) refuse(INTEGRATION_RESULT_BLOCK);
        const result = str(r.body.result, 20); if (!(TEST_RESULTS as readonly string[]).includes(result)) invalid("Choose Pass, Fail or Needs data.");
        const note = txt(r.body.note, 500); const bad = textBlock(note, 10, "A note on what was checked"); if (bad) invalid(bad);
        // The result moves the status of the controls it covers: the owner of any of them does not test their own control.
        const owned = await ownedBy();
        if (owned.length) refuse(`Segregation of duties: you own ${owned.join(", ")}, which this test covers, so someone else must record its result.`);
        const me = { name: c.actor.name, id: c.actor.id };
        // phase 4c: a Fail or Needs data is recorded at once (it can only take a control's status down)
        if (result !== "Pass") {
          await applyResult(t, rec, { result, note, by: me });
          await t.audit("test.result.recorded", `${id} ${rec.data.name}: ${result} by ${c.actor.name}: ${note}`, "Control", false, failedHook(rec.data));
          await followTests(t, rec.data.controls, members); return ok({ pending: false });
        }
        // phase 4c (review items 6 and O2): a Pass names its evidence and the population and sample, as the company's settings require
        const evidenceId = str(r.body.evidenceId, 40);
        if (!evidenceId && settingOf<string>(g, "controls.testEvidence") === "required") refuse(TEST_EVIDENCE_BLOCK);
        if (evidenceId) await passEvidenceOf(t, rec.data, evidenceId, c.actor.id);
        const badSample = sampleBlock(r.body.population, r.body.sample, settingOf<string>(g, "controls.testSample") === "required"); if (badSample) invalid(badSample);
        const counts = r.body.population === undefined || r.body.population === null || r.body.population === "" ? {} : { population: Number(r.body.population), sample: Number(r.body.sample) };
        const mode = settingOf<string>(g, "controls.testSignoff");
        if (mode === "all" || (mode === "high" && await highRisk(t, rec.data.controls))) {
          // a second person signs the Pass off before it moves the controls
          rec.data.pending = { note, evidenceId: evidenceId || undefined, ...counts, by: c.actor.name, byId: c.actor.id, at: isoUtc(t.now) };
          await t.update("test", id, rec.data, rec.version);
          await t.audit("test.result.submitted", `${id} ${rec.data.name}: Pass by ${c.actor.name}, awaiting sign-off: ${note}${sampleText({ ...counts, evidenceId })}`);
          for (const m of await signersOf(t, rec.data, members)) await t.notify(m.id, testSignoffAskText(c.actor.name, id, rec.data.name), `/ws/controls/test/${encodeURIComponent(id)}`);
          return ok({ pending: true });
        }
        await applyResult(t, rec, { result, note, evidenceId: evidenceId || undefined, ...counts, by: me });
        await t.audit("test.result.recorded", `${id} ${rec.data.name}: ${result} by ${c.actor.name}: ${note}${sampleText({ ...counts, evidenceId })}`);
        await followTests(t, rec.data.controls, members); return ok({ pending: false });
      }
      if (action === "signoff") { // phase 4c: a second person confirms or returns a Pass waiting for sign-off
        refuse(runTestsBlock(c.actor.role));
        if (isAutomated(id)) refuse(INTEGRATION_RESULT_BLOCK);
        const p = rec.data.pending; if (!p) throw new WsConflict("No Pass on this test is waiting for sign-off.");
        const decision = str(r.body.decision, 10); if (decision !== "confirm" && decision !== "return") invalid("Choose confirm or return.");
        const note = txt(r.body.note, 500); const bad = textBlock(note, 10, "A sign-off note"); if (bad) invalid(bad);
        refuse(testSignoffBlock(c.actor.role, p.byId === c.actor.id, await ownedBy()));
        if (decision === "return") {
          delete rec.data.pending; if (rec.data.note) rec.data.note = passReturnedNote(rec.data.note);
          await t.update("test", id, rec.data, rec.version);
          await t.audit("test.result.returned", `${id} ${rec.data.name}: Pass by ${p.by} returned by ${c.actor.name}: ${note}`);
          await t.notify(p.byId, `${c.actor.name} returned your Pass on test ${id}: ${note.slice(0, 200)}`, linkFor(members, p.byId, `/ws/controls/test/${encodeURIComponent(id)}`));
          return ok(true);
        }
        if (p.evidenceId) await passEvidenceOf(t, rec.data, p.evidenceId, p.byId); // still accepted, linked and unexpired
        if (settingOf<string>(g, "controls.testEvidence") === "required" && !p.evidenceId) refuse(TEST_EVIDENCE_BLOCK);
        await applyResult(t, rec, { result: "Pass", note: p.note, evidenceId: p.evidenceId, population: p.population, sample: p.sample, by: { name: p.by, id: p.byId }, signedOff: { name: c.actor.name, id: c.actor.id, at: isoUtc(t.now) } });
        await t.audit("test.result.signed_off", `${id} ${rec.data.name}: Pass by ${p.by} signed off by ${c.actor.name}: ${note}${sampleText(p)}`);
        await t.notify(p.byId, testSignedOffText(c.actor.name, id, rec.data.name), linkFor(members, p.byId, `/ws/controls/test/${encodeURIComponent(id)}`));
        await followTests(t, rec.data.controls, members); return ok(true);
      }
      if (action === "frequency") { // phase 4c (review item 2): how often the test is due; the scheduler (job 1) announces it
        refuse(manageControlsBlock(c.actor.role));
        if (isAutomated(id)) refuse("An integration's test follows its sync; its frequency is not set by hand.");
        const f0: unknown = r.body.frequency; if (!isTestFrequency(f0)) return invalid("Choose a frequency: On demand, Weekly, Monthly, Quarterly, Semi-annually or Annually.");
        const f = f0; const from = rec.data.cadence; const base = /^\d{4}-\d{2}-\d{2}/.test(rec.data.last) ? rec.data.last.slice(0, 10) : isoDayOf(t.now);
        rec.data.cadence = f; rec.data.nextDue = nextDueOf(f, base);
        await t.update("test", id, rec.data, rec.version);
        await t.audit("test.frequency.set", `${id} ${rec.data.name}: ${from} → ${f}${rec.data.nextDue ? `, next due ${rec.data.nextDue}` : ""} by ${c.actor.name}`);
        return ok({ nextDue: rec.data.nextDue ?? null });
      }
      if (action === "deactivate") {
        refuse(manageControlsBlock(c.actor.role));
        if (isAutomated(id)) refuse(INTEGRATION_DEACTIVATE_BLOCK);
        const owned = await ownedBy(); // without its tests, the owner would set the control's status alone
        if (owned.length) refuse(`Segregation of duties: you own ${owned.join(", ")}, which this test covers, so someone else must deactivate it.`);
        await t.remove("test", id, rec.version); await t.audit("test.deactivated", id);
        await checksRemoved(t, rec.data.controls, members, "deactivated"); return ok(true);
      }
      return missing("Action");
    });
  });
  const testSync = wsRoute(h, "controls", async (d, _r, c) => {
    refuse(runTestsBlock(c.actor.role)); const members = await membersOf(d, c.actor); // read before the unit of work (connGuard.ts)
    return tx(d, c, async (t) => {
      // every manual test, a batch at a time (paging phase 1b: never the oldest 5,000; refused past the scan's maximum, never cut)
      // an automated test's time is its last sync, never re-stamped; GAP-006: a manual test's result time is not re-stamped either, only
      // when it was last evaluated
      let n = 0; const controls: string[] = [];
      await t.scan<Test>("test", {}, async (b) => { for (const x of b) if (!isAutomated(x.id)) { x.data.evaluated = stamp(t.now); await t.update("test", x.id, x.data, x.version); n++; controls.push(...x.data.controls); } });
      await t.audit("tests.synced", `${n} tests re-evaluated from their recorded results`);
      await followTests(t, controls, members); return ok(true);
    });
  });

  return {
    "GET ws/data/frameworks": fwData, "POST ws/frameworks": fwAdd, "POST ws/frameworks/:id/:what": fwFlag,
    "POST ws/frameworks/:id/requirements/:req/map": fwMap, "POST ws/frameworks/:id/requirements/:req/na": fwNa,
    "GET ws/data/controls": ctrlData, "POST ws/controls": ctrlCreate, "POST ws/controls/adopt": ctrlAdopt, "GET ws/controls/:id/impact": ctrlImpact, "POST ws/controls/:id/:action": ctrlAction,
    "POST ws/controls/:id/exceptions/:exId": exceptionDecide,
    "POST ws/tests": testCreate, "POST ws/tests/sync": testSync, "POST ws/tests/:id/:action": testAction,
  };
}
