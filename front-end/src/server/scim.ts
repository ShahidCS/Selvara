/* Server-only. SSO phase S4: SCIM 2.0 Users (docs/architecture/SSO_SCIM_PLAN.md section 4.7; lib/scim.ts; SOD_MATRIX section 36; CONTROLS
   AUTH-22). A company's identity provider creates, updates, deactivates and removes its people at /api/scim/v2, authenticated by a SCIM
   token, never by a cookie. Draft for security review.
   - Tokens: "scim_<company code>_<token id>_<43 random characters>", stored only as an HMAC with their own label. Requested by the Company
     Owner or an admin they delegated settings to (D8), on a plan with SSO (D1); a second admin approves (four-eyes kind "scim.token"); the
     requester opens it once, within 60 minutes. At most two are active. A token may be limited to source addresses. Revoking is immediate.
   - Every call checks the token, the plan, the company's `scim.enabled` setting (off by default) and the token's hourly limit.
   - The identity provider acts as the system ("SCIM (token <label>)"), not as the admin who asked for the token: provisioning keeps working
     when that admin leaves, and no person's rights are borrowed. Every change is in the company's audit log.
   - A user's userName must be an address in one of the company's verified domains (phase S1). A new person joins as Member; an existing member
     keeps their role (groups map roles: server/scimGroups.ts, phase S5). An identity Selvara creates has a random password nobody knows: the person sets one with
     "Forgot password" (or signs in with SSO once it is on). An existing account that was never approved has its password replaced first.
   - Deactivating or removing a user offboards them as People does (records to the Company Owner), except: an admin of a company with two or
     fewer active admins is refused; a privileged person (admin, owner), or more than `scim.bulkHold` deactivations in ten minutes, is held for
     a company admin to apply or discard (never one about themselves). The identity provider is told (409) and may retry.
   - Erasure stays with platform staff: SCIM removes the membership and the link, never the account. */
import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { settingOf, settingsEditor, SETTINGS_WHO } from "@/lib/governance";
import { isPrivilegedRole, NEED_SECOND_ADMIN, ROLE_LABEL, roleName, ROLE_REQUEST_TTL_H } from "@/lib/rules";
import { inVerifiedDomain, SSO_PLAN_REFUSED } from "@/lib/ssoDomains";
import { TEAM_SCIM, NO_OTHER_ADMIN } from "@/lib/requestPath";
import { DUTY_LABEL, dutyChangeBlock, isDuty } from "@/lib/duties";
import {
  applyPatch, ipAllowed, listResponse, parseFilter, scimError, SCIM_IPS_MAX, SCIM_PAGE_MAX, SCIM_PER_HOUR, SCIM_REVEAL_MIN, SCIM_RT, SCIM_SCHEMA, SCIM_SPC,
  SCIM_GROUP, SCIM_TOKEN_DAYS, SCIM_TOKEN_RE, SCIM_TOKENS_ACTIVE_MAX, SCIM_USER, SCIM_WINDOW_MS, tokenRequestBlock, userInput, userResource, type ScimUser, type UserInput,
} from "@/lib/scim";
import { ACCESS_CHANGE_STEP_UP_MSG, HELD_REMOVAL_STEP_UP_MSG } from "@/lib/privilegedRequests";
import { confirmGate } from "./ws/decisionGate";
import type { Req, Res } from "./core";
import type { AuditRow, Deps } from "./types";
import { companyClosing, NOT_AVAILABLE } from "./closing";
import { ownerNow } from "./adminsLeft";
import { afterLeaving } from "./billingContact";
import { billingAccountOf, ssoEntitled } from "./entitlement";
import { sendMail } from "./mail";
import { approvalsView, approversFor, assertApprovers, governanceIn, invalid, membersOf, missing, namesOf, ok, refuse, str, sweepApprovals, txt, wsRoute, type WsHelpers } from "./ws/common";
import { pendingOf, registerFourEyes } from "./ws/foureyes";
import { afterLoss, leadsHeld } from "./ws/afterLoss";
import type { Deciding } from "./ws/incidentLeaver";
import { setupOf } from "./ws/incidentStore";
import { dropFiles, endSessions, LEFT_SUSPENDED, offboardIn, type LeftSuspended } from "./ws/people";
import { WsConflict, type Actor, type WsTx } from "./ws/store";
import { seatRefusalAsCompany, seatRefused } from "./seats";
import { tellRoleChanged } from "./memberNotices";
import { teamAsked } from "./teamOutcome";
import { outsideRefusal } from "./sso/enforce";

export const SCIM_KIND = "scim.token";
const TTL = 24 * 3600_000;
export interface ScimToken { id: string; label: string; days: number; ips: string[]; status: "Requested" | "Approved" | "Active" | "Revoked" | "Expired"; prefix: string; hash?: string;
  createdAt: number; createdBy: string; createdById: string; approvedAt?: number; expiresAt?: number; lastUsedAt?: number; uses: number }
/** A deactivation or removal held for a company admin (privileged person, or too many in ten minutes). */
export interface ScimHeld { id: string; userId: string; userName: string; person: string; action: "deactivate" | "delete" | "role" | "grant" | "duty"; why: "privileged" | "bulk" | "mapping"; at: number; tokenId: string; tokenLabel: string;
  /** Phase S5: a role change held for a burst (`role`: from and to), or a reviewed role a mapped group asks for (`grant`: to), or a deciding
   *  duty a mapped group asks for (`duty`: to, the duty's id; owner decision 2026-12-19). */ from?: string; to?: string }
export const SCIM_MAPPING_KIND = "scim.mapping";

const day = (ms: number) => new Date(ms).toISOString().slice(0, 10);
const stamp = (ms: number) => new Date(ms).toISOString().slice(0, 16).replace("T", " ") + " UTC";
const hashToken = (secret: string, full: string) => createHmac("sha256", secret).update(`selvara-scim-token|${full}`).digest("hex");
const newToken = (ref: string, id: string) => { const head = `scim_${ref}_${id.toLowerCase()}_`; const full = `${head}${randomBytes(32).toString("base64url")}`; return { full, prefix: `${full.slice(0, head.length + 6)}…` }; };
/** A password nobody knows, for an identity Selvara creates (the person sets their own with "Forgot password"). */
const unknowable = () => `${randomBytes(30).toString("base64url")}!a1`;
export const scimRes = (status: number, detail: string, scimType?: string): Res => ({ status, body: scimError(status, detail, scimType) });
export const scimBase = (d: Deps) => `${d.site.origin}/api/scim/v2`;
export const audited = (a: Actor, action: string, target: string, at: number): AuditRow => ({ at, actor: a.name, actorId: a.id || null, tenantId: a.tenantId, action, target, cat: "Access", space: "ws", ip: a.ip });

/** Approved tokens not opened in time expire unissued; active ones past their date become Expired (each once, audited). */
async function sweepTokens(t: WsTx) {
  for (const rec of await t.find<ScimToken>("scim-token", {}, { limit: 200 })) {
    const k = rec.data;
    if (k.status === "Approved" && k.approvedAt && t.now - k.approvedAt >= SCIM_REVEAL_MIN * 60_000) { k.status = "Expired"; await t.update("scim-token", rec.id, k, rec.version); await t.audit("scim.token.expired_unrevealed", `${k.label} (${k.id})`, "Access", true); }
    else if (k.status === "Active" && k.expiresAt && k.expiresAt <= t.now) { k.status = "Expired"; delete k.hash; await t.update("scim-token", rec.id, k, rec.version); await t.audit("scim.token.expired", `${k.label} (${k.id})`, "Access", true); }
  }
}
const activeCount = async (t: WsTx) => (await t.find<ScimToken>("scim-token", {}, { limit: 200 })).filter((x) => x.data.status === "Active" || x.data.status === "Approved").length;

registerFourEyes(SCIM_KIND, { mod: "team", apply: async (_d, t, ap, by) => {
  const rec = (await t.get<ScimToken>("scim-token", String(ap.payload.id))) ?? missing("Token request"); const k = rec!.data;
  if (k.status !== "Requested") invalid("This token request is no longer open.");
  if ((await activeCount(t)) >= SCIM_TOKENS_ACTIVE_MAX) invalid(`A company has at most ${SCIM_TOKENS_ACTIVE_MAX} SCIM tokens. Revoke one first.`);
  k.status = "Approved"; k.approvedAt = t.now; await t.update("scim-token", rec!.id, k, rec!.version);
  await t.audit("scim.token.approved", `${k.label} (${k.id}; approved by ${by}; requested by ${ap.requestedByName}); the requester has ${SCIM_REVEAL_MIN} minutes to open it`, "Access");
  await t.notify(k.createdById, `Your SCIM token "${k.label.slice(0, 60)}" was approved by ${by}. Open it within ${SCIM_REVEAL_MIN} minutes in Team & Rules, Provisioning.`, TEAM_SCIM);
} });

/* ---------------- Team & Rules › Provisioning (company admins) ---------------- */
const tokenView = (k: ScimToken, pending: string | undefined, now: number, me: string) => ({
  id: k.id, label: k.label, days: k.days, ips: k.ips, prefix: k.status === "Active" || k.status === "Revoked" ? k.prefix || "—" : "—", created: day(k.createdAt),
  expires: k.expiresAt ? day(k.expiresAt) : `${k.days} days after issue`, lastUsed: k.lastUsedAt ? stamp(k.lastUsedAt) : "never", uses: k.uses, requestedBy: k.createdBy, approvalId: pending,
  status: pending ? "Pending approval" : k.status === "Requested" ? "Not approved" : k.status === "Approved" ? "Approved, not yet issued" : k.status,
  revealable: k.status === "Approved" && k.createdById === me && !!k.approvedAt && now - k.approvedAt < SCIM_REVEAL_MIN * 60_000,
});
const heldView = (x: ScimHeld) => ({ ...x, when: stamp(x.at) });
/** What a held change asks for, in words. */
export const heldText = (h: ScimHeld) => h.action === "delete" ? `Removal of ${h.person} <${h.userName}>` : h.action === "deactivate" ? `Deactivation of ${h.person} <${h.userName}>`
  : h.action === "role" ? `${h.person} <${h.userName}>: ${ROLE_LABEL[h.from ?? ""] ?? h.from} → ${ROLE_LABEL[h.to ?? ""] ?? h.to}`
  : h.action === "duty" ? `${isDuty(h.to) ? DUTY_LABEL[h.to] : h.to} duty for ${h.person} <${h.userName}>` : `${ROLE_LABEL[h.to ?? ""] ?? h.to} for ${h.person} <${h.userName}>`;

export function scimAdminRoutes(h: WsHelpers) {
  /** Company admins only; reads made before the unit of work (connGuard.ts). */
  const route = (fn: Parameters<typeof wsRoute>[2]) => wsRoute(h, "team", async (d, r, c) => { refuse(c.actor.role === "admin" ? null : "Only a company admin can manage provisioning."); return fn(d, r, c); });
  /** Who may ask for a token: the Company Owner or an admin they delegated settings to (D8). */
  const editor = async (d: Deps, a: Actor) => {
    const { company: gov } = await d.dir.governanceOf(a.tenantId, a.id); const owner = (await d.dir.designations(a.tenantId, a.id)).owner;
    return settingsEditor({ isAdmin: true, isOwner: owner === a.id, delegated: gov.delegates.includes(a.id) });
  };
  const tx = <T,>(d: Deps, a: Actor, w: (t: WsTx) => Promise<T>) => d.ws.tx(a, d.now(), w);

  const data = route(async (d, _r, c) => {
    const entitled = ssoEntitled(await billingAccountOf(d, { tenantId: c.actor.tenantId, id: c.actor.id }));
    const gov = await governanceIn(d, c.actor); const canEdit = entitled && (await editor(d, c.actor)); const names = namesOf(await membersOf(d, c.actor));
    return ok(await tx(d, c.actor, async (t) => {
      await sweepApprovals(t, [SCIM_KIND, SCIM_MAPPING_KIND]); await sweepTokens(t);
      const pend = await pendingOf(t, [SCIM_KIND]); const p = (id: string) => pend.find((x) => x.subject === id)?.id;
      return {
        entitled, canEdit, enabled: settingOf<string>(gov, "scim.enabled") === "on", bulkHold: settingOf<number>(gov, "scim.bulkHold"), baseUrl: scimBase(d),
        tokens: (await t.find<ScimToken>("scim-token", {}, { limit: 200 })).map((x) => tokenView(x.data, p(x.id), t.now, c.actor.id)).reverse(),
        held: (await t.find<ScimHeld>("scim-held", {}, { limit: 500 })).map((x) => heldView(x.data)).reverse(),
        me: c.actor.id, linked: await t.count("scim-user", { gone: false }), approvals: await approvalsView(t, [SCIM_KIND, SCIM_MAPPING_KIND], names, true), revealMinutes: SCIM_REVEAL_MIN, days: SCIM_TOKEN_DAYS,
      };
    }));
  });
  const request = route(async (d, r, c) => {
    if (!ssoEntitled(await billingAccountOf(d, { tenantId: c.actor.tenantId, id: c.actor.id }))) refuse(SSO_PLAN_REFUSED);
    if (!(await editor(d, c.actor))) refuse(SETTINGS_WHO);
    const label = txt(r.body.label, 100); const days = Number(r.body.days);
    const ips = (Array.isArray(r.body.ips) ? r.body.ips : []).slice(0, SCIM_IPS_MAX + 1).map((x) => str(x, 50).trim()).filter(Boolean);
    const bad = tokenRequestBlock(label, days, ips); if (bad) invalid(bad);
    assertApprovers(c.actor, await approversFor(d, c.actor, "team", { kind: SCIM_KIND, approverRoles: ["admin"] }), { kind: SCIM_KIND, forbid: [], needs: 1, none: NO_OTHER_ADMIN });
    return tx(d, c.actor, async (t) => {
      await sweepTokens(t);
      const open = (await pendingOf(t, [SCIM_KIND])).length;
      if ((await activeCount(t)) + open >= SCIM_TOKENS_ACTIVE_MAX) invalid(`A company has at most ${SCIM_TOKENS_ACTIVE_MAX} SCIM tokens, requests included. Revoke one first.`);
      const id = `S${await t.next("scim-token", 0)}`;
      await t.insert("scim-token", id, { id, label, days, ips: [...new Set(ips)], status: "Requested", prefix: "", createdAt: t.now, createdBy: c.actor.name, createdById: c.actor.id, uses: 0 } satisfies ScimToken);
      await t.request({ kind: SCIM_KIND, title: `Create SCIM token "${label.slice(0, 60)}"`, subject: id, payload: { id }, needs: 1, approverRoles: ["admin"], forbid: [], ttlMs: TTL });
      await t.audit("scim.token.requested", `${label} (${id}; ${days} days${ips.length ? `; from ${ips.join(", ")}` : "; any address"})`, "Access");
      return ok({ id, pending: true });
    });
  });
  /** The requester opens an approved token once: it is generated now, its HMAC kept, the token shown and never again. */
  const reveal = route(async (d, r, c) => tx(d, c.actor, async (t) => {
    const rec = (await t.get<ScimToken>("scim-token", str(r.path[2], 20))) ?? missing("Token"); const k = rec!.data;
    if (k.status !== "Approved" || !k.approvedAt) invalid("This token was already shown or is not available. Request a new one if it was lost.");
    if (k.createdById !== c.actor.id) refuse("Only the admin who requested this token can see it.");
    if (t.now - k.approvedAt! >= SCIM_REVEAL_MIN * 60_000) { await sweepTokens(t); return ok({ expired: true, message: "The reveal window has expired and the token was not issued. Request a new one." }); }
    const { full, prefix } = newToken(c.a.company!.ref, k.id);
    Object.assign(k, { status: "Active", prefix, hash: hashToken(d.secret, full), expiresAt: t.now + k.days * 86_400_000 }); await t.update("scim-token", rec!.id, k, rec!.version);
    await t.audit("scim.token.revealed", `${k.label} (${k.id}; shown once to ${c.actor.name}; expires ${day(k.expiresAt!)})`, "Access");
    return ok({ full, label: k.label, baseUrl: scimBase(d) });
  }));
  /** Revoking tightens: any company admin, at once (a pending request is withdrawn). */
  const revoke = route(async (d, r, c) => tx(d, c.actor, async (t) => {
    const rec = (await t.get<ScimToken>("scim-token", str(r.path[2], 20))) ?? missing("Token"); const k = rec!.data;
    const pend = (await pendingOf(t, [SCIM_KIND])).find((x) => x.subject === k.id);
    if (k.status === "Revoked" || k.status === "Expired" || (k.status === "Requested" && !pend)) invalid("This token is no longer active.");
    if (pend) { await t.setApproval(pend.id, "Withdrawn"); await t.audit(`approval.${SCIM_KIND}.withdrawn`, `${pend.title} (${pend.id}); the token was revoked`, "Approval"); }
    k.status = "Revoked"; delete k.hash; await t.update("scim-token", rec!.id, k, rec!.version); await t.audit("scim.token.revoked", `${k.label} (${k.id})`, "Access");
    return ok(tokenView(k, undefined, t.now, c.actor.id));
  }));
  /** A held change: a company admin applies or discards it, never one about themselves. */
  const decideHeld = route(async (d, r, c) => {
    const how = r.path[3]; if (how !== "apply" && how !== "discard") missing("Action");
    const me = c.actor; const heldId = str(r.path[2], 20);
    const x = await tx(d, me, async (t) => (await t.get<ScimHeld>("scim-held", heldId))?.data ?? null); if (!x) missing("Held change");
    if (x!.userId === me.id) refuse("A change about yourself is decided by another company admin.");
    const h = x!; const what = heldText(h);
    /** Removes the held change (once: a parallel decision finds it gone) and audits the decision. */
    const close = (action: string, text: string) => tx(d, me, async (t) => {
      const rec = (await t.get<ScimHeld>("scim-held", heldId)) ?? missing("Held change");
      await t.remove("scim-held", rec!.id, rec!.version); await t.audit(action, text, "Access");
    });
    if (how === "discard") { await close("scim.held.discarded", `${what} (${h.id}) discarded by ${me.name}; the identity provider may send it again`); return ok({ id: h.id, status: "Discarded" }); }
    const x0 = await d.dir.membership(me.tenantId, h.userId); // this person only
    const m = x0?.status === "Active" || (x0?.status === "Suspended" && (h.action === "deactivate" || h.action === "delete")) ? x0 : undefined; // BP-028
    // BP-029: applying any held change asks who is at the keyboard, as a role or duty change on Team & Rules and an offboarding on People do
    const confirm = await confirmGate(d, r, c, `scim-held:h-${h.id.toLowerCase()}`, h.action === "deactivate" || h.action === "delete" ? HELD_REMOVAL_STEP_UP_MSG : ACCESS_CHANGE_STEP_UP_MSG); if (confirm) return confirm;
    if (h.action === "role") { // a role change held for a burst: applied as it was asked, if the person still has the role it started from
      if (!m || m.role !== h.from) invalid("The person's role changed since. Discard this change; the identity provider sends the groups again.");
      const had = await leadsHeld(d, me.tenantId, h.userId);
      const done = await d.dir.setRole(me.tenantId, me.id, h.userId, h.from!, h.to!, d.now(), audited(me, "member.role.changed", `${h.person}: ${h.from} → ${h.to} (SCIM group, held change ${h.id})`, d.now()));
      if (!done) invalid("The person's role changed meanwhile. Reload and try again.");
      await tellRoleChanged(d, me.tenantId, { userId: h.userId, from: h.from!, to: h.to! });
      await close("scim.held.applied", `${what} (${h.id}) applied by ${me.name}`); return ok({ id: h.id, status: "Applied", ...(await afterLoss(d, me, { id: h.userId, name: h.person, admin: h.from === "admin" }, "has another role now", had)) });
    }
    if (h.action === "grant") { // a reviewed role: becomes a team request by this admin, which another admin approves (Team & Rules, Requests)
      if (!m) invalid("This person is no longer an active member. Discard this change.");
      if (m!.role === h.to) { await close("scim.held.applied", `${what} (${h.id}): already ${ROLE_LABEL[h.to!] ?? h.to}`); return ok({ id: h.id, status: "Applied" }); }
      if (await d.dir.pendingApproval(me.tenantId, me.id, "team-role", h.userId, d.now())) invalid("A role request for this person is already waiting in Requests.");
      if (!(await d.dir.admins(me.tenantId, me.id)).some((y) => y !== me.id && y !== h.userId)) invalid(NEED_SECOND_ADMIN);
      const title = `Grant ${roleName(h.to!)} to ${h.person}`;
      await d.dir.requestApproval(me.tenantId, me.id, { kind: "team-role", title, subject: h.userId, payload: { userId: h.userId, name: h.person, from: m!.role, to: h.to }, needs: 1, approverRoles: ["admin"], forbid: [h.userId], ttlMs: ROLE_REQUEST_TTL_H * 3600_000 },
        d.now(), audited(me, "approval.team-role.requested", `${title}; asked by a SCIM group mapping (held change ${h.id})`, d.now()));
      await teamAsked(d, { tenantId: me.tenantId, by: me, title, forbid: [h.userId] });
      await close("scim.held.applied", `${what} (${h.id}): ${me.name} asked a second admin to approve it`); return { status: 202, body: { id: h.id, status: "Requested" } };
    }
    if (h.action === "duty") { // a deciding duty: becomes a team request by this admin, which another admin approves (Team & Rules, Requests)
      if (!m || !isDuty(h.to)) invalid("This person is no longer an active member. Discard this change.");
      const duty = h.to as keyof typeof DUTY_LABEL; const name = DUTY_LABEL[duty]; const stored = (await d.dir.dutyFacts(me.tenantId, h.userId))?.duties ?? [];
      if (stored.includes(duty)) { await close("scim.held.applied", `${what} (${h.id}): already held`); return ok({ id: h.id, status: "Applied" }); }
      const tier = (await d.dir.governanceOf(me.tenantId, "")).platform.tier;
      const block = dutyChangeBlock({ self: false, role: m!.role, duty, on: true, stored, tier, pending: await d.dir.pendingApproval(me.tenantId, me.id, "team-duty", h.userId, d.now()) });
      if (block) invalid(`${block} Discard this change.`);
      if (!(await d.dir.admins(me.tenantId, me.id)).some((y) => y !== me.id && y !== h.userId)) invalid(NEED_SECOND_ADMIN);
      const title = `Give ${name} to ${h.person}`; const reason = `Asked by a SCIM group mapping (held change ${h.id})`;
      await d.dir.requestApproval(me.tenantId, me.id, { kind: "team-duty", title, subject: h.userId, payload: { userId: h.userId, name: h.person, duty, reason }, needs: 1, approverRoles: ["admin"], forbid: [h.userId], ttlMs: ROLE_REQUEST_TTL_H * 3600_000 },
        d.now(), audited(me, "approval.team-duty.requested", `${title}; reason: ${reason}`, d.now()));
      await teamAsked(d, { tenantId: me.tenantId, by: me, title, forbid: [h.userId] });
      // groups manage the duty from now on: it is taken away when the person leaves every group that gives it
      await tx(d, me, async (t) => { const rec = await linkOf(t, h.userId); if (rec && !(rec.data.groupDuties ?? []).includes(duty)) await t.update("scim-user", h.userId, { ...rec.data, groupDuties: [...(rec.data.groupDuties ?? []), duty] }, rec.version); });
      await close("scim.held.applied", `${what} (${h.id}): ${me.name} asked a second admin to approve it`); return { status: 202, body: { id: h.id, status: "Requested" } };
    }
    let ended: string | null = null; let files: string[] = []; const had = await leadsHeld(d, me.tenantId, h.userId);
    const to = (await pickTarget(d, me.tenantId, h.userId)) ?? { id: me.id, name: me.name };
    const owner = await ownerNow(d, me.tenantId); const s = await setupOf(d, me);
    const out = await tx(d, me, async (t) => {
      const rec = (await t.get<ScimHeld>("scim-held", heldId)) ?? missing("Held change");
      await t.remove("scim-held", rec!.id, rec!.version);
      files = await deactivateIn(d, t, { id: h.userId, person: h.person, member: !!m }, h.action as "deactivate" | "delete", to, `; held change ${h.id} applied by ${me.name}`, s);
      if (m) ended = h.userId;
      return ok({ id: h.id, status: "Applied" });
    });
    if (ended) {
      await endSessions(d, ended, me.tenantId, "Deprovisioned by the identity provider"); Object.assign(out.body as object, await afterLoss(d, me, { id: h.userId, name: h.person }, "was removed by the identity provider", had, owner));
      await afterLeaving(d, me);
    }
    if (h.action === "delete") await dropRequests(d, me, h.userId, "the identity provider deleted the person");
    await dropFiles(d, files);
    return out;
  });
  return { "GET ws/data/scim": data, "POST ws/scim-tokens": request, "POST ws/scim-tokens/:id/reveal": reveal, "POST ws/scim-tokens/:id/revoke": revoke, "POST ws/scim-held/:id/:decision": decideHeld };
}

/* ---------------- deprovisioning, shared by the SCIM calls and an applied held change ---------------- */
/** Who receives a departing person's items: the Company Owner, else the deputy, else another active admin (never the person). */
async function pickTarget(d: Deps, tenantId: string, not: string): Promise<{ id: string; name: string } | null> {
  const des = await d.dir.designations(tenantId, ""); const admins = await d.dir.admins(tenantId, ""); // the owner and the deputy are active admins
  const id = [des.owner, des.deputy, ...admins].find((x) => x && x !== not && admins.includes(x)); const p = id ? await d.store.profileById(id) : null;
  return id && p ? { id, name: p.person } : null;
}
/** Closes every held change about this person: what was asked before they left, or before they came back, is not applied afterwards. */
async function closeHeld(t: WsTx, userId: string, why: string) {
  for (const x of (await t.find<ScimHeld>("scim-held", {}, { limit: 500 })).filter((h) => h.data.userId === userId)) { await t.remove("scim-held", x.id, x.version); await t.audit("scim.held.superseded", `${x.data.person} <${x.data.userName}> (${x.id}): ${why}`, "Access"); }
}
/** The same for requests to give them a role or a duty (Team & Rules, Requests), which the directory keeps. */
const dropRequests = (d: Deps, a: Actor, userId: string, why: string) => d.dir.withdrawAccessRequests(a.tenantId, userId, (action, target) => audited(a, action, `${target}; ${why}`, d.now()));
/** Ends the membership with the person's records moved (as People's offboarding), and marks the link inactive or over. */
async function deactivateIn(d: Deps, t: WsTx, p: { id: string; person: string; member: boolean }, action: "deactivate" | "delete", to: { id: string; name: string }, note: string, deciders: Deciding) {
  const { id: userId, person, member } = p;
  const files = member ? (await offboardIn(t, d, { id: userId, name: person, member: true }, to, note, deciders)).files : [];
  const link = await linkOf(t, userId);
  if (link) {
    if (action === "delete") {
      const over: ScimUser = { id: userId, userName: "", externalId: null, givenName: "", familyName: "", displayName: "", active: false, createdAt: link.data.createdAt, updatedAt: t.now, tokenId: link.data.tokenId, createdIdentity: link.data.createdIdentity, removedAt: t.now };
      await t.update("scim-user", userId, over, link.version);
      for (const g of await t.find<{ members: string[] }>("scim-group", {}, { limit: 1000 })) if (g.data.members.includes(userId)) await t.update("scim-group", g.id, { ...g.data, members: g.data.members.filter((x) => x !== userId), updatedAt: t.now }, g.version);
    }
    else await t.update("scim-user", userId, { ...link.data, active: false, updatedAt: t.now }, link.version);
  }
  if (action === "delete") await closeHeld(t, userId, "the user was deleted");
  await t.audit(action === "delete" ? "scim.user.deleted" : "scim.user.deactivated", `${person} <${link?.data.userName ?? userId}>${member ? "" : " (was not an active member)"}${note}`, "Access");
  return files;
}

/* ---------------- the SCIM protocol (/api/scim/v2), authenticated by a SCIM token ---------------- */
export interface ScimCtx { actor: Actor; token: ScimToken; bulkHold: number }
async function scimActor(d: Deps, r: Req): Promise<ScimCtx | Res> {
  const m = SCIM_TOKEN_RE.exec(String(r.headers.authorization ?? "").trim()); if (!m) return scimRes(401, "Send a SCIM token: Authorization: Bearer scim_...");
  const tenantId = await d.dir.companyByCode(m[2]); if (!tenantId) return scimRes(401, "This SCIM token is not valid.");
  if (await companyClosing(d, tenantId)) return scimRes(403, NOT_AVAILABLE);
  const probe: Actor = { id: "", name: "SCIM", role: "system", tenantId, ip: r.ip };
  const k = await d.ws.tx(probe, d.now(), async (t) => (await t.get<ScimToken>("scim-token", m[3].toUpperCase()))?.data ?? null);
  const want = Buffer.from(hashToken(d.secret, m[1]), "hex"); const have = Buffer.from(k?.hash ?? "", "hex");
  if (!k || have.length !== want.length || !timingSafeEqual(have, want) || k.status !== "Active") return scimRes(401, "This SCIM token is not valid.");
  if (k.expiresAt && k.expiresAt <= d.now()) return scimRes(401, "This SCIM token has expired. Ask a company admin for a new one.");
  if (!ipAllowed(k.ips, r.ip)) return scimRes(403, "This SCIM token is not accepted from this address.");
  if (!ssoEntitled(await billingAccountOf(d, { tenantId, id: "" }))) return scimRes(403, SSO_PLAN_REFUSED);
  const gov = await governanceIn(d, { tenantId, id: "" });
  if (settingOf<string>(gov, "scim.enabled") !== "on") return scimRes(403, "Provisioning is turned off for this company. A company admin turns it on in Team & Rules, Governance.");
  return { actor: { id: "", name: `SCIM (token ${k.label})`, role: "system", tenantId, ip: r.ip }, token: k, bulkHold: settingOf<number>(gov, "scim.bulkHold") };
}
const isMember = (status: string | undefined) => status === "Active" || status === "Suspended";
/** BP-028: the identity provider never ends a suspension; a company admin resumes the person in Selvara. */
const SCIM_SUSPENDED = "This person's membership is suspended in Selvara. A company admin resumes them there first.";
const SCIM_LEFT_SUSPENDED = "This person was suspended when they left the company in Selvara. A company admin invites them again there first.";
/** Why the identity provider may not make this person a member now, or null: they are suspended, or left while suspended and nobody invited them
 *  again (an active member was: their access came back through a company admin). */
async function suspensionStands(d: Deps, a: Actor, userId: string): Promise<string | null> {
  const status = (await d.dir.membership(a.tenantId, userId))?.status; if (status === "Suspended") return SCIM_SUSPENDED;
  return status !== "Active" && (await d.ws.tx(a, d.now(), (t) => t.get<LeftSuspended>(LEFT_SUSPENDED, userId)))?.data.stands ? SCIM_LEFT_SUSPENDED : null;
}
/** Counts the call against the token's hour; "last used" is written at most once a minute. */
async function counted(t: WsTx, k: ScimToken) {
  if ((await t.next(`scimc-${k.id.toLowerCase()}-${Math.floor(t.now / 3600_000)}`, 0)) > SCIM_PER_HOUR) return false;
  const total = await t.next(`scimu-${k.id.toLowerCase()}`, 0);
  if (!k.lastUsedAt || t.now - k.lastUsedAt >= 60_000) {
    const rec = await t.get<ScimToken>("scim-token", k.id);
    if (rec && (!rec.data.lastUsedAt || t.now - rec.data.lastUsedAt >= 60_000)) await t.update("scim-token", rec.id, { ...rec.data, lastUsedAt: t.now, uses: total }, rec.version);
  }
  return true;
}
const LIMITED = () => ({ ...scimRes(429, `At most ${SCIM_PER_HOUR} calls an hour per token.`), headers: { "retry-after": "60" } });
/** Every SCIM call: the token first; parallel calls that still collide answer 409 (try again), refusals their own status. */
export function scimRoute(fn: (d: Deps, r: Req, c: ScimCtx) => Promise<Res>) {
  return async (d: Deps, r: Req): Promise<Res> => {
    const c = await scimActor(d, r); if ("status" in c) return c;
    const go = await d.ws.tx(c.actor, d.now(), (t) => counted(t, c.token)); if (!go) return LIMITED();
    try { return await fn(d, r, c); }
    catch (e) { if (e instanceof WsConflict) return scimRes(409, e.message || "Busy: try the call again."); throw e; }
  };
}

const inputOf = (u: ScimUser): UserInput => ({ userName: u.userName, externalId: u.externalId, givenName: u.givenName, familyName: u.familyName, displayName: u.displayName, active: u.active });
async function linkByUserName(t: WsTx, userName: string) { return (await t.find<ScimUser>("scim-user", { userName, gone: false }, { limit: 1 }))[0] ?? null; }
/** The person's link, or null: there is none, or the identity provider deleted it (its record stays, lib/scim.ts removedAt). */
export async function linkOf(t: WsTx, userId: string) { const x = await t.get<ScimUser>("scim-user", userId); return x && !x.data.removedAt ? x : null; }

export function scimRoutes() {
  const config = scimRoute(async (d) => ok({
    schemas: [SCIM_SPC], documentationUri: `${d.site.origin}/help`,
    patch: { supported: true }, bulk: { supported: false, maxOperations: 0, maxPayloadSize: 0 }, filter: { supported: true, maxResults: SCIM_PAGE_MAX },
    changePassword: { supported: false }, sort: { supported: false }, etag: { supported: false },
    authenticationSchemes: [{ type: "oauthbearertoken", name: "Bearer token", description: "A SCIM token from Team & Rules, Provisioning.", primary: true }],
    meta: { resourceType: "ServiceProviderConfig", location: `${scimBase(d)}/ServiceProviderConfig` },
  }));
  const types = scimRoute(async (d) => ok(listResponse([
    { schemas: [SCIM_RT], id: "User", name: "User", endpoint: "/Users", schema: SCIM_USER, meta: { resourceType: "ResourceType", location: `${scimBase(d)}/ResourceTypes/User` } },
    { schemas: [SCIM_RT], id: "Group", name: "Group", endpoint: "/Groups", schema: SCIM_GROUP, meta: { resourceType: "ResourceType", location: `${scimBase(d)}/ResourceTypes/Group` } },
  ], 2, 1)));
  const attr = (name: string, extra: Record<string, unknown> = {}) => ({ name, type: "string", multiValued: false, required: false, caseExact: false, mutability: "readWrite", returned: "default", uniqueness: "none", ...extra });
  const schemas = scimRoute(async (d) => ok(listResponse([{ schemas: [SCIM_SCHEMA], id: SCIM_USER, name: "User", description: "A person in the company", attributes: [
    attr("userName", { required: true, uniqueness: "server", mutability: "immutable" }), attr("externalId"), attr("displayName"),
    { ...attr("name", { type: "complex" }), subAttributes: [attr("givenName"), attr("familyName"), attr("formatted", { mutability: "readOnly" })] }, attr("active", { type: "boolean" }),
  ], meta: { resourceType: "Schema", location: `${scimBase(d)}/Schemas/${SCIM_USER}` } }, { schemas: [SCIM_SCHEMA], id: SCIM_GROUP, name: "Group", description: "A group of people; an admin may map it to a Selvara role", attributes: [
    attr("displayName", { required: true, uniqueness: "server" }), attr("externalId"),
    { ...attr("members", { type: "complex", multiValued: true }), subAttributes: [attr("value", { mutability: "immutable" }), attr("display", { mutability: "readOnly" })] },
  ], meta: { resourceType: "Schema", location: `${scimBase(d)}/Schemas/${SCIM_GROUP}` } }], 2, 1)));

  const list = scimRoute(async (d, r, c) => {
    const f = parseFilter(r.query?.filter?.[0]); if (f === "invalid") return scimRes(400, "Selvara answers filters of the form userName eq \"...\" or externalId eq \"...\".", "invalidFilter");
    const start = Math.max(1, Math.floor(Number(r.query?.startIndex?.[0] ?? 1)) || 1); const count = Math.min(SCIM_PAGE_MAX, Math.max(0, Math.floor(Number(r.query?.count?.[0] ?? SCIM_PAGE_MAX)) || 0));
    return d.ws.tx(c.actor, d.now(), async (t) => {
      const where = f ? (f.attr === "userName" ? { userName: f.value.toLowerCase(), gone: false } : { externalId: f.value, gone: false }) : { gone: false };
      const total = await t.count("scim-user", where); const out: ScimUser[] = []; let seen = 0;
      if (count > 0 && start <= total) await t.scan<ScimUser>("scim-user", where, (batch) => {
        for (const x of batch) { seen += 1; if (seen >= start && out.length < count) out.push(x.data); }
        return out.length >= count ? false : undefined;
      }, { max: 20_000 });
      return ok(listResponse(out.map((u) => userResource(u, scimBase(d))), total, start));
    });
  });
  const getOne = scimRoute(async (d, r, c) => {
    const u = await d.ws.tx(c.actor, d.now(), async (t) => (await linkOf(t, str(r.path[3], 60)))?.data ?? null);
    return u ? ok(userResource(u, scimBase(d))) : scimRes(404, "User not found.");
  });

  const noSeat = async (d: Deps, a: Actor, email: string, full: string) => { await seatRefused(d, { tenantId: a.tenantId, email, actor: a.name, how: "SCIM provisioning", ip: a.ip }); return scimRes(409, full); };
  /** Creates (or links) the identity and the membership, then the link. Each step converges when the identity provider retries. */
  const create = scimRoute(async (d, r, c) => {
    const inp = userInput(r.body); if (typeof inp === "string") return scimRes(400, inp, "invalidValue");
    const a = c.actor;
    if (!inVerifiedDomain(inp.userName, await d.dir.domains(a.tenantId, ""))) return scimRes(400, "userName must be an address in one of the company's verified domains (Team & Rules, Single sign-on).", "invalidValue");
    const taken = await d.ws.tx(a, d.now(), (t) => linkByUserName(t, inp.userName)); if (taken) return scimRes(409, "A user with this userName already exists.", "uniqueness");
    // the identity: an existing account is linked; one that was never approved anywhere gets a password nobody knows first (its chooser is not proven)
    let prof = await d.store.profileByEmail(inp.userName); let createdIdentity = false;
    if (prof && (await d.dir.platformRole(prof.id))) return scimRes(409, "This address belongs to a Selvara staff account and cannot be provisioned.", "uniqueness");
    if (inp.active && !(prof && (await d.dir.membership(a.tenantId, prof.id))?.status === "Active")) { const full = await seatRefusalAsCompany(d, a.tenantId, "member"); if (full) return noSeat(d, a, inp.userName, full); } // gap G4
    if (!prof) {
      try { const id = await d.auth.createUser(inp.userName, unknowable(), inp.displayName); await d.store.insertProfile({ id, email: inp.userName, person: inp.displayName, status: "Active", requestedAt: d.now(), decidedBy: a.name, reason: "Provisioned by the identity provider" }); createdIdentity = true; }
      catch { prof = await d.store.profileByEmail(inp.userName); if (!prof) return scimRes(409, "The account is being created by another call. Try again.", "uniqueness"); }
      prof = prof ?? (await d.store.profileByEmail(inp.userName));
      if (!prof) return scimRes(409, "The account is being created by another call. Try again.", "uniqueness");
      if (createdIdentity) await d.auth.confirmUser(prof.id);
    } else if (prof.status !== "Active") {
      if (prof.status === "Erased") return scimRes(409, "This address belonged to an erased account. Contact Selvara support.", "uniqueness");
      await d.auth.setPassword(prof.id, unknowable()); await d.auth.confirmUser(prof.id);
      await d.store.updateProfile(prof.id, { status: "Active", decidedBy: a.name, reason: "Provisioned by the identity provider" }); createdIdentity = true;
    }
    const userId = prof.id;
    // no name sent for an existing account: the account's own name, not the address's local part
    if (!createdIdentity && !inp.givenName && !inp.familyName && !txt(r.body.displayName, 200)) inp.displayName = prof.person;
    const stands = inp.active ? await suspensionStands(d, a, userId) : null; if (stands) return scimRes(409, stands);
    const status = (await d.dir.membership(a.tenantId, userId))?.status; const member = isMember(status);
    if (!member) await dropRequests(d, a, userId, "from before the identity provider created the person"); // someone new here has no open request of their own
    let joined: "added" | "restored" | "already" | "inactive" = "inactive";
    if (inp.active) joined = await d.dir.provisionMember(a.tenantId, userId, d.now(), audited(a, "member.provisioned", `${inp.displayName} <${inp.userName}> as Member (SCIM)`, d.now()));
    // asked for as inactive while they are a member: the answer says active, because their access stands until the identity provider ends it
    const u: ScimUser = { id: userId, ...inp, active: inp.active || member, createdAt: d.now(), updatedAt: d.now(), tokenId: c.token.id, createdIdentity };
    const made = await d.ws.tx(a, d.now(), async (t) => {
      const was = await t.get<ScimUser>("scim-user", userId); if (was && !was.data.removedAt) return false;
      u.createdIdentity = createdIdentity || !!was?.data.createdIdentity;
      if (was) await t.update("scim-user", userId, u, was.version); else await t.insert("scim-user", userId, u); // again after a deletion
      await closeHeld(t, userId, "the identity provider created the user again");
      await t.audit("scim.user.created", `${inp.displayName} <${inp.userName}>${createdIdentity ? "; new account" : "; existing account linked"}${joined === "already" ? "; already a member, role kept" : joined === "inactive" ? (status === "Suspended" ? "; asked for as inactive, already a member, suspended in Selvara: membership kept" : member ? "; asked for as inactive, already a member: access kept until the identity provider deactivates them" : "; inactive, no membership") : `; membership ${joined} as Member`}`, "Access");
      return true;
    });
    if (!made) return scimRes(409, "A user with this userName already exists.", "uniqueness");
    if (joined === "added" || joined === "restored") {
      const company = (await d.dir.joinPolicy(a.tenantId)).company;
      await sendMail(d, inp.userName, { t: "scim-added", company, link: `${d.site.origin}/login`, newAccount: createdIdentity }, { tenantId: a.tenantId, actor: a.name, ip: a.ip });
    }
    return { status: 201, body: userResource(u, scimBase(d)) };
  });

  /** PUT and PATCH: names and externalId change the link; `active` deactivates (with the holds) or restores the membership. */
  const change = (patch: boolean) => scimRoute(async (d, r, c) => {
    const a = c.actor; const id = str(r.path[3], 60);
    const cur = await d.ws.tx(a, d.now(), async (t) => (await linkOf(t, id))?.data ?? null); if (!cur) return scimRes(404, "User not found.");
    const next = patch ? applyPatch(inputOf(cur), r.body) : userInput(r.body);
    if (next === "mutability" || (typeof next !== "string" && next.userName !== cur.userName)) return scimRes(400, "userName cannot change. An address change is made by Selvara support.", "mutability");
    if (typeof next === "string") return scimRes(400, next, patch ? "invalidSyntax" : "invalidValue");
    // the membership decides too, not only the link: an admin may have let the person back in, and "inactive" must not be answered while they have
    // access. Only when this call itself says inactive: a change of name for a link that is already inactive ends nothing.
    const asked = patch ? applyPatch({ ...inputOf(cur), active: true }, r.body) : next; const saysInactive = typeof asked !== "string" && !asked.active;
    if (saysInactive && (cur.active || isMember((await d.dir.membership(a.tenantId, id))?.status))) {
      const held = await deprovision(d, c, cur, "deactivate"); if (held) return held;
      const after = await d.ws.tx(a, d.now(), async (t) => (await linkOf(t, id))?.data ?? null);
      if (!after) return scimRes(404, "User not found.");
      return ok(userResource(await rename(d, a, after, next), scimBase(d)));
    }
    if (!cur.active && next.active) {
      const stands = await suspensionStands(d, a, id); if (stands) return scimRes(409, stands);
      const full = await seatRefusalAsCompany(d, a.tenantId, "member"); if (full) return noSeat(d, a, cur.userName, full); // gap G4: the plan's seats
      const out = await outsideRefusal(d, a.tenantId, cur.userName); if (out) return scimRes(409, out);
      const joined = await d.dir.provisionMember(a.tenantId, id, d.now(), audited(a, "member.provisioned", `${cur.displayName} <${cur.userName}> restored as Member (SCIM)`, d.now()));
      await d.ws.tx(a, d.now(), async (t) => {
        await closeHeld(t, id, "the identity provider reactivated the user");
        const rec = await linkOf(t, id); if (rec) await t.update("scim-user", id, { ...rec.data, active: true, updatedAt: t.now }, rec.version);
        await t.audit("scim.user.reactivated", `${cur.displayName} <${cur.userName}>; membership ${joined}`, "Access");
      });
      // phase S6: a person restored as Member gets their mapped groups' role back (loaded when used: scimGroups imports this module)
      const { syncRoles } = await import("./scimGroups");
      await syncRoles(d, a, [id], "idp", c.bulkHold, `reactivated by ${c.token.label}`);
    }
    const fresh = await d.ws.tx(a, d.now(), async (t) => (await linkOf(t, id))?.data ?? null); if (!fresh) return scimRes(404, "User not found.");
    return ok(userResource(await rename(d, a, fresh, next), scimBase(d)));
  });
  const remove = scimRoute(async (d, r, c) => {
    const cur = await d.ws.tx(c.actor, d.now(), async (t) => (await linkOf(t, str(r.path[3], 60)))?.data ?? null); if (!cur) return scimRes(404, "User not found.");
    const held = await deprovision(d, c, cur, "delete"); if (held) return held;
    return { status: 204 };
  });
  return {
    "GET scim/v2/ServiceProviderConfig": config, "GET scim/v2/ResourceTypes": types, "GET scim/v2/Schemas": schemas,
    "GET scim/v2/Users": list, "POST scim/v2/Users": create, "GET scim/v2/Users/:id": getOne, "PUT scim/v2/Users/:id": change(false), "PATCH scim/v2/Users/:id": change(true), "DELETE scim/v2/Users/:id": remove,
  };
}
/** The SCIM write routes: no cookie, so no origin check; JSON or application/scim+json; limited per token, not by the general limit. */
export const SCIM_WRITE_ROUTES = ["POST scim/v2/Users", "PUT scim/v2/Users/:id", "PATCH scim/v2/Users/:id", "DELETE scim/v2/Users/:id",
  /* phase S5 */ "POST scim/v2/Groups", "PUT scim/v2/Groups/:id", "PATCH scim/v2/Groups/:id", "DELETE scim/v2/Groups/:id"];
export const SCIM_READ_ROUTES = ["GET scim/v2/ServiceProviderConfig", "GET scim/v2/ResourceTypes", "GET scim/v2/Schemas", "GET scim/v2/Users", "GET scim/v2/Users/:id", "GET scim/v2/Groups", "GET scim/v2/Groups/:id"];

/** Updates the link's names (and the account's name, only when Selvara created that identity for this company alone). */
async function rename(d: Deps, a: Actor, cur: ScimUser, next: UserInput): Promise<ScimUser> {
  const same = cur.givenName === next.givenName && cur.familyName === next.familyName && cur.displayName === next.displayName && cur.externalId === next.externalId;
  if (same) return cur;
  const out = await d.ws.tx(a, d.now(), async (t) => {
    const rec = await linkOf(t, cur.id); if (!rec) return cur;
    const u: ScimUser = { ...rec.data, givenName: next.givenName, familyName: next.familyName, displayName: next.displayName, externalId: next.externalId, updatedAt: t.now };
    await t.update("scim-user", cur.id, u, rec.version);
    await t.audit("scim.user.updated", `${u.displayName} <${u.userName}>${cur.displayName !== u.displayName ? ` (was ${cur.displayName})` : ""}`, "Access");
    return u;
  });
  if (cur.createdIdentity && cur.displayName !== out.displayName) await d.store.updateProfile(cur.id, { person: out.displayName });
  return out;
}

/** Deactivates or removes a user, unless the change is refused (409: the company would keep too few admins) or held for a company admin
 *  (409, with the reason). Null: done. */
async function deprovision(d: Deps, c: ScimCtx, cur: ScimUser, action: "deactivate" | "delete"): Promise<Res | null> {
  const a = c.actor; const x0 = await d.dir.membership(a.tenantId, cur.id); // this person only
  const m = x0?.status === "Active" || x0?.status === "Suspended" ? x0 : undefined; // BP-028: a suspended person who left leaves too
  const admins = await d.dir.admins(a.tenantId, "");
  if (m && m.role === "admin" && m.status === "Active" && admins.length <= 2) {
    await d.ws.tx(a, d.now(), (t) => t.audit("scim.user.refused", `${action === "delete" ? "Removal" : "Deactivation"} of ${cur.displayName} <${cur.userName}>: the company would keep fewer than two admins`, "Access"));
    return scimRes(409, "Refused: this person is one of the company's last two admins. Add another admin in Selvara first.");
  }
  const privileged = !!m && isPrivilegedRole(m.role); // the Company Owner and the deputy are admins
  const to = m ? await pickTarget(d, a.tenantId, cur.id) : null;
  if (m && !to) return scimRes(409, "Refused: no other admin can receive this person's items.");
  let ended = false; let files: string[] = []; const had = m ? await leadsHeld(d, a.tenantId, cur.id) : []; const owner = await ownerNow(d, a.tenantId); const s = await setupOf(d, a);
  const res = await d.ws.tx(a, d.now(), async (t): Promise<Res | null> => {
    const n = await t.next(`scim-chg-${Math.floor(t.now / SCIM_WINDOW_MS)}`, 0);
    const why: ScimHeld["why"] | null = privileged ? "privileged" : n > c.bulkHold ? "bulk" : null;
    if (why) {
      const open = (await t.find<ScimHeld>("scim-held", {}, { limit: 500 })).find((x) => x.data.userId === cur.id && (x.data.action === "deactivate" || x.data.action === "delete")); // a held role or duty is another question
      if (!open) {
        const id = `H${await t.next("scim-held", 0)}`;
        await t.insert("scim-held", id, { id, userId: cur.id, userName: cur.userName, person: cur.displayName, action, why, at: t.now, tokenId: c.token.id, tokenLabel: c.token.label } satisfies ScimHeld);
        await t.audit("scim.user.held", `${action === "delete" ? "Removal" : "Deactivation"} of ${cur.displayName} <${cur.userName}> (${id}) held: ${why === "privileged" ? "a privileged person" : `more than ${c.bulkHold} changes in 10 minutes`}`, "Access");
        for (const x of admins) if (x !== cur.id) await t.notify(x, `The identity provider asked to ${action === "delete" ? "remove" : "deactivate"} ${cur.displayName}. Apply or discard it in Team & Rules, Provisioning.`, TEAM_SCIM);
      }
      return scimRes(409, why === "privileged" ? "Held: this person is privileged in Selvara. A company admin applies or discards the change in Team & Rules, Provisioning." : `Held: more than ${c.bulkHold} deactivations in 10 minutes. A company admin reviews them in Team & Rules, Provisioning.`);
    }
    files = await deactivateIn(d, t, { id: cur.id, person: cur.displayName, member: !!m }, action, to ?? { id: "", name: "System" }, "", s);
    ended = !!m; return null;
  });
  if (ended) { await endSessions(d, cur.id, a.tenantId, "Deprovisioned by the identity provider"); await afterLoss(d, a, { id: cur.id, name: cur.displayName }, "was removed by the identity provider", had, owner); await afterLeaving(d, a); }
  if (!res && action === "delete") await dropRequests(d, a, cur.id, "the identity provider deleted the person");
  await dropFiles(d, files);
  return res;
}
