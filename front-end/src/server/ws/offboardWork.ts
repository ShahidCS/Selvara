/* Server-only. BP-019: the work of a person who leaves that GAP-037 did not cover: RoPA activities they own, evidence requests they were asked to
   answer, audit request items naming them, evidence waiting for their review, contractors they sponsor (BP-017) and incidents they lead. Called by
   people.ts offboardRecords, inside its unit of work and within its budget (`take`). What a person is counted for before the offboarding is
   confirmed (`ownedBy`) is what a run moves. tests/unit/offboardCoverage.test.ts fails when a record gains an owner-like field that is
   neither moved here nor excluded there with a reason. */
import { erAssigneeBlock, erPath } from "@/lib/evidenceRequests";
import type { OffboardLeft } from "@/lib/offboard";
import { ROPA_VERSION_KIND } from "@/lib/ropaRegister";
import type { Audit } from "./audits";
import { contributors, type Evidence } from "./evidence";
import { ER_KIND, requestsOfEvidence, tellRequester, type EvidenceRequest } from "./evidenceRequests";
import { pendingOf } from "./foureyes";
import { leaveIncidents, ledBy, type Deciding } from "./incidentLeaver";
import { ROPA_KIND, type RopaActivity } from "./ropa";
import type { Contractor } from "./people";
import { isoUtc, type WsTx } from "./store";
import { tellAboutRecord } from "./common";

type Who = { id: string; name: string };
const OPEN_RISK = { not: "Closed" } as const;
/** Still with the person asked. A submitted request is with its reviewer; if it is sent back, its requester or an admin reassigns it. */
const WITH_ASSIGNEE = { in: ["Open", "Rejected", "Overdue"] };
const openPbc = (a: Audit, id: string) => (a.stage === "Complete" ? [] : a.pbc.filter((x) => x.ownerId === id && x.status !== "Received"));
/** Whose the activity becomes or stays: a draft that already names another owner needs nothing. */
const ropaOwner = (a: RopaActivity) => (a.status === "Retired" ? null : a.draft ? a.draft.ownerId : a.ownerId);

/** What a person still holds, by kind: shown before the offboarding is confirmed, and kept when one run could not reach everything. */
export async function ownedBy(t: WsTx, id: string): Promise<OffboardLeft> {
  return {
    requests: await t.count("access-request", { userId: id, status: "Pending" }), grants: await t.count("grant", { userId: id }),
    controls: await t.count("control", { ownerId: id }), policies: await t.count("policy", { ownerId: id }), risks: await t.count("risk", { ownerId: id, status: OPEN_RISK }),
    riskActions: await t.count("risk", { status: OPEN_RISK, actions: { contains: [{ ownerId: id, done: false }] } }),
    issues: await t.count("issue", { ownerId: id, status: { not: "Closed" } }), ai: await t.count("ai-system", { ownerId: id, status: { not: "Archived" } }),
    ropa: (await t.list<RopaActivity>(ROPA_KIND)).filter((x) => ropaOwner(x.data) === id).length,
    evidenceRequests: await t.count(ER_KIND, { assigneeId: id, status: WITH_ASSIGNEE }),
    auditItems: (await t.list<Audit>("audit")).reduce((n, x) => n + openPbc(x.data, id).length, 0),
    reviews: await t.count("evidence", { reviewerId: id, reviewStatus: "Pending review" }),
    contractors: await t.count("contractor", { sponsorId: id }), incidents: await ledBy(t, id),
  };
}

/** Moves them to `to`. Returns what was done, in words, and the files of unsubmitted evidence to remove once the change has committed. */
export async function moveWork(t: WsTx, p: Who, to: Who, take: () => boolean, deciders?: Deciding): Promise<{ text: string; moved: number; files: string[] }> {
  const files: string[] = []; const by = t.actor.name; const at = isoUtc(t.now);
  let ropa = 0, asked = 0, kept = 0, items = 0, reviews = 0, unnamed = 0, sponsored = 0;
  // RoPA: a draft that names the new owner. It takes effect as every version does, once a second person approves it (ropa.ts).
  const waiting = await pendingOf(t, [ROPA_VERSION_KIND]);
  for (const x of await t.list<RopaActivity>(ROPA_KIND)) {
    const a = x.data; if (ropaOwner(a) !== p.id) continue; if (!take()) break;
    const fields = a.draft?.fields ?? a.current; if (!fields) continue;
    const w = waiting.find((r) => r.subject === a.id); // it approves the draft naming the person who leaves: it cannot apply any more
    if (w) { await t.setApproval(w.id, "Rejected", "Offboarding"); await t.audit("ropa.version.rejected", `${a.id} (${w.id}): ${p.name}, its owner in the draft, was offboarded; submit the draft again`, "RoPA"); await tellAboutRecord(t, [w.requestedBy], "auditlog", "/ws/auditlog", `The RoPA version you submitted for ${a.id} was closed: ${p.name}, its owner, was offboarded. The draft now names ${to.name}. Submit it again.`); }
    const add = (list: string[], v: string) => (v ? [...new Set([...list, v])] : list);
    a.draft = { fields, ownerId: to.id, owner: to.name, editorIds: add(a.draft?.editorIds ?? [], t.actor.id), editors: add(a.draft?.editors ?? [], by), savedAt: t.now };
    await t.update(ROPA_KIND, x.id, a, x.version); ropa++;
    await t.audit("ropa.draft.saved", `${a.id} ${fields.name.slice(0, 120)}: owner ${p.name} → ${to.name} in the draft (${p.name} offboarded)`, "RoPA");
  }
  // evidence requests: reassigned as evidenceRequests.ts does it, keeping the due date; nobody is asked for evidence by themselves
  await t.scan<EvidenceRequest>(ER_KIND, { assigneeId: p.id, status: WITH_ASSIGNEE }, async (batch) => {
    for (const x of batch) {
      const r = x.data; const fits = (w: Who, role: string) => !!w.id && !erAssigneeBlock({ role, self: w.id === r.requesterId || (r.coRequesters ?? []).some((c) => c.userId === w.id), name: w.name });
      const next = fits(to, "admin") ? to : t.actor.id !== p.id && fits(t.actor, t.actor.role) ? { id: t.actor.id, name: t.actor.name } : null; // `to` is always an admin or owner
      if (!next) { kept++; await t.audit("evidence.request.unassigned", `${r.id}: ${p.name} was offboarded and ${to.name || "the recipient"} asked for this evidence; ${r.requester} assigns someone else`, "Control"); await tellRequester(t, r, `${p.name} was offboarded and cannot answer ${r.title}. Reassign the request to someone else.`, erPath(r.id)); continue; }
      if (!take()) return false;
      const drop = r.drafts.map((f) => f.path); files.push(...drop); r.drafts = [];
      r.assigneeId = next.id; r.assignee = next.name; r.notified = { ...r.notified, reminder: null };
      const from = r.status; if (r.status === "Overdue" && t.now < r.dueAt) r.status = r.rejection ? "Rejected" : "Open";
      r.events.push({ status: "Reassigned", at, by, note: `${p.name} → ${next.name}: ${p.name} was offboarded` }); if (r.status !== from) r.events.push({ status: r.status, at, by });
      await t.update(ER_KIND, x.id, r, x.version); asked++;
      await t.audit("evidence.request.reassigned", `${r.id}: ${p.name} → ${next.name} by ${by}; due ${r.due}; reason: offboarding${drop.length ? `; ${drop.length} unsubmitted file(s) of ${p.name} discarded` : ""}`, "Control");
      await t.notify(next.id, `${r.title}, due ${r.due}, is now yours to answer: ${p.name} was offboarded.`, erPath(r.id));
      if (r.requesterId !== next.id) await tellRequester(t, r, `${r.title} (${r.id}) moved from ${p.name}, who was offboarded, to ${next.name}.`, r.byAuditor ? undefined : erPath(r.id));
    }
  });
  for (const x of await t.list<Audit>("audit")) {
    const open = openPbc(x.data, p.id); if (!open.length) continue; if (!take()) break;
    for (const i of open) { i.ownerId = to.id; i.owner = to.name; }
    await t.update("audit", x.id, x.data, x.version); items += open.length;
    await t.audit("audit.pbc.updated", `${x.id}: ${open.map((i) => i.id).join(", ")} owner ${p.name} → ${to.name} (offboarded)`, "Audit");
  }
  // a new reviewer only where the rules of the review allow it (evidence.ts "reviewer"): otherwise nobody is named and an admin names one
  await t.scan<Evidence>("evidence", { reviewerId: p.id, reviewStatus: "Pending review" }, async (batch) => {
    for (const x of batch) {
      if (!take()) return false;
      const e = x.data; const may = !!to.id && !contributors(e).has(to.id) && !(await requestsOfEvidence(t, e)).some((r) => r.assigneeId === to.id);
      if (may) { e.reviewer = { userId: to.id, name: to.name, at, by, byId: t.actor.id }; reviews++; } else { delete e.reviewer; unnamed++; }
      await t.update("evidence", x.id, e, x.version);
      await t.audit(may ? "evidence.reviewer.assigned" : "evidence.reviewer.cleared", `${x.id} v${e.ver}: ${p.name} → ${may ? to.name : "no reviewer named"} (${p.name} offboarded${may ? "" : `; ${to.name} may not review it`})`, "Control");
    }
  });
  await t.scan<Contractor>("contractor", { sponsorId: p.id }, async (batch) => {
    for (const x of batch) { if (!take()) return false; x.data.sponsorId = to.id; x.data.sponsor = to.name; await t.update("contractor", x.id, x.data, x.version); sponsored++; await t.audit("contractor.updated", `${x.data.name}: sponsor ${p.name} → ${to.name} (${p.name} offboarded)`, "Access"); }
  });
  const inc = await leaveIncidents(t, p, to, deciders); // all of them, whatever is left of the budget
  const moved = ropa + asked + items + reviews + unnamed + sponsored + inc.moved;
  const text = [[ropa, "RoPA activity owner change(s) drafted for approval"], [asked, "evidence request(s) reassigned"], [kept, "evidence request(s) left to their requester"], [items, "audit request item(s) transferred"],
    [reviews, "evidence review(s) transferred"], [unnamed, "evidence review(s) without a named reviewer now"], [sponsored, "contractor(s) with a new sponsor"], [inc.moved, "incident(s) with a new lead"], [inc.open, "incident(s) without a lead now"]].filter(([n]) => n).map(([n, w]) => `${n} ${w}`).join(", ");
  if (moved && to.id && to.id !== t.actor.id) await tellAboutRecord(t, [to.id], "work", "/ws/work", `${p.name} was offboarded. Also moved to you or waiting for a decision: ${text}.`);
  else if (unnamed && t.actor.id) await t.notify(t.actor.id, `${p.name} was offboarded. ${unnamed} evidence review(s) need a new reviewer: ${to.name} may not review them.`, "/ws/evidence");
  return { text, moved, files };
}
