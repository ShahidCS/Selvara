/* Server-only. Access on the server (production programme group 2; inventory group 2, section 3): the account inventory, access requests with a
   second approver for privileged access, and access reviews (recertification). Deliberate differences: grants and review rows have ids; a
   request names a real member or contractor, and the same pending request cannot be raised twice; a review's scope is applied (all accounts,
   or privileged accounts only); an admin or owner can record existing access found elsewhere and revoke a grant, each with a reason. Approving
   a request records the grant here: provisioning in the source system stays with its administrators until the integrations (group 7). */
import { accessDecidedText, accessExpiredText } from "@/lib/requestPath";
import { ACCESS_LEVELS, ACCESS_SECOND_TTL_H, accessDecideBlock, accessRequestBlock, isPrivilegedLevel, isPrivilegedSystem, roleBlock, textBlock, recordTitleBlock } from "@/lib/rulesWs";
import type { Deps } from "../types";
import { EXPIRED_TOLD_MS, approvalsView, invalid, membersOf, missing, modAllowed, namesOf, ok, refuse, str, sweepApprovals, tellAbout, txt, wsRoute, type Member, type WsHelpers, tellAboutRecord } from "./common";
import type { Contractor, Grant } from "./people";
import type { Actor, WsTx } from "./store";

export interface AccessRequest {
  id: string; user: string; userId: string; requester: string; requesterId: string; system: string; level: string; reason: string;
  status: "Pending" | "Approved" | "Denied" | "Expired"; stage: "" | "second"; firstApprover?: string; firstApproverId?: string; approvalId?: string; decidedBy?: string; decisionReason?: string; at: number;
}
export interface ReviewAccount { id: string; grantId: string; userId: string | null; user: string; system: string; level: string; decision: "" | "Keep" | "Revoke"; decidedBy?: string; decidedById?: string; revoked?: boolean }
export interface AccessReview { id: string; name: string; scope: string; status: "Open" | "Complete"; createdBy: string; createdById: string; completedBy?: string; at: number; accounts: ReviewAccount[] }
export const ACCESS_KINDS = ["access-request"];
const SCOPES = ["All accounts", "Privileged accounts only"];
/** Paging phase 1b: the most accounts one access review holds. A review's population is complete or the review is not started: a scope with
 *  more is refused (audited, access.review.refused), never frozen with only part of its accounts. */
export const REVIEW_MAX = 5000;
/** Paging phase 1b: the most grants read to find a review's population (refused past it with WsTooLarge, never cut). */
const GRANT_SCAN_MAX = 100_000;
const thousands = (n: number) => n.toLocaleString("en-GB");
export const reviewTooLarge = (n: number | null) => `This scope holds ${n === null ? `more than ${thousands(REVIEW_MAX)}` : thousands(n)} accounts, more than the ${thousands(REVIEW_MAX)} one access review can hold, so nothing was started. Review privileged accounts only, or select accounts in the inventory and start a recertification.`;
/** The systems (lower case) on which someone in the company holds admin-level access. Paging phase 1a: from every grant, not the first 5,000
 *  of a list: the grants whose level may be admin-level are read (fields.ts `adminLike`, a superset) and decided by `isPrivilegedLevel`
 *  itself, so a grant past the list's limit still makes its system privileged (two approvers, SOD_MATRIX section 3, Access). */
export async function adminSystems(t: WsTx): Promise<Set<string>> {
  const out = new Set<string>();
  await t.scan<Grant>("grant", { adminLike: true }, (batch) => { for (const g of batch) if (isPrivilegedLevel(String(g.data.level ?? ""))) out.add(String(g.data.system ?? "").toLowerCase()); });
  return out;
}
const privilegedRequest = (r: { system: string; level: string }, admin: Set<string>) =>
  isPrivilegedLevel(r.level) || isPrivilegedSystem(r.system) || admin.has(r.system.toLowerCase());
/** Whether access needs a second approver: a privileged level or system, or a system someone holds admin-level access to (every grant read). */
const privilegedAccess = async (t: WsTx, r: { system: string; level: string }) => isPrivilegedLevel(r.level) || isPrivilegedSystem(r.system) || (await adminSystems(t)).has(r.system.toLowerCase());

/** A member (among `members`, read before the unit of work) or contractor of the company, by id (or exact name). */
async function personRef(t: WsTx, members: readonly Member[], v: { id?: unknown; name?: unknown }) {
  const ms = members.map((m) => ({ id: m.id, name: m.name }));
  const id = str(v.id, 100); const name = txt(v.name, 100);
  // paging phase 1b: the contractors with this id (or this name), read by it: every contractor, not the oldest 5,000
  const cs = (await t.find<Contractor>("contractor", id ? { id } : { name })).map((x) => ({ id: x.data.id, name: x.data.name }));
  const all = [...ms, ...cs];
  const hits = id ? all.filter((p) => p.id === id) : all.filter((p) => p.name === name);
  if (hits.length !== 1) invalid(hits.length > 1 ? "Two people share this name. Choose them from the list." : "Choose a member or contractor of your company.");
  return hits[0];
}
/** Whether the same access is already requested for this person and pending (paging phase 1b: their pending requests at this level are
 *  read, every one, and the system compared as before, without case). */
async function samePending(t: WsTx, userId: string, system: string, level: string) {
  return (await t.find<AccessRequest>("access-request", { status: "Pending", userId, level })).some((x) => x.data.status === "Pending" && x.data.userId === userId && x.data.system.toLowerCase() === system.toLowerCase() && x.data.level === level);
}
/** Adds the grant unless the same person already holds the same access (paging phase 1a: every grant of that person is read). */
export async function grantFor(t: WsTx, r: { userId: string; user: string; system: string; level: string; id?: string }, source: string) {
  let held = false;
  await t.scan<Grant>("grant", { userId: r.userId }, (batch) => { held = batch.some((g) => String(g.data.system ?? "").toLowerCase() === r.system.toLowerCase() && g.data.level === r.level); return !held; });
  if (held) return;
  const id = `G-${await t.next("grant", 0)}`;
  await t.insert("grant", id, { id, userId: r.userId, user: r.user, system: r.system, level: r.level, status: "Active", granted: new Date(t.now).toISOString(), source } satisfies Grant); // WS7: the instant
  await t.audit("access.granted", `${r.user} → ${r.system} (${r.level}); ${source}`, "Access");
}

export function accessRoutes(h: WsHelpers) {
  const tx = <T,>(d: Deps, c: { actor: Actor }, w: (t: WsTx) => Promise<T>) => d.ws.tx(c.actor, d.now(), w);
  /** Members (and anyone with My Work) may request; admins and owners decide. */
  const canRequest = (role: string) => modAllowed(role, "access") || modAllowed(role, "work");

  const data = wsRoute(h, "access", async (d, _r, c) => { const names = namesOf(await membersOf(d, c.actor)); return ok(await tx(d, c, async (t) => {
    await sweepAccess(t);
    const all = (await t.list<Grant>("grant")).map((x) => x.data); const admin = await adminSystems(t);
    const manager = ["admin", "owner"].includes(c.actor.role); const me = c.actor.id;
    // a person who does not decide access sees their own grants and requests only
    const grants = manager ? all : all.filter((g) => g.userId === me);
    const requests = (await t.list<AccessRequest>("access-request")).map((x) => ({ ...x.data, privileged: privilegedRequest(x.data, admin) }))
      .filter((q) => manager || q.userId === me || q.requesterId === me).reverse();
    return { grants, requests, reviews: manager ? (await t.list<AccessReview>("access-review")).map((x) => x.data).reverse() : [], approvals: manager ? await approvalsView(t, ACCESS_KINDS, names) : [] };
  })); });
  const request = wsRoute(h, null, async (d, r, c) => {
    const me = c.actor; if (!canRequest(me.role)) refuse("Not permitted.");
    const forOther = !!(r.body.userId || (r.body.user && txt(r.body.user, 100) !== me.name)) && str(r.body.userId, 100) !== me.id;
    const members = forOther ? await membersOf(d, me) : [];
    return tx(d, c, async (t) => {
      await sweepAccess(t); // one that ran out no longer stands in the way of the same request
      const who = forOther ? await personRef(t, members, { id: r.body.userId, name: r.body.user }) : { id: me.id, name: me.name };
      const q = { system: txt(r.body.system, 100), level: str(r.body.level, 20), reason: txt(r.body.reason, 300) };
      const bad = accessRequestBlock({ ...q, forOther: who.id !== me.id, employee: !["admin", "owner"].includes(me.role) }); if (bad) invalid(bad);
      if (await samePending(t, who.id, q.system, q.level)) invalid("The same access request is already pending.");
      const id = `AR-${String(await t.next("access-request", 0)).padStart(2, "0")}`;
      await t.insert("access-request", id, { id, user: who.name, userId: who.id, requester: me.name, requesterId: me.id, ...q, reason: q.reason || "—", status: "Pending", stage: "", at: t.now } satisfies AccessRequest);
      await t.audit("access.requested", `${q.system} (${q.level}) for ${who.name}`, "Access");
      return ok({ id });
    });
  });
  /** The first decision on a request: deny, approve (grants at once), or for privileged access record the first approval and ask a second
   *  admin or owner. The second decision goes through the approvals route (flow.ts). */
  const decide = wsRoute(h, "access", async (d, r, c) => {
    const me = c.actor; const decision = str(r.body.decision, 10); if (decision !== "Approved" && decision !== "Denied") invalid("Choose Approved or Denied.");
    const reason = txt(r.body.reason, 300); const bad = textBlock(reason, 10, "A reason"); if (bad) invalid("Give a reason of at least 10 characters.");
    const members = await membersOf(d, me); // for a second approver, read before the unit of work (connGuard.ts)
    return tx(d, c, async (t) => {
      const rec = (await t.get<AccessRequest>("access-request", str(r.path[3], 20))) ?? missing("Request"); const q = rec.data;
      if (q.status !== "Pending" || q.stage === "second") invalid(q.stage === "second" ? "This request is waiting for its second approver." : "Request is no longer pending.");
      refuse(accessDecideBlock({ role: me.role, isRequester: q.requesterId === me.id, isBeneficiary: q.userId === me.id, isFirstApprover: false }));
      if (decision === "Denied") {
        q.status = "Denied"; q.decidedBy = me.name; q.decisionReason = reason; await t.update("access-request", q.id, q, rec.version);
        await t.audit("access.request.denied", `${q.user} → ${q.system}; by ${me.name}; reason: ${reason}`, "Access");
        await tellAboutRecord(t, [q.requesterId], "access", "/ws/access/requests", accessDecidedText(q, reason));
        return ok(q);
      }
      if (await privilegedAccess(t, q)) {
        const others = members.filter((m) => ["admin", "owner"].includes(m.role) && ![me.id, q.requesterId, q.userId].includes(m.id));
        if (!others.length) invalid("No eligible second approver (not you, not the requester, not the beneficiary).");
        const a = await t.request({ kind: "access-request", title: `Second approval: ${q.user} → ${q.system} (${q.level})`, subject: q.user, needs: 1, approverRoles: ["admin", "owner"],
          forbid: [...new Set([q.requesterId, q.userId, me.id])].filter((x) => x !== me.id), ttlMs: ACCESS_SECOND_TTL_H * 3600_000, payload: { reqId: q.id, system: q.system, level: q.level, firstApprover: me.name, firstApproverId: me.id, firstReason: reason } });
        q.stage = "second"; q.firstApprover = me.name; q.firstApproverId = me.id; q.approvalId = a.id; await t.update("access-request", q.id, q, rec.version);
        await t.audit("access.request.approval.first", `${q.user} → ${q.system} (${q.level}); first approver ${me.name}; reason: ${reason}; second approver required (${a.id})`, "Access");
        return ok(q);
      }
      q.status = "Approved"; q.decidedBy = me.name; q.decisionReason = reason; await t.update("access-request", q.id, q, rec.version);
      await t.audit("access.request.approved", `${q.user} → ${q.system}; by ${me.name}; reason: ${reason}`, "Access");
      await grantFor(t, q, `request ${q.id}`);
      await tellAboutRecord(t, [q.requesterId], "access", "/ws/access/requests", accessDecidedText(q));
      return ok(q);
    });
  });
  /** Records access that already exists elsewhere (found in a source system), or revokes a grant: admin or owner, with a reason. Privileged access
   *  (Admin-level, or a privileged system) is not recorded by one person: it becomes an access request whose first approval is the recorder's,
   *  waiting for a second admin or owner (not the recorder, not the person), exactly as a privileged request does (SOD_MATRIX section 3, Access). */
  const grantAdd = wsRoute(h, "access", async (d, r, c) => {
    refuse(roleBlock(c.actor.role, "recording access", "admin", "owner"));
    const reason = txt(r.body.reason, 300); if (reason.length < 10) invalid("Give a reason of at least 10 characters.");
    const level = str(r.body.level, 20); if (!(ACCESS_LEVELS as readonly string[]).includes(level)) invalid("Choose a valid access level.");
    const system = txt(r.body.system, 100); if (!system) invalid("System is required.");
    const me = c.actor; const members = await membersOf(d, me); // read before the unit of work (connGuard.ts)
    return tx(d, c, async (t) => {
      await sweepAccess(t);
      const who = await personRef(t, members, { id: r.body.userId, name: r.body.user });
      if (who.id === me.id) refuse("Segregation of duties: you cannot record access for yourself.");
      if (!(await privilegedAccess(t, { system, level }))) {
        await grantFor(t, { userId: who.id, user: who.name, system, level }, `recorded by ${me.name}: ${reason}`); return ok();
      }
      if (await samePending(t, who.id, system, level)) invalid("The same access request is already pending.");
      const others = members.filter((m) => ["admin", "owner"].includes(m.role) && ![me.id, who.id].includes(m.id));
      if (!others.length) invalid("Privileged access needs a second approver, and there is no eligible one (not you, not the person).");
      const id = `AR-${String(await t.next("access-request", 0)).padStart(2, "0")}`;
      const a = await t.request({ kind: "access-request", title: `Second approval: ${who.name} → ${system} (${level}), existing access`, subject: who.name, needs: 1, approverRoles: ["admin", "owner"],
        forbid: [who.id], ttlMs: ACCESS_SECOND_TTL_H * 3600_000, payload: { reqId: id, system, level, firstApprover: me.name, firstApproverId: me.id, firstReason: reason, recorded: true } });
      await t.insert("access-request", id, { id, user: who.name, userId: who.id, requester: me.name, requesterId: me.id, system, level, reason: `Existing access, found: ${reason}`, status: "Pending",
        stage: "second", firstApprover: me.name, firstApproverId: me.id, approvalId: a.id, at: t.now } satisfies AccessRequest);
      await t.audit("access.recorded.requested", `${who.name} → ${system} (${level}); existing access recorded by ${me.name}: ${reason}; privileged, second approver required (${a.id})`, "Access");
      return { status: 202, body: { pending: true, id, approvalId: a.id } };
    });
  });
  const grantRevoke = wsRoute(h, "access", async (d, r, c) => {
    refuse(roleBlock(c.actor.role, "revoking access", "admin", "owner"));
    const reason = txt(r.body.reason, 300); if (reason.length < 10) invalid("Give a reason of at least 10 characters.");
    return tx(d, c, async (t) => {
      const g = (await t.get<Grant>("grant", str(r.path[3], 20))) ?? missing("Grant");
      if (g.data.userId === c.actor.id) refuse("Segregation of duties: you cannot decide on your own access.");
      await t.remove("grant", g.id, g.version);
      await t.audit("access.revoked", `${g.data.user} → ${g.data.system} (${g.data.level}); by ${c.actor.name}: ${reason}; follow-up: confirm removal in the source system`, "Access", false, { record: { kind: "grant", id: g.id } });
      return ok();
    });
  });
  const reviewCreate = wsRoute(h, "access", async (d, r, c) => {
    refuse(roleBlock(c.actor.role, "starting an access review", "admin", "owner"));
    const name = txt(r.body.name, 120); if (!name) invalid("Review name is required."); { const bad = recordTitleBlock("Review name", name); if (bad) invalid(bad); }
    const scope = /privileged/i.test(str(r.body.scope, 160)) ? SCOPES[1] : SCOPES[0]; // "All privileged accounts" (the form's default) means privileged only
    const out = await tx(d, c, async (t) => {
      // paging phase 1b: the whole population, every grant read a batch at a time (never the oldest 5,000 of a list); a scope with more than
      // REVIEW_MAX accounts is refused and the refusal audited, so a review never freezes part of its population
      const all = scope === SCOPES[0]; const total = all ? await t.count("grant") : null;
      const grants: Grant[] = []; let over = total !== null && total > REVIEW_MAX;
      if (!over) await t.scan<Grant>("grant", {}, (b) => {
        for (const g of b) if (all || isPrivilegedLevel(g.data.level) || isPrivilegedSystem(g.data.system)) { if (grants.length >= REVIEW_MAX) { over = true; return false; } grants.push(g.data); }
        return true;
      }, { batch: 1000, max: GRANT_SCAN_MAX });
      if (over) { await t.audit("access.review.refused", `${name}; by ${c.actor.name}; ${scope}; ${total ?? `more than ${REVIEW_MAX}`} account(s) in scope, more than one review holds (${REVIEW_MAX}); nothing frozen`, "Access"); return { refused: reviewTooLarge(total) }; }
      if (!grants.length) invalid("There is no access in this scope to review.");
      const id = `REV-${await t.next("access-review", 100)}`;
      await t.insert("access-review", id, { id, name, scope, status: "Open", createdBy: c.actor.name, createdById: c.actor.id, at: t.now,
        accounts: grants.map((g, i) => ({ id: `${id}-${i + 1}`, grantId: g.id, userId: g.userId, user: g.user, system: g.system, level: g.level, decision: "" })) } satisfies AccessReview);
      await t.audit("access.review.created", `${name}; by ${c.actor.name}; ${scope}; ${grants.length} account(s) frozen`, "Access");
      return { id };
    });
    if ("refused" in out) return invalid(out.refused); // after the refusal's entry committed
    return ok(out);
  });
  /** WS3 (decision D6): "Start recertification" on the selected accounts of the inventory: one access review (the same model as above) holding
   *  the selected grants, with the same rules as starting a review (an admin or owner; a review with privileged accounts is completed by
   *  someone other than its creator). Each grant is reported on its own (not found, already in an open review) and each one added is audited
   *  on the grant (access.recertification.started). */
  const recertify = wsRoute(h, "access", async (d, r, c) => {
    refuse(roleBlock(c.actor.role, "starting an access review", "admin", "owner"));
    const ids = Array.isArray(r.body.ids) ? [...new Set((r.body.ids as unknown[]).map((x) => str(x, 20)).filter(Boolean))] : [];
    if (!ids.length) invalid("Select at least one account."); if (ids.length > 100) invalid("Select at most 100 accounts at a time.");
    const me = c.actor;
    return tx(d, c, async (t) => {
      const grants = new Map((await t.getMany<Grant>("grant", ids)).map((x) => [x.id, x.data])); // by id (paging phase 1a)
      // paging phase 1b: the open review holding each grant, read by containment (every review, not the oldest 5,000)
      const inReview = async (gid: string) => (await t.find<AccessReview>("access-review", { status: "Open", accounts: { contains: [{ grantId: gid }] } })).map((x) => x.data).find((v) => v.status === "Open" && v.accounts.some((a) => a.grantId === gid));
      const results: { id: string; ok: boolean; status: number; error?: string }[] = []; const picked: Grant[] = [];
      for (const id of ids) {
        const g = grants.get(id); const busy = g ? await inReview(id) : null;
        if (!g) results.push({ id, ok: false, status: 404, error: "Grant not found." });
        else if (busy) results.push({ id, ok: false, status: 409, error: `Already in an open access review (${busy.id} ${busy.name}).` });
        else { picked.push(g); results.push({ id, ok: true, status: 200 }); }
      }
      if (!picked.length) return ok({ review: null, done: 0, failed: results.length, results });
      const name = txt(r.body.name, 120) || `Recertification ${new Date(t.now).toISOString().slice(0, 10)}`;
      const rid = `REV-${await t.next("access-review", 100)}`;
      await t.insert("access-review", rid, { id: rid, name, scope: "Selected accounts", status: "Open", createdBy: me.name, createdById: me.id, at: t.now,
        accounts: picked.map((g, i) => ({ id: `${rid}-${i + 1}`, grantId: g.id, userId: g.userId, user: g.user, system: g.system, level: g.level, decision: "" })) } satisfies AccessReview);
      await t.audit("access.review.created", `${name}; by ${me.name}; selected accounts; ${picked.length} account(s) frozen`, "Access", false, { record: { kind: "access-review", id: rid } });
      for (const g of picked) await t.audit("access.recertification.started", `${g.user} → ${g.system} (${g.level}); review ${rid} by ${me.name}`, "Access", false, { record: { kind: "grant", id: g.id } });
      return ok({ review: rid, done: picked.length, failed: results.length - picked.length, results });
    });
  });
  const reviewDecide = wsRoute(h, "access", async (d, r, c) => {
    refuse(roleBlock(c.actor.role, "deciding access", "admin", "owner"));
    const decision = str(r.body.decision, 10); if (decision !== "Keep" && decision !== "Revoke") invalid("Choose Keep or Revoke.");
    return tx(d, c, async (t) => {
      const rec = (await t.get<AccessReview>("access-review", str(r.path[3], 20))) ?? missing("Review"); const v = rec.data;
      const acc = v.accounts.find((a) => a.id === str(r.body.accountId, 40)) ?? v.accounts[Number(r.path[5])] ?? missing("Account");
      if (v.status !== "Open" || acc.decision) invalid("This review item can no longer be changed.");
      if (acc.userId === c.actor.id) refuse("Segregation of duties: you cannot decide on your own access.");
      acc.decision = decision as "Keep" | "Revoke"; acc.decidedBy = c.actor.name; acc.decidedById = c.actor.id;
      await t.update("access-review", v.id, v, rec.version);
      await t.audit("access.review.decision", `${acc.user} → ${acc.system}: ${decision}; reviewer ${c.actor.name}; review ${v.id}`, "Access");
      return ok(v);
    });
  });
  const reviewComplete = wsRoute(h, "access", async (d, r, c) => {
    refuse(roleBlock(c.actor.role, "completing an access review", "admin", "owner"));
    return tx(d, c, async (t) => {
      const rec = (await t.get<AccessReview>("access-review", str(r.path[3], 20))) ?? missing("Review"); const v = rec.data;
      if (v.status !== "Open" || v.accounts.some((a) => !a.decision)) invalid("This review cannot be completed yet.");
      if (v.accounts.some((a) => isPrivilegedLevel(a.level) || isPrivilegedSystem(a.system)) && v.createdById === c.actor.id) refuse("Segregation of duties: a review with privileged accounts must be completed by someone other than its creator.");
      let k = 0, m = 0, u = 0;
      for (const a of v.accounts.filter((x) => x.decision === "Revoke")) {
        k++; const g = await t.get<Grant>("grant", a.grantId);
        if (g) { await t.remove("grant", g.id, g.version); a.revoked = true; m++; await t.audit("access.revoked", `${a.user} → ${a.system} (${a.level}); access review ${v.id}; follow-up: confirm removal in the source system`, "Access", false, { record: { kind: "grant", id: g.id } }); }
        else { u++; await t.audit("access.revoke.unmatched", `${a.user} → ${a.system} (${a.level}); no matching grant in the inventory, manual revocation task; review ${v.id}`, "Access"); }
      }
      v.status = "Complete"; v.completedBy = c.actor.name; await t.update("access-review", v.id, v, rec.version);
      await t.audit("access.review.completed", `${v.name}; ${k} revocation(s), ${m} applied${u ? `, ${u} need manual follow-up` : ""}; completed by ${c.actor.name}`, "Access");
      return ok({ name: v.name, revocations: k, revoked: m, manual: u });
    });
  });
  return {
    "GET ws/data/access": data, "POST ws/access/requests": request, "POST ws/access/requests/:id/decision": decide,
    "POST ws/access/grants": grantAdd, "POST ws/access/grants/:id/revoke": grantRevoke,
    "POST ws/access/reviews": reviewCreate, "POST ws/access/recertifications": recertify, "POST ws/access/reviews/:id/accounts/:index/decision": reviewDecide, "POST ws/access/reviews/:id/complete": reviewComplete,
  };
}
/** Second approvals that ran out: the request expires too (recorded once, as the system), and whoever asked and whoever gave the first
 *  approval are told that it can be made again. Each expired approval names its request
 *  (`payload.reqId`), which is read by its id (paging phase 1c: never searched for in a capped list). */
export async function sweepAccess(t: WsTx) {
  for (const a of await sweepApprovals(t, ACCESS_KINDS)) {
    const r = typeof a.payload.reqId === "string" ? await t.get<AccessRequest>("access-request", a.payload.reqId) : null;
    if (!r || r.data.approvalId !== a.id || r.data.status !== "Pending") continue;
    r.data.status = "Expired"; await t.update("access-request", r.id, r.data, r.version); await t.audit("access.request.expired", `${r.data.user} → ${r.data.system}`, "Access", true);
    if (t.now - a.expiresAt <= EXPIRED_TOLD_MS) for (const id of new Set([r.data.requesterId, r.data.firstApproverId])) await tellAbout(t, id, a, accessExpiredText(r.data), true);
  }
}
