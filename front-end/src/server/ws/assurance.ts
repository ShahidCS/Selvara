/* Server-only. Frameworks, Controls and Tests on the server (production programme group 1; inventory: docs/architecture/inventory/group1-*.md).
   Every rule is the shared one in src/lib/rulesWs.ts (the demonstration explains with the same functions); people are compared by user id.
   Differences from the demonstration, on purpose (listed in the PR): the requirement-side and control-side mappings are kept in step (the
   demonstration lets them drift), a framework's version is stored, a company adopts controls from the shared library instead of starting
   with synthetic ones, nothing is seeded by hashing, a manual test's result is recorded by a person, and there is no simulated ticketing. Also: frameworks start out of
   scope, only one exception request may be pending per control and its requester may withdraw it, custom control ids never take a library id. */
import {
  endOfLocalDay, CONTROL_STATUSES, EXCEPTION_TTL_H, FW_KINDS, FW_MAX_LINES, TEST_RESULTS, attestBlock, decideExceptionBlock, exceptionInputBlock, exceptionStateOf, fwAddBlock,
  fwAdminBlock, fwIdFor, fwNaBlock, independentEvidence, INTEGRATION_DEACTIVATE_BLOCK, INTEGRATION_RESULT_BLOCK, isIntegrationTest, isoDayOf, isTestFrequency, manageControlsBlock, nextDueOf, passEvidenceBlock, sampleBlock, TEST_EVIDENCE_BLOCK, TEST_SIGNOFF_SELF, evidenceExpired, requestExceptionBlock, runTestsBlock, setStatusBlock, statusFromTests, textBlock,
  controlTitleBlock,
  recordTitleBlock,
} from "@/lib/rulesWs";
import { approvalBlock, reasonBlock } from "@/lib/rules";
import { settingOf } from "@/lib/governance";
import { requirementRows } from "@/lib/exportDatasets";
import type { Deps } from "../types";
import { LIB_CONTROLS, LIB_FRAMEWORKS, LIB_REQS } from "./catalogue";
import { assertNotFrozen, auditorScope, frozenIn, scopeGuard, withoutMemberIds, withoutUnsharedEvidence, type AuditorScope } from "./audits";
import { approvalsView, governanceIn, invalid, memberIn, memberRef, membersOf, missing, namesOf, ok, refuse, str, sweepApprovals, sweepDue, txt, wsRoute, type Member, type WsHelpers, baseOf, decidingRole } from "./common";
import { WsConflict, isoUtc, type Actor, type Rec, type WsTx } from "./store";
import type { Evidence } from "./evidence";
import { createRequest } from "./evidenceRequests";

export interface Exception { id: string; requestedBy: string; requestedById: string; at: string; reason: string; compensating: string; expires: string; /** EDGE-16: the UTC instant the expiry day ends where it was chosen */ expiresAt?: number; approvalId: string; expiryLogged?: boolean }
export interface Control { id: string; title: string; domain: string; owner: string; ownerId: string; status: string; map: Record<string, string[]>; custom?: boolean; library?: boolean; attestation?: { by: string; byId: string; at: string; note: string }; exceptions?: Exception[]; /** BP-007: a hand-set Pass that lost its evidence while an engagement held the control frozen (why); decided when the engagement completes */ backingLost?: string }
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
 *  control are read by containment, or for many controls every test once (refused past the scan's maximum, never cut). */
export async function followTests(t: WsTx, ids: string[]) {
  const want = [...new Set(ids)]; let byControl: Map<string, Test[]> | null = null;
  if (want.length > FOLLOW_ONE_READ) {
    const m = new Map<string, Test[]>(want.map((id) => [id, []]));
    await t.scan<Test>("test", {}, (b) => { for (const x of b) for (const id of Array.isArray(x.data.controls) ? new Set(x.data.controls) : []) m.get(id)?.push(x.data); });
    byControl = m;
  }
  for (const id of want) {
    const c = await t.get<Control>("control", id); if (!c) continue;
    const next = statusFromTests((byControl?.get(id) ?? await testsOf(t, id)).map((x) => x.result));
    if (next && next !== c.data.status) {
      if (await frozenIn(t, "control", id)) continue; // GAP-025: held as frozen; the tests move it when the engagement completes (controlsReleased)
      const from = c.data.status; c.data.status = next; await t.update("control", id, c.data, c.version);
      await t.audit("control.status.followed-tests", `${id}: ${from} → ${next} (automated tests)`);
    }
  }
}
/** BP-007: what happens when accepted evidence stops counting: it expired, was changed (so it waits for review again), lost a control or was
 *  deleted. Every manual test Pass that names it needs data and its controls follow; a control without tests that was set to Pass by hand
 *  keeps it only while other accepted, unexpired evidence from someone other than its owner supports it. Called after the item is stored.
 *  `controls`: the links before and after the change (default: the item's own). `counted`: false when the item was not accepted, so no
 *  hand-set Pass rested on it (a test that still names it is corrected all the same). */
export async function evidenceStopped(t: WsTx, e: Evidence, x: { why: string; action?: string; controls?: readonly string[]; counted?: boolean }) {
  const follow = new Set<string>();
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
    if (!tests.length && x.counted !== false) await backingLost(t, cid, `evidence ${e.id} ${x.why}`); // a control with tests follows them
  }
  if (follow.size) await followTests(t, [...follow]);
}
/** A control without tests lost evidence: its Pass falls to Needs evidence unless other independent evidence supports it. */
async function backingLost(t: WsTx, cid: string, why: string) {
  const rec = await t.get<Control>("control", cid); if (!rec || rec.data.status !== "Pass") return;
  const linked: Evidence[] = [];
  await t.scan<Evidence>("evidence", { controls: { contains: [cid] }, reviewStatus: "Accepted" }, (b) => { linked.push(...b.map((y) => y.data)); });
  if (independentEvidence(linked, cid, (y) => y.review.byId === rec.data.ownerId, isoDayOf(t.now)).length) return;
  if (await frozenIn(t, "control", cid)) { // GAP-025: held as frozen, and decided when the engagement completes
    rec.data.backingLost = why; await t.update("control", cid, rec.data, rec.version);
    await t.audit("control.status.held", `${cid}: Pass kept while its populations are frozen: ${why} and no other unexpired independent evidence supports it`, "Control", true);
    return;
  }
  const to: (typeof CONTROL_STATUSES)[number] = "Needs evidence"; rec.data.status = to; await t.update("control", cid, rec.data, rec.version);
  await t.audit("control.status.changed", `${cid}: Pass → ${to} by System: ${why} and no other unexpired independent evidence supports it`, "Control", true);
}
/** BP-004, BP-007: an engagement completed, so the controls it held frozen take the status their tests and evidence give them now. */
export async function controlsReleased(t: WsTx, ids: readonly string[]) {
  await followTests(t, [...ids]);
  for (const id of ids) {
    const c = await t.get<Control>("control", id); const why = c?.data.backingLost; if (!c || !why) continue;
    delete c.data.backingLost; await t.update("control", id, c.data, c.version);
    if (!(await testsOf(t, id)).length) await backingLost(t, id, why);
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
  await t.scan<Control>("control", { exceptionOpen: true }, async (batch) => {
    const aps = new Map((await t.approvalsById(batch.flatMap((c) => (c.data.exceptions ?? []).filter((x) => !x.expiryLogged).map((x) => x.approvalId)), EXC)).map((a) => [a.id, a]));
    for (const c of batch) {
      let changed = false;
      for (const x of c.data.exceptions ?? []) {
        const a = aps.get(x.approvalId);
        if (!x.expiryLogged && a?.status === "Approved" && exceptionStateOf(a.status, x.expires, today, { now: t.now, expiresAt: x.expiresAt }) === "Expired") { x.expiryLogged = true; changed = true; n++; await t.audit("control.exception.expired", `${c.id} ${x.id} expired ${x.expires}`); }
      }
      if (changed) await t.update("control", c.id, c.data, c.version);
    }
  });
  return n;
}
/** Scheduler job 2 (and every read of the controls): an automated Pass not synced for 3 days needs data again. Returns how many decayed. */
export async function decayStale(t: WsTx): Promise<number> {
  // an automated Pass not refreshed for 3 days needs data again (syncs run when an admin opens Integrations; the scheduler's daily run records the decay too). Paging phase 1b:
  // only the tests that passed and were last synced before then are read; at most SWEEP_MAX a request, the next continues
  const stale: string[] = []; let n = 0;
  await sweepDue<Test>(t, "test", { result: "Pass", syncedAt: { lt: t.now - AUTOMATED_STALE } }, async (x) => {
    if (!(isAutomated(x.id) && x.data.result === "Pass" && x.data.syncedAt && t.now - x.data.syncedAt > AUTOMATED_STALE)) return false;
    Object.assign(x.data, { result: "Needs data", items: [], note: "Not refreshed for 3 days: an admin opens Integrations to sync it." }); await t.update("test", x.id, x.data, x.version);
    await t.audit("test.result.recorded", `${x.id} ${x.data.name}: Needs data by System: not refreshed for 3 days`, "Control", true); stale.push(...x.data.controls); n++;
    return true;
  });
  if (stale.length) await followTests(t, stale);
  return n;
}

async function controlsData(t: WsTx, members: Member[]) { // members read before the unit of work (connGuard.ts)
  await sweepExceptions(t); await decayStale(t);
  const names = namesOf(members);
  const scope = await auditorScope(t); const sees = (id: string) => !scope || scope.controls.has(id); // an auditor: only what is shared with them
  // automated tests name employees' accounts as evidence: only admins (who see them in Integrations anyway) get those names
  const tests = (await t.list<Test>("test")).map((x) => x.data).map((x) => (isAutomated(x.id) && t.actor.role !== "admin" && x.items.length ? { ...x, items: [{ item: `${x.items.length} item${x.items.length === 1 ? "" : "s"} (an admin sees them in Integrations)`, result: x.result }] } : x));
  const out = { controls: (await t.list<Control>("control")).map((x) => x.data).filter((x) => sees(x.id)).map((x) => (scope ? { ...x, backingLost: undefined } : x)), // why a Pass is held is for the company, not its auditor
    tests: tests.filter((x) => !scope || x.controls.some(sees)).map((x) => (scope ? { ...x, controls: x.controls.filter(sees) } : x)), // an auditor: only shared control ids
    approvals: (await approvalsView(t, EXC, names)).filter((a) => sees(String(a.subject ?? ""))), members, library: LIB_CONTROLS };
  if (scope) for (const x of out.tests) { // nor the id of evidence that is not shared with them (every row is their own copy, above)
    if (x.evidenceId && !scope.evidence.has(x.evidenceId)) delete x.evidenceId;
    if (x.pending?.evidenceId && !scope.evidence.has(x.pending.evidenceId)) x.pending = { ...x.pending, evidenceId: undefined };
    if (x.note) x.note = withoutUnsharedEvidence(scope, x.note);
  }
  // an external auditor gets no member list and no member ids; the names on the shared records stay
  return scope ? withoutMemberIds({ ...out, members: [] }) : out;
}
async function frameworksData(t: WsTx) {
  const scope = await auditorScope(t); const sees = (id: string) => !scope || scope.frameworks.has(id); // an auditor: their engagements' frameworks
  const state: Record<string, FwState> = {}; for (const s of await t.list<FwState>("fw")) if (sees(s.id)) state[s.id] = s.data;
  if (scope) for (const [id, st] of Object.entries(state)) { // an auditor: requirement mappings name only the controls shared with them, and no member ids
    const reqCtrl: Record<string, string[]> = {};
    for (const [req, ids] of Object.entries(st.reqCtrl ?? {})) { const keep = ids.filter((x) => scope.controls.has(x)); if (keep.length) reqCtrl[req] = keep; }
    state[id] = withoutMemberIds({ ...st, reqCtrl });
  }
  return { library: LIB_FRAMEWORKS.filter((f) => sees(f.id)), state, custom: (await t.list<FwCustom>("fw-custom")).filter((x) => sees(x.id)).map((x) => ({ id: x.id, ...x.data })) };
}
/** GAP-004: a framework's gap report as the server counts it from the lists this person reads (an External Auditor's scope applies, as in
 *  Frameworks): its name and the requirements not Met, the rows the browser's file holds. Null when the framework does not exist for them or
 *  has no requirement catalogue (no gap report is offered). */
export async function gapReportOf(t: WsTx, fwId: string): Promise<{ name: string; gaps: number } | null> {
  const rows = await frameworkRequirementsOf(t, fwId);
  return rows.length ? { name: String(rows[0].fwName), gaps: rows.filter((x) => x.status !== "Met").length } : null;
}
/** One row per requirement of a framework, as the Frameworks page computes them, within what this person may see (none: an empty list). */
export async function frameworkRequirementsOf(t: WsTx, fwId: string): Promise<ReturnType<typeof requirementRows>> {
  const fws = await frameworksData(t); // an auditor: their frameworks, with mappings that name only the controls shared with them
  // only the controls this framework's requirements map to, read by id (paging: never a list of every control)
  const ids = [...new Set(Object.values(fws.state[fwId]?.reqCtrl ?? {}).flat())];
  const controls = (await t.getMany<Control>("control", ids)).map((x) => x.data);
  return requirementRows(fws, { controls }).filter((x) => x.fw === fwId);
}
/** GAP-008: how many controls this person's export documents (Control list, matrix) cover: the shared ones that exist for an
 *  External Auditor, every control for anyone else (counted, never listed). */
export async function controlCountFor(t: WsTx): Promise<number> {
  const scope = await auditorScope(t);
  return scope ? (await t.getMany("control", [...scope.controls])).length : t.count("control");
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
/** Phase 4c: the evidence a Pass names: accepted, unexpired, linked to a control the test covers, and accepted by someone other than the
 *  tester (else a tester could accept their own workpaper and pass on it). */
async function passEvidenceOf(t: WsTx, test: Test, evidenceId: string, testerId: string): Promise<Evidence> {
  const e = (await t.get<Evidence>("evidence", evidenceId))?.data;
  if (!e || e.review.status !== "Accepted" || e.review.byId === testerId || evidenceExpired(e, isoDayOf(t.now)) || !(e.controls ?? []).some((c) => test.controls.includes(c))) refuse(TEST_EVIDENCE_BLOCK);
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
      await control(t, ctrl);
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
    const members = action === "owner" ? await membersOf(d, me) : []; // read before the unit of work (connGuard.ts)
    return tx(d, c, async (t) => {
      const rec = await control(t, id); const x = rec.data; const isOwner = x.ownerId === me.id;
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
        const linkedEvidence: Evidence[] = [];
        if (status === "Pass") await t.scan<Evidence>("evidence", { controls: { contains: [id] }, reviewStatus: "Accepted" }, (b) => { linkedEvidence.push(...b.map((y) => y.data)); });
        const backing = status === "Pass" ? independentEvidence(linkedEvidence, id, (e) => e.review.byId === x.ownerId, isoDayOf(t.now)) : []; // phase 4c: unexpired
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
        const a = await t.request({ kind: "control.exception", title: `Exception for ${id} ${x.title}`, subject: id, payload: { controlId: id, expires: input.expires }, needs: 1, approverRoles: ["admin", "owner"], forbid: [x.ownerId], ttlMs: EXCEPTION_TTL_H * 3600_000 });
        (x.exceptions ??= []).push({ id: `EX-${await t.next("exception", 0)}`, requestedBy: me.name, requestedById: me.id, at: isoUtc(t.now), ...input, expiresAt: endOfLocalDay(input.expires, t.actor.tz), approvalId: a.id });
        await t.update("control", id, x, rec.version); await t.audit("control.exception.requested", `${id} ${a.id} until ${input.expires} by ${me.name}`);
        return ok(a.id);
      }
      if (action === "mappings") {
        refuse(manageControlsBlock(me.role));
        const fw = str(r.body.fw, 80); const ref = txt(r.body.ref, 40); if (!ref) invalid("Requirement code is required.");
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
        const from = x.owner; x.owner = o.name; x.ownerId = o.id;
        await t.update("control", id, x, rec.version); await t.audit("control.owner.changed", `${id}: ${from} → ${o.name}`);
        return ok();
      }
      return missing("Action");
    });
  });
  const exceptionDecide = wsRoute(h, "controls", async (d, r, c) => {
    const id = str(r.path[2], 40); const exId = str(r.path[4], 60); const decision = str(r.body.decision, 10); const me = c.actor;
    await hide(d, c, "controls", id, "Control");
    if (!["approve", "reject", "withdraw"].includes(decision)) invalid("Choose approve, reject or withdraw.");
    if (decision === "approve") await assertNotFrozen(d, me, "control", id, "exception approval"); // GAP-025: rejecting or withdrawing leaves it as it was
    return tx(d, c, async (t) => {
      const rec = await control(t, id); const x = (rec.data.exceptions ?? []).find((e) => e.id === exId) ?? missing("Exception");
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
      return ok(true);
    });
  }, { decides: true });

  /* ----- tests ----- */
  const testCreate = wsRoute(h, "controls", async (d, r, c) => {
    refuse(manageControlsBlock(c.actor.role));
    const name = txt(r.body.name, 200); if (!name) invalid("Test name is required."); { const bad = recordTitleBlock("Test name", name); if (bad) invalid(bad); }
    const ctrl = str(r.body.control, 40);
    return tx(d, c, async (t) => {
      if (ctrl) await control(t, ctrl);
      const id = `TST-${String(await t.next("test", 6)).padStart(2, "0")}`;
      await t.insert("test", id, { id, name, source: txt(r.body.source, 80) || "Custom", controls: ctrl ? [ctrl] : [], logic: txt(r.body.logic, 500) || "Custom condition", result: "Needs data", cadence: "On demand", last: "Not yet run", items: [] } satisfies Test);
      await t.audit("test.created", name);
      return ok({ id });
    });
  });
  const testAction = wsRoute(h, "controls", async (d, r, c) => {
    const id = str(r.path[2], 40); const action = r.path[3];
    // phase 4c: the governance settings and the admins (told of a Pass to sign off), read before the unit of work (connGuard.ts)
    const g = action === "result" || action === "signoff" ? await governanceIn(d, c.actor) : null;
    const admins = action === "result" ? (await membersOf(d, c.actor)).filter((m) => m.role === "admin") : [];
    return tx(d, c, async (t) => {
      const rec = (await t.get<Test>("test", id)) ?? missing("Test");
      if (!testInScope(await auditorScope(t), rec.data)) missing("Test");
      if (action === "run") {
        refuse(runTestsBlock(c.actor.role));
        // GAP-006: re-evaluates the controls from the result as recorded; the result's time (`last`) is never re-stamped, for a manual test or
        // an integration's (which only its sync records)
        rec.data.evaluated = stamp(t.now); await t.update("test", id, rec.data, rec.version);
        await t.audit("test.run", `${id} ${rec.data.name}: re-evaluated from its result ${rec.data.result} (recorded ${rec.data.last})`);
        await followTests(t, rec.data.controls); return ok(true);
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
          await t.audit("test.result.recorded", `${id} ${rec.data.name}: ${result} by ${c.actor.name}: ${note}`);
          await followTests(t, rec.data.controls); return ok({ pending: false });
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
          for (const a of admins) if (a.id !== c.actor.id) await t.notify(a.id, `${c.actor.name} recorded a Pass on test ${id} ${rec.data.name.slice(0, 80)}; it needs someone else's sign-off.`, `/ws/controls/test/${encodeURIComponent(id)}`);
          return ok({ pending: true });
        }
        await applyResult(t, rec, { result, note, evidenceId: evidenceId || undefined, ...counts, by: me });
        await t.audit("test.result.recorded", `${id} ${rec.data.name}: ${result} by ${c.actor.name}: ${note}${sampleText({ ...counts, evidenceId })}`);
        await followTests(t, rec.data.controls); return ok({ pending: false });
      }
      if (action === "signoff") { // phase 4c: a second person confirms or returns a Pass waiting for sign-off
        refuse(runTestsBlock(c.actor.role));
        if (isAutomated(id)) refuse(INTEGRATION_RESULT_BLOCK);
        const p = rec.data.pending; if (!p) throw new WsConflict("No Pass on this test is waiting for sign-off.");
        const decision = str(r.body.decision, 10); if (decision !== "confirm" && decision !== "return") invalid("Choose confirm or return.");
        const note = txt(r.body.note, 500); const bad = textBlock(note, 10, "A sign-off note"); if (bad) invalid(bad);
        if (p.byId === c.actor.id) refuse(TEST_SIGNOFF_SELF);
        const owned = await ownedBy();
        if (owned.length) refuse(`Segregation of duties: you own ${owned.join(", ")}, which this test covers, so someone else signs its result off.`);
        if (decision === "return") {
          delete rec.data.pending; await t.update("test", id, rec.data, rec.version);
          await t.audit("test.result.returned", `${id} ${rec.data.name}: Pass by ${p.by} returned by ${c.actor.name}: ${note}`);
          await t.notify(p.byId, `${c.actor.name} returned your Pass on test ${id}: ${note.slice(0, 200)}`, `/ws/controls/test/${encodeURIComponent(id)}`);
          return ok(true);
        }
        if (p.evidenceId) await passEvidenceOf(t, rec.data, p.evidenceId, p.byId); // still accepted, linked and unexpired
        if (settingOf<string>(g, "controls.testEvidence") === "required" && !p.evidenceId) refuse(TEST_EVIDENCE_BLOCK);
        await applyResult(t, rec, { result: "Pass", note: p.note, evidenceId: p.evidenceId, population: p.population, sample: p.sample, by: { name: p.by, id: p.byId }, signedOff: { name: c.actor.name, id: c.actor.id, at: isoUtc(t.now) } });
        await t.audit("test.result.signed_off", `${id} ${rec.data.name}: Pass by ${p.by} signed off by ${c.actor.name}: ${note}${sampleText(p)}`);
        await followTests(t, rec.data.controls); return ok(true);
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
        await followTests(t, rec.data.controls); return ok(true);
      }
      return missing("Action");
    });
  });
  const testSync = wsRoute(h, "controls", async (d, _r, c) => {
    refuse(runTestsBlock(c.actor.role));
    return tx(d, c, async (t) => {
      // every manual test, a batch at a time (paging phase 1b: never the oldest 5,000; refused past the scan's maximum, never cut)
      // an automated test's time is its last sync, never re-stamped; GAP-006: a manual test's result time is not re-stamped either, only
      // when it was last evaluated
      let n = 0; const controls: string[] = [];
      await t.scan<Test>("test", {}, async (b) => { for (const x of b) if (!isAutomated(x.id)) { x.data.evaluated = stamp(t.now); await t.update("test", x.id, x.data, x.version); n++; controls.push(...x.data.controls); } });
      await t.audit("tests.synced", `${n} tests re-evaluated from their recorded results`);
      await followTests(t, controls); return ok(true);
    });
  });

  return {
    "GET ws/data/frameworks": fwData, "POST ws/frameworks": fwAdd, "POST ws/frameworks/:id/:what": fwFlag,
    "POST ws/frameworks/:id/requirements/:req/map": fwMap, "POST ws/frameworks/:id/requirements/:req/na": fwNa,
    "GET ws/data/controls": ctrlData, "POST ws/controls": ctrlCreate, "POST ws/controls/adopt": ctrlAdopt, "POST ws/controls/:id/:action": ctrlAction,
    "POST ws/controls/:id/exceptions/:exId": exceptionDecide,
    "POST ws/tests": testCreate, "POST ws/tests/sync": testSync, "POST ws/tests/:id/:action": testAction,
  };
}
