/* Server-only. The company's Record of Processing Activities (GDPR Article 30) in Audit Logs › RoPA register (GAP-072, owner decision 13;
   rules: src/lib/ropaRegister.ts). Company admins keep it, deny by default:
   - an activity starts as a draft, blank or copied from the reference template; admins edit the draft (each editor is recorded);
   - a draft takes effect only when a different company admin approves it (four-eyes `ropa.version`, 72 hours): never the person who submitted
     it and never anyone who edited it (on the Regulated plan a Compliance Lead approves, whatever their role, from My Work: BP-003). While it waits, the activity can't be changed; withdrawing, rejecting or expiry leaves the draft to edit;
   - the approval checks the draft is still exactly what was submitted, keeps the version (`ropa-version`, never changed afterwards), makes it
     the version in force and sets its next review (12 months);
   - retiring an activity in force is approved the same way (`ropa.retire`); a draft that was never approved is discarded at once;
   - an activity says whether the company is its controller, a joint controller or a processor (BP-021): needed to create one and to save or
     submit the next version of one approved before roles were kept;
   - every change is in the company's audit log (category RoPA). */
import {
  ROPA_APPROVAL_TTL_H, ROPA_KINDS, ROPA_MAX, ROPA_NO_SECOND, ROPA_RETIRE_KIND, ROPA_REVIEW_MONTHS, ROPA_TEMPLATE, ROPA_VERSION_KIND, ROPA_WAITING,
  ropaChanges, ropaFieldsBlock, ropaFieldsOf, ropaNoteBlock, ropaTemplateOf, sameRopaFields, type RopaFields,
} from "@/lib/ropaRegister";
import { addMonthsIso, isoDayOf, roleBlock } from "@/lib/rulesWs";
import { reasonBlock } from "@/lib/rules";
import type { ApprovalRow } from "../directory";
import type { Deps } from "../types";
import { approvalsView, approversAmong, asMember, invalid, missing, namesOf, noApproverText, ok, refuse, str, sweepApprovals, txt, wsRoute, type Member, type WsHelpers, tellAboutRecord } from "./common";
import { pendingOf, registerFourEyes } from "./foureyes";
import type { Actor, Rec, WsTx } from "./store";

export const ROPA_KIND = "ropa"; export const ROPA_VERSION_REC = "ropa-version";
export type RopaStatus = "Draft" | "Approved" | "Retired";
export interface RopaDraft { fields: RopaFields; ownerId: string; owner: string; editorIds: string[]; editors: string[]; savedAt: number }
export interface RopaActivity {
  id: string; template: string | null; status: RopaStatus;
  /** The version in force (0: never approved) and its content. */ ver: number; current: RopaFields | null; ownerId: string | null; owner: string | null;
  approvedAt?: number; approvedBy?: string; reviewDue?: string;
  draft: RopaDraft | null;
  createdBy: string; createdById: string; createdAt: number;
  retiredAt?: number; retiredBy?: string; retireReason?: string;
}
/** An approved version, kept as it was approved (id `RA-3.v2`). */
export interface RopaVersion { id: string; activity: string; v: number; fields: RopaFields; ownerId: string; owner: string; note: string; requestedBy: string; editors: string[]; approvedBy: string; approvedAt: number }

const READ = "keeping the RoPA register";
const adminOnly = (role: string) => roleBlock(role, READ, "admin");
const versionId = (id: string, v: number) => `${id}.v${v}`;
/** What a person gives with a reference activity: the role and, for a processor, whom it works for and what it does for them. */
const roleOf = (x: unknown) => { const { role, controllers, processing } = ropaFieldsOf(x); return { role, controllers, processing }; };
const label = (a: RopaActivity) => `${a.id} ${(a.draft?.fields.name ?? a.current?.name ?? "").slice(0, 120)}`;

registerFourEyes(ROPA_VERSION_KIND, { mod: "auditlog", apply: async (_d, t, ap: ApprovalRow, by) => {
  const rec = (await t.get<RopaActivity>(ROPA_KIND, String(ap.payload.id))) ?? missing("Activity"); const a = rec.data;
  const p = ap.payload as { fields: RopaFields; ownerId: string; note: string; v: number };
  if (a.status === "Retired") invalid("This activity was retired meanwhile. Reject this request.");
  if (!a.draft || !sameRopaFields(a.draft.fields, p.fields) || a.draft.ownerId !== p.ownerId) invalid("The draft changed after it was submitted. Reject this request.");
  if (a.ver + 1 !== Number(p.v)) invalid("Another version was approved meanwhile. Reject this request.");
  const v = a.ver + 1; const changed = ropaChanges(a.current, a.draft.fields, a.ownerId, a.draft.ownerId);
  await t.insert(ROPA_VERSION_REC, versionId(a.id, v), { id: versionId(a.id, v), activity: a.id, v, fields: a.draft.fields, ownerId: a.draft.ownerId, owner: a.draft.owner, note: String(p.note), requestedBy: ap.requestedByName, editors: a.draft.editors, approvedBy: by, approvedAt: t.now } satisfies RopaVersion);
  Object.assign(a, { ver: v, current: a.draft.fields, ownerId: a.draft.ownerId, owner: a.draft.owner, status: "Approved", approvedAt: t.now, approvedBy: by, reviewDue: addMonthsIso(isoDayOf(t.now), ROPA_REVIEW_MONTHS), draft: null });
  await t.update(ROPA_KIND, rec.id, a, rec.version);
  await t.audit("ropa.version.approved", `${a.id} v${v} ${a.current!.name} (requested by ${ap.requestedByName}, approved by ${by}; ${changed.length ? `changed: ${changed.join(", ")}` : "reviewed, no change"})`, "RoPA");
  if (a.ownerId !== ap.requestedBy) await tellAboutRecord(t, [a.ownerId], "auditlog", "/ws/auditlog", `RoPA activity ${a.id} ${a.current!.name.slice(0, 80)}: version ${v}, which names you as its owner, is now in force`, true); // an owner who approved it is told as well
} });
registerFourEyes(ROPA_RETIRE_KIND, { mod: "auditlog", apply: async (_d, t, ap: ApprovalRow, by) => {
  const rec = (await t.get<RopaActivity>(ROPA_KIND, String(ap.payload.id))) ?? missing("Activity"); const a = rec.data;
  if (a.status !== "Approved") invalid("This activity is not in force any more. Reject this request.");
  Object.assign(a, { status: "Retired", retiredAt: t.now, retiredBy: by, retireReason: String(ap.payload.reason ?? ""), draft: null });
  await t.update(ROPA_KIND, rec.id, a, rec.version);
  await t.audit("ropa.activity.retired", `${a.id} ${a.current?.name ?? ""} v${a.ver} (requested by ${ap.requestedByName}, approved by ${by})`, "RoPA");
} });

/** What the screen shows of an activity: names, never user ids except the owner's (the owner picker selects by it). */
export function activityView(a: RopaActivity, waiting: ApprovalRow | undefined, today: string) {
  return {
    id: a.id, template: a.template, status: a.status, ver: a.ver, current: a.current, owner: a.owner, ownerId: a.ownerId, approvedAt: a.approvedAt ?? null, approvedBy: a.approvedBy ?? null,
    reviewDue: a.reviewDue ?? null, overdue: a.status === "Approved" && !!a.reviewDue && a.reviewDue < today,
    draft: a.draft ? { fields: a.draft.fields, owner: a.draft.owner, ownerId: a.draft.ownerId, editors: a.draft.editors, savedAt: a.draft.savedAt } : null,
    awaiting: waiting ? { approvalId: waiting.id, kind: waiting.kind, requestedBy: waiting.requestedByName, expiresAt: waiting.expiresAt } : null,
    retiredAt: a.retiredAt ?? null, retiredBy: a.retiredBy ?? null, createdBy: a.createdBy,
  };
}
export function ropaRoutes(h: WsHelpers) {
  /** A company admin's route; the company's active members (owners, approvers) are read before the unit of work (connGuard.ts). */
  const admin = (fn: (t: WsTx, b: Record<string, unknown>, id: string, me: Actor, members: Member[], approvers: Member[]) => Promise<unknown>) => wsRoute(h, "auditlog", async (d: Deps, r, c) => {
    refuse(adminOnly(c.actor.role));
    const rows = await d.dir.members(c.actor.tenantId, c.actor.id, "Active"); const members = rows.map(asMember);
    const approvers = approversAmong(rows, c.actor, "auditlog", { kind: ROPA_VERSION_KIND, approverRoles: ["admin"] }); // the same rule as the decision (both RoPA kinds)
    return d.ws.tx(c.actor, d.now(), async (t) => { await sweepApprovals(t, ROPA_KINDS); return ok((await fn(t, r.body, str(r.path[2], 40), c.actor, members, approvers)) ?? { ok: true }); });
  });
  const load = async (t: WsTx, id: string): Promise<Rec<RopaActivity>> => (await t.get<RopaActivity>(ROPA_KIND, id)) ?? missing("Activity");
  const waitingFor = async (t: WsTx, id: string) => (await pendingOf(t, ROPA_KINDS)).find((x) => x.subject === id);
  const ownerOf = (members: Member[], id: unknown) => members.find((m) => m.id === String(id ?? "")) ?? invalid("Choose the activity's owner from the company's active members.");

  const list = admin(async (t, _b, _id, _me, members) => {
    const pending = await pendingOf(t, ROPA_KINDS); const today = isoDayOf(t.now);
    const activities = (await t.list<RopaActivity>(ROPA_KIND)).map((x) => activityView(x.data, pending.find((p) => p.subject === x.id), today));
    return { activities, template: ROPA_TEMPLATE, max: ROPA_MAX, approvals: await approvalsView(t, ROPA_KINDS, namesOf(members)) };
  });
  const create = admin(async (t, b, _id, me, members) => {
    const all = (await t.list<RopaActivity>(ROPA_KIND)).map((x) => x.data);
    if (all.filter((a) => a.status !== "Retired").length >= ROPA_MAX) invalid(`A register holds at most ${ROPA_MAX} activities. Retire one first.`);
    const tpl = b.template == null || b.template === "" ? null : ropaTemplateOf(str(b.template, 10)) ?? invalid("Choose an activity from the reference template.");
    if (tpl) { const had = all.find((a) => a.template === tpl.id && a.status !== "Retired"); if (had) invalid(`${tpl.id} is already in your register as ${had.id}.`); }
    const clean = ropaFieldsOf(tpl ? { ...tpl, ...roleOf(b.fields) } : b.fields); const why = ropaFieldsBlock(clean); if (why) invalid(why);
    const owner = ownerOf(members, b.ownerId ?? me.id);
    const id = `RA-${await t.next(ROPA_KIND, 0)}`;
    await t.insert(ROPA_KIND, id, { id, template: tpl?.id ?? null, status: "Draft", ver: 0, current: null, ownerId: null, owner: null,
      draft: { fields: clean, ownerId: owner.id, owner: owner.name, editorIds: [me.id], editors: [me.name], savedAt: t.now }, createdBy: me.name, createdById: me.id, createdAt: t.now } satisfies RopaActivity);
    await t.audit("ropa.activity.created", `${id} ${clean.name}${tpl ? ` (from reference ${tpl.id})` : ""}; draft, owner ${owner.name}`, "RoPA");
    return { id };
  });
  const saveDraft = admin(async (t, b, id, me, members) => {
    const rec = await load(t, id); const a = rec.data;
    if (a.status === "Retired") invalid("A retired activity can't be changed.");
    if (await waitingFor(t, id)) invalid(ROPA_WAITING);
    const fields = ropaFieldsOf(b.fields); const why = ropaFieldsBlock(fields); if (why) invalid(why);
    const owner = ownerOf(members, b.ownerId);
    const base = a.draft?.fields ?? a.current; const baseOwner = a.draft?.ownerId ?? a.ownerId;
    const changed = ropaChanges(base, fields, baseOwner, owner.id); if (!changed.length && a.draft) invalid("Nothing changed.");
    const prev = a.draft ?? { editorIds: [], editors: [] };
    a.draft = { fields, ownerId: owner.id, owner: owner.name, editorIds: [...new Set([...prev.editorIds, me.id])], editors: [...new Set([...prev.editors, me.name])], savedAt: t.now };
    await t.update(ROPA_KIND, rec.id, a, rec.version);
    await t.audit("ropa.draft.saved", `${label(a)}: ${changed.length ? changed.join(", ") : "draft started, no change yet"}`, "RoPA");
    return { id };
  });
  const submit = admin(async (t, b, id, me, _members, approvers) => {
    const rec = await load(t, id); const a = rec.data;
    if (a.status === "Retired") invalid("A retired activity can't be changed.");
    if (!a.draft) invalid("There is no draft to submit. Edit the activity first.");
    if (await waitingFor(t, id)) invalid(ROPA_WAITING);
    const note = txt(b.note, 400); const bad = ropaNoteBlock(note); if (bad) invalid(bad);
    const why = ropaFieldsBlock(a.draft!.fields); if (why) invalid(why);
    const forbid = [...new Set([me.id, ...a.draft!.editorIds])];
    if (!approvers.some((m) => !forbid.includes(m.id))) invalid(noApproverText(me, ROPA_VERSION_KIND, ROPA_NO_SECOND));
    const changed = ropaChanges(a.current, a.draft!.fields, a.ownerId, a.draft!.ownerId);
    const req = await t.request({ kind: ROPA_VERSION_KIND, title: `RoPA ${a.id} ${a.draft!.fields.name.slice(0, 80)}: approve version ${a.ver + 1}`, subject: a.id,
      payload: { id: a.id, v: a.ver + 1, fields: a.draft!.fields, ownerId: a.draft!.ownerId, owner: a.draft!.owner, prev: a.current, prevOwner: a.owner, note, changed, editors: a.draft!.editors },
      needs: 1, approverRoles: ["admin"], forbid, ttlMs: ROPA_APPROVAL_TTL_H * 3600_000 });
    await t.audit("ropa.version.requested", `${a.id} v${a.ver + 1} ${a.draft!.fields.name} (${req.id}; ${changed.length ? `changed: ${changed.join(", ")}` : "reviewed, no change"}; note: ${note})`, "RoPA");
    return { id, approvalId: req.id, status: "Pending" };
  });
  const discard = admin(async (t, _b, id) => {
    const rec = await load(t, id); const a = rec.data;
    if (!a.draft) invalid("There is no draft to discard.");
    if (await waitingFor(t, id)) invalid(ROPA_WAITING);
    if (a.ver === 0) { // never approved: nothing in the register changes, so it goes at once (the record stays, removed, for the trail)
      await t.remove(ROPA_KIND, rec.id, rec.version);
      await t.audit("ropa.activity.discarded", `${label(a)} (never approved)`, "RoPA");
      return { id, removed: true };
    }
    a.draft = null; await t.update(ROPA_KIND, rec.id, a, rec.version);
    await t.audit("ropa.draft.discarded", `${label(a)}; v${a.ver} stays in force`, "RoPA");
    return { id, removed: false };
  });
  const retire = admin(async (t, b, id, me, _members, approvers) => {
    const rec = await load(t, id); const a = rec.data;
    if (a.status !== "Approved") invalid(a.status === "Retired" ? "This activity is already retired." : "Only an activity in force is retired. Discard a draft that was never approved instead.");
    if (await waitingFor(t, id)) invalid(ROPA_WAITING);
    const reason = txt(b.reason, 300); const bad = reasonBlock(reason); if (bad) invalid(bad);
    if (!approvers.length) invalid(noApproverText(me, ROPA_RETIRE_KIND, ROPA_NO_SECOND));
    const req = await t.request({ kind: ROPA_RETIRE_KIND, title: `RoPA ${a.id} ${(a.current?.name ?? "").slice(0, 80)}: retire it`, subject: a.id, payload: { id: a.id, v: a.ver, reason, name: a.current?.name ?? "" },
      needs: 1, approverRoles: ["admin"], forbid: [me.id], ttlMs: ROPA_APPROVAL_TTL_H * 3600_000 });
    await t.audit("ropa.retire.requested", `${label(a)} v${a.ver} (${req.id}; reason: ${reason})`, "RoPA");
    return { id, approvalId: req.id, status: "Pending" };
  });
  /** Every approved version of an activity, newest first (each kept as it was approved). */
  const versions = admin(async (t, _b, id) => {
    const a = (await load(t, id)).data;
    const ids = Array.from({ length: a.ver }, (_, i) => versionId(a.id, a.ver - i));
    const got = new Map((await t.getMany<RopaVersion>(ROPA_VERSION_REC, ids)).map((x) => [x.id, x.data]));
    return { id: a.id, versions: ids.map((x) => got.get(x)).filter(Boolean) };
  });

  return {
    "GET ws/ropa": list, "POST ws/ropa": create, "POST ws/ropa/:id/draft": saveDraft, "POST ws/ropa/:id/submit": submit, "POST ws/ropa/:id/discard": discard,
    "POST ws/ropa/:id/retire": retire, "GET ws/ropa/:id/versions": versions,
  };
}
