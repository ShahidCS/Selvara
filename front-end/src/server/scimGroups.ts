/* Server-only. SSO phase S5: SCIM 2.0 Groups and group-to-role mapping (docs/architecture/SSO_SCIM_PLAN.md section 4.7, decision D3; lib/scim.ts;
   SOD_MATRIX section 37; CONTROLS AUTH-23). Draft for security review.
   - The identity provider creates, renames, changes the members of and deletes groups at /api/scim/v2/Groups (the same token, plan,
     `scim.enabled` and hourly limit as Users). Members are provisioned users of this company; others are ignored. A group is only a name until
     an admin maps it.
   - Mapping: the Company Owner or a delegated admin asks to map a group to a role (or to remove a mapping); a second admin approves (four-eyes
     kind "scim.mapping"). A group maps to Member, Risk Analyst or Process Owner directly, or to Company Admin or Billing admin through a
     person: those are never given by a group, but held for a company admin, who files the usual team request a second admin approves.
     External Auditor, Vendor Contact and Trust Center Visitor are never mapped.
   - Roles: for each provisioned, active member whose role is Member, Risk Analyst or Process Owner (and who is not the Company Owner or the
     deputy) and who is in at least one group mapped to one of those roles, the role is the highest of them; leaving every such group returns
     the person to Member once; a role an admin set for someone in no such group is not touched (owner decision, 2026-12-19). Recomputed for the people a group change or an approved
     mapping touches. Admins and Billing admins are never changed by groups (taking admin away stays in Team & Rules, with a second admin).
   - Duties (owner decision, 2026-12-19): a mapping may also give up to 5 extra duties. One that decides nothing is added at once;
     Compliance Lead, Risk Committee member, Internal Auditor and Privacy Officer are held per person for a company admin, who files the usual duty request a
     second admin approves; on the Regulated tier a toxic combination is never given (audited). Leaving every group that gives a duty takes
     it away; a duty an admin gave is never taken away by groups (`groupDuties` on the link records what groups gave).
   - More than `scim.bulkHold` changes in ten minutes (deactivations and role changes from the identity provider together) are held for a
     company admin. A mapping a second admin approved applies at once, and counts toward the window. Every change is audited. */
import { randomUUID } from "node:crypto";
import { effectiveAll, settingsEditor, SETTINGS_WHO } from "@/lib/governance";
import { ROLE_LABEL } from "@/lib/rules";
import { TEAM_SCIM, NO_OTHER_ADMIN } from "@/lib/requestPath";
import { canHoldDuties, DUTY_HELP, DUTY_LABEL, dutyChangeBlock, dutyNeedsSecondAdmin, EXTRA_DUTIES, isDuty, type Duty } from "@/lib/duties";
import { recordedForAll } from "@/lib/dutyEffect";
import {
  applyGroupPatch, dutyPlan, groupInput, listResponse, mappingBlock, mappingDutiesBlock, parseGroupFilter, rolesFromGroups, SCIM_GROUP, SCIM_GROUPS_MAX, SCIM_MAP_DIRECT,
  SCIM_MAP_REVIEWED, SCIM_PAGE_MAX, SCIM_WINDOW_MS, type GroupInput, type ScimUser,
} from "@/lib/scim";
import { SSO_PLAN_REFUSED } from "@/lib/ssoDomains";
import type { Res } from "./core";
import type { Deps } from "./types";
import { tellDuties, tellRoleChanged } from "./memberNotices";
import { billingAccountOf, ssoEntitled } from "./entitlement";
import { audited, linkOf, SCIM_MAPPING_KIND, scimBase, scimRes, scimRoute, type ScimCtx, type ScimHeld } from "./scim";
import { approversFor, assertApprovers, invalid, missing, modAllowed, ok, refuse, str, sweepApprovals, wsRoute, type WsHelpers } from "./ws/common";
import { afterLoss, leadsHeld } from "./ws/afterLoss";
import { pendingOf, registerFourEyes } from "./ws/foureyes";
import type { Actor, WsTx } from "./ws/store";

export interface ScimGroup { id: string; displayName: string; externalId: string | null; members: string[]; createdAt: number; updatedAt: number; tokenId: string }
/** An approved mapping of a group to a role (keyed by the group's id). */
export interface ScimMap { groupId: string; group: string; role: string; /** Extra duties (owner decision, 2026-12-19). */ duties?: string[]; requestedBy: string; approvedBy: string; at: number }

const iso = (ms: number) => new Date(ms).toISOString();
const label = (r: string) => ROLE_LABEL[r] ?? r;
/** A mapping in words: its role and duties ("Risk Analyst + Risk Committee member"; "no role change" when it gives duties only). */
const mapText = (role: string, duties: readonly string[] = []) => [role ? label(role) : duties.length ? "no role change" : "nothing", ...duties.map(dutyLabel)].join(" + ");
const groupsOf = async (t: WsTx) => (await t.find<ScimGroup>("scim-group", {}, { limit: SCIM_GROUPS_MAX + 1 })).map((x) => x.data);
/** A mapping that was taken away keeps its record, mapped to nothing: the id of a removed record can never be used again, and the group may be mapped again. */
const isMapped = (m: ScimMap) => !!m.role || !!m.duties?.length;
const mapOf = async (t: WsTx, groupId: string) => { const x = await t.get<ScimMap>("scim-map", groupId); return x && isMapped(x.data) ? x : null; };
const mapsOf = async (t: WsTx) => new Map((await t.find<ScimMap>("scim-map", {}, { limit: SCIM_GROUPS_MAX + 1 })).filter((x) => isMapped(x.data)).map((x) => [x.id, x.data]));
/** The ids among `ids` that are provisioned users of this company, with their display names. */
async function linkedOf(t: WsTx, ids: readonly string[]) { return new Map((await t.getMany<ScimUser>("scim-user", [...new Set(ids)])).filter((x) => !x.data.removedAt).map((x) => [x.id, x.data])); }

function groupResource(g: ScimGroup, base: string, names: Map<string, ScimUser> | null) {
  return {
    schemas: [SCIM_GROUP], id: g.id, displayName: g.displayName, ...(g.externalId ? { externalId: g.externalId } : {}),
    ...(names ? { members: g.members.map((id) => ({ value: id, display: names.get(id)?.displayName ?? id, $ref: `${base}/Users/${id}` })) } : {}),
    meta: { resourceType: "Group", created: iso(g.createdAt), lastModified: iso(g.updatedAt), location: `${base}/Groups/${g.id}` },
  };
}

/* ---------------- roles from groups ---------------- */
/** Recomputes the role of these people from their mapped groups (see the header). `idp`: a change the identity provider sent, held over the
 *  burst limit; `mapping`: a mapping a second admin approved, applied at once. Directory reads and writes stay outside the unit of work. */
export async function syncRoles(d: Deps, a: Actor, userIds: readonly string[], mode: "idp" | "mapping", bulkHold: number, why: string): Promise<{ changed: number; held: number }> {
  if (!userIds.length) return { changed: 0, held: 0 };
  const ms = await d.dir.members(a.tenantId, "", "Active"); const byId = new Map(ms.map((m) => [m.userId, m]));
  const admins = ms.filter((m) => m.role === "admin").map((m) => m.userId);
  const tier = (await d.dir.governanceOf(a.tenantId, "")).platform.tier; const now = d.now();
  /** People with a duty request already waiting in Team & Rules › Requests (one at a time per member). */
  const dutyAsked = new Set((await d.dir.approvals(a.tenantId, "")).filter((x) => x.kind === "team-duty" && x.status === "Pending" && x.expiresAt > now).map((x) => x.subject));
  const apply = await d.ws.tx(a, d.now(), async (t) => {
    const groups = await groupsOf(t); const maps = await mapsOf(t);
    const recs = new Map((await t.getMany<ScimUser>("scim-user", [...new Set(userIds.filter((u) => byId.has(u)))])).filter((x) => !x.data.removedAt).map((x) => [x.id, x]));
    const links = new Map([...recs].map(([k, v]) => [k, v.data]));
    const held = await t.find<ScimHeld>("scim-held", {}, { limit: 1000 });
    const out: { userId: string; person: string; from: string; to: string }[] = []; let heldN = 0;
    const duties: { userId: string; person: string; from: string[]; to: string[]; added: Duty[]; removed: Duty[]; managed: string[] }[] = [];
    const dropped: { userId: string; managed: string[] }[] = [];
    for (const u of new Set(userIds)) {
      const m = byId.get(u); const link = links.get(u); if (!m || !link || !link.active) continue;
      const mapped = groups.filter((g) => g.members.includes(u)).map((g) => maps.get(g.id)?.role).filter((r): r is string => !!r);
      const { direct, reviewed } = rolesFromGroups(mapped);
      // decision of 2026-12-19: groups set the role only of people in at least one group mapped to a direct role. Someone a group gave a role
      // to who then leaves every such group goes back to Member, once; a role an admin set for someone in no such group is left alone.
      const inDirect = mapped.some((r) => (SCIM_MAP_DIRECT as readonly string[]).includes(r));
      const rec = recs.get(u)!;
      if (inDirect !== !!link.groupRole) await t.update("scim-user", u, { ...rec.data, groupRole: inDirect }, rec.version);
      // a reviewed role a group asks for: held for a company admin (once per person and role); withdrawn when no group asks for it any more
      for (const x of held.filter((h) => h.data.userId === u && h.data.action === "grant" && h.data.to !== reviewed)) {
        await t.remove("scim-held", x.id, x.version); await t.audit("scim.held.superseded", `${label(x.data.to ?? "")} for ${link.displayName} <${link.userName}> (${x.id}): no mapped group asks for it now`, "Access");
      }
      if (reviewed && m.role !== reviewed && !held.some((h) => h.data.userId === u && h.data.action === "grant" && h.data.to === reviewed)) {
        const id = `H${await t.next("scim-held", 0)}`;
        await t.insert("scim-held", id, { id, userId: u, userName: link.userName, person: link.displayName, action: "grant", why: "mapping", at: t.now, tokenId: "", tokenLabel: why, to: reviewed } satisfies ScimHeld);
        await t.audit("scim.role.grant_held", `${label(reviewed)} for ${link.displayName} <${link.userName}> (${id}): a mapped group asks for it; a company admin decides (${why})`, "Access");
        for (const x of admins) if (x !== u) await t.notify(x, `A mapped group asks for ${label(reviewed)} for ${link.displayName}. Decide it in Team & Rules, Provisioning.`, TEAM_SCIM);
      }
      // the direct role, only for people whose role groups manage
      let role = m.role;
      const manages = (inDirect || !!link.groupRole) && !m.designation && (SCIM_MAP_DIRECT as readonly string[]).includes(m.role) && m.role !== direct;
      if (manages) {
        const n = await t.next(`scim-chg-${Math.floor(t.now / SCIM_WINDOW_MS)}`, 0);
        if (mode === "idp" && n > bulkHold) {
          for (const x of held.filter((h) => h.data.userId === u && h.data.action === "role")) await t.remove("scim-held", x.id, x.version); // the newest wish replaces an older one
          const id = `H${await t.next("scim-held", 0)}`;
          await t.insert("scim-held", id, { id, userId: u, userName: link.userName, person: link.displayName, action: "role", why: "bulk", at: t.now, tokenId: "", tokenLabel: why, from: m.role, to: direct } satisfies ScimHeld);
          await t.audit("scim.user.held", `${link.displayName} <${link.userName}>: ${label(m.role)} → ${label(direct)} (${id}) held: more than ${bulkHold} changes in 10 minutes`, "Access");
          heldN += 1;
        } else { out.push({ userId: u, person: link.displayName, from: m.role, to: direct }); role = direct; }
      }
      // duties (owner decision, 2026-12-19): only for roles that hold duties; never toxic on the Regulated tier; the deciding ones held
      const want = groups.filter((g) => g.members.includes(u)).flatMap((g) => maps.get(g.id)?.duties ?? []);
      const stored = m.duties ?? []; const managed = link.groupDuties ?? [];
      if (!want.length && !managed.length && !held.some((h) => h.data.userId === u && h.data.action === "duty")) continue;
      const plan = canHoldDuties(role) ? dutyPlan(want, stored, managed) : { add: [], ask: [], remove: [] };
      const next = stored.filter((x) => !plan.remove.includes(x as Duty)); const added: Duty[] = [];
      for (const x of plan.add) {
        const block = dutyChangeBlock({ self: false, role, duty: x, on: true, stored: next, tier, pending: false });
        if (block) { await t.audit("scim.duty.refused", `${DUTY_LABEL[x]} for ${link.displayName} <${link.userName}>: ${block} (${why})`, "Access"); continue; }
        next.push(x); added.push(x);
      }
      const asks: Duty[] = [];
      for (const x of plan.ask) {
        const block = dutyChangeBlock({ self: false, role, duty: x, on: true, stored: next, tier, pending: false });
        if (block) { await t.audit("scim.duty.refused", `${DUTY_LABEL[x]} for ${link.displayName} <${link.userName}>: ${block} (${why})`, "Access"); continue; }
        asks.push(x);
      }
      for (const x of held.filter((h) => h.data.userId === u && h.data.action === "duty" && !asks.includes(h.data.to as Duty))) {
        await t.remove("scim-held", x.id, x.version); await t.audit("scim.held.superseded", `${dutyLabel(x.data.to)} for ${link.displayName} <${link.userName}> (${x.id}): no mapped group asks for it now`, "Access");
      }
      for (const x of asks) {
        if (held.some((h) => h.data.userId === u && h.data.action === "duty" && h.data.to === x) || dutyAsked.has(u)) continue;
        const id = `H${await t.next("scim-held", 0)}`;
        await t.insert("scim-held", id, { id, userId: u, userName: link.userName, person: link.displayName, action: "duty", why: "mapping", at: t.now, tokenId: "", tokenLabel: why, to: x } satisfies ScimHeld);
        await t.audit("scim.duty.held", `${DUTY_LABEL[x]} for ${link.displayName} <${link.userName}> (${id}): a mapped group asks for it; a company admin decides (${why})`, "Access");
        for (const y of admins) if (y !== u) await t.notify(y, `A mapped group asks for the ${DUTY_LABEL[x]} duty for ${link.displayName}. Decide it in Team & Rules, Provisioning.`, TEAM_SCIM);
      }
      if (added.length || plan.remove.length) duties.push({ userId: u, person: link.displayName, from: stored, to: next, added, removed: plan.remove, managed: [...managed.filter((x) => want.includes(x) && !plan.remove.includes(x as Duty)), ...added] });
      else if (managed.some((x) => !want.includes(x))) dropped.push({ userId: u, managed: managed.filter((x) => want.includes(x)) });
    }
    return { out, heldN, duties, dropped };
  });
  let changed = 0;
  for (const x of apply.out) {
    const had = await leadsHeld(d, a.tenantId, x.userId);
    if (await d.dir.setRole(a.tenantId, "", x.userId, x.from, x.to, d.now(), audited(a, "member.role.changed", `${x.person}: ${x.from} → ${x.to} (SCIM groups; ${why})`, d.now()))) { changed += 1; await tellRoleChanged(d, a.tenantId, x); await afterLoss(d, a, { id: x.userId, name: x.person, admin: x.from === "admin" }, "has another role now", had); }
  }
  // duties: written outside the unit of work; what groups manage is recorded only once the write held (a lost race retries at the next sync)
  const done: { userId: string; managed: string[] }[] = [...apply.dropped];
  for (const x of apply.duties) {
    const text = [...x.added.map((y) => `+${DUTY_LABEL[y]}`), ...x.removed.map((y) => `-${DUTY_LABEL[y]}`)].join(", "); const had = await leadsHeld(d, a.tenantId, x.userId);
    if (await d.dir.setDuties(a.tenantId, "", x.userId, x.from, x.to, d.now(), audited(a, x.added.length ? "member.duty.granted" : "member.duty.removed", `${x.person}: ${text} (SCIM groups; ${why})`, d.now()))) {
      done.push({ userId: x.userId, managed: x.managed }); changed += 1; await tellDuties(d, a.tenantId, x);
      await afterLoss(d, a, { id: x.userId, name: x.person, admin: false }, "has other duties now", had);
    }
  }
  if (done.length) await d.ws.tx(a, d.now(), async (t) => {
    for (const x of done) { const rec = await linkOf(t, x.userId); if (rec) await t.update("scim-user", x.userId, { ...rec.data, groupDuties: x.managed }, rec.version); }
  });
  return { changed, held: apply.heldN };
}
/** BP-028: groups changed while a member was suspended are applied when they are resumed (syncRoles reads active members only), so a role the
 *  identity provider took away meanwhile does not come back. Nothing to do for someone the identity provider does not manage. */
export async function syncAfterResume(d: Deps, tenantId: string, ip: string, userId: string, by: string): Promise<void> {
  const a: Actor = { id: "", name: "SCIM group mapping (after a suspension)", role: "system", tenantId, ip };
  if (await d.ws.tx(a, d.now(), (t) => linkOf(t, userId))) await syncRoles(d, a, [userId], "mapping", 0, `resumed by ${by}`);
}
const dutyLabel = (x: unknown) => (isDuty(x) ? DUTY_LABEL[x] : String(x ?? ""));

/* ---------------- mappings (Team & Rules › Provisioning) ---------------- */
registerFourEyes(SCIM_MAPPING_KIND, { mod: "team", apply: async (d, t, ap, by) => {
  const groupId = String(ap.payload.groupId); const role = String(ap.payload.role ?? ""); const duties = Array.isArray(ap.payload.duties) ? ap.payload.duties.map(String) : [];
  const g = (await t.get<ScimGroup>("scim-group", groupId)) ?? missing("Group"); const cur = await mapOf(t, groupId);
  const rec = await t.get<ScimMap>("scim-map", groupId); // read with one taken away: its record is used again
  const m: ScimMap = { groupId, group: g!.data.displayName, role, duties, requestedBy: ap.requestedByName, approvedBy: by, at: t.now };
  if (rec) await t.update("scim-map", groupId, m, rec.version); else if (isMapped(m)) await t.insert("scim-map", groupId, m);
  await t.audit("scim.mapping.changed", `Group "${g!.data.displayName}": ${cur ? mapText(cur.data.role, cur.data.duties) : "not mapped"} → ${role || duties.length ? mapText(role, duties) : "not mapped"} (approved by ${by}; requested by ${ap.requestedByName}; ${g!.data.members.length} member(s))`, "Access");
  const sys: Actor = { id: "", name: `SCIM group mapping (approved by ${by})`, role: "system", tenantId: t.actor.tenantId, ip: t.actor.ip };
  const members = [...g!.data.members];
  return async () => { await syncRoles(d, sys, members, "mapping", 0, `mapping of "${g!.data.displayName}" approved by ${by}`); };
} });

export function scimGroupAdminRoutes(h: WsHelpers) {
  const route = (fn: Parameters<typeof wsRoute>[2]) => wsRoute(h, "team", async (d, r, c) => { refuse(c.actor.role === "admin" ? null : "Only a company admin can manage provisioning."); return fn(d, r, c); });
  const editor = async (d: Deps, a: Actor) => {
    const { company: gov } = await d.dir.governanceOf(a.tenantId, a.id); const owner = (await d.dir.designations(a.tenantId, a.id)).owner;
    return settingsEditor({ isAdmin: true, isOwner: owner === a.id, delegated: gov.delegates.includes(a.id) });
  };
  const data = route(async (d, _r, c) => {
    const entitled = ssoEntitled(await billingAccountOf(d, { tenantId: c.actor.tenantId, id: c.actor.id })); const canEdit = entitled && (await editor(d, c.actor));
    const g = await d.dir.governanceOf(c.actor.tenantId, c.actor.id); const tier = g.platform.tier;
    const idle = recordedForAll({ tier, settings: effectiveAll(g.platform, g.company), opens: modAllowed });
    return ok(await d.ws.tx(c.actor, d.now(), async (t) => {
      await sweepApprovals(t, [SCIM_MAPPING_KIND]);
      const pend = await pendingOf(t, [SCIM_MAPPING_KIND]); const maps = await mapsOf(t);
      return {
        entitled, canEdit, tier, roles: [...SCIM_MAP_DIRECT, ...SCIM_MAP_REVIEWED].map((r) => ({ id: r, label: label(r), reviewed: (SCIM_MAP_REVIEWED as readonly string[]).includes(r) })),
        duties: EXTRA_DUTIES.map((x) => ({ id: x, label: DUTY_LABEL[x], help: DUTY_HELP[x], reviewed: dutyNeedsSecondAdmin(x), ...(idle.includes(x) ? { recordedOnly: true } : {}) })),
        groups: (entitled ? await groupsOf(t) : []).sort((x, y) => x.displayName.localeCompare(y.displayName)).map((g) => {
          const p = pend.find((x) => x.subject === g.id);
          const mp = maps.get(g.id);
          return { id: g.id, displayName: g.displayName, members: g.members.length, role: mp ? mp.role || null : null, duties: mp?.duties ?? [], approvedBy: mp?.approvedBy ?? null,
            approvalId: p?.id, pendingRole: p ? String(p.payload.role ?? "") : undefined, pendingDuties: p && Array.isArray(p.payload.duties) ? p.payload.duties.map(String) : undefined };
        }),
      };
    }));
  });
  /** Asks to map a group to a role ("" removes the mapping); a second admin approves it. */
  const requestMapping = route(async (d, r, c) => {
    if (!ssoEntitled(await billingAccountOf(d, { tenantId: c.actor.tenantId, id: c.actor.id }))) refuse(SSO_PLAN_REFUSED);
    if (!(await editor(d, c.actor))) refuse(SETTINGS_WHO);
    const role = str(r.body.role, 20); const bad = mappingBlock(role); if (bad) invalid(bad);
    const duties = Array.isArray(r.body.duties) ? r.body.duties.slice(0, 20).map((x) => str(x, 40)) : [];
    const tier = (await d.dir.governanceOf(c.actor.tenantId, c.actor.id)).platform.tier;
    const badDuty = mappingDutiesBlock(role, duties, tier); if (badDuty) invalid(badDuty);
    const able = await approversFor(d, c.actor, "team", { kind: SCIM_MAPPING_KIND, approverRoles: ["admin"] }); // read before the unit of work (connGuard.ts)
    return d.ws.tx(c.actor, d.now(), async (t) => {
      const g = (await t.get<ScimGroup>("scim-group", str(r.path[2], 60))) ?? missing("Group"); const cur = await mapOf(t, g!.id);
      const same = (cur?.data.role ?? "") === role && [...(cur?.data.duties ?? [])].sort().join() === [...duties].sort().join();
      if (same) invalid(role || duties.length ? `This group already maps to ${mapText(role, duties)}.` : "This group is not mapped.");
      if ((await pendingOf(t, [SCIM_MAPPING_KIND])).some((x) => x.subject === g!.id)) invalid("A change to this group's mapping is already waiting for approval.");
      assertApprovers(c.actor, able, { kind: SCIM_MAPPING_KIND, forbid: [], needs: 1, none: NO_OTHER_ADMIN });
      const title = role || duties.length ? `Map group "${g!.data.displayName.slice(0, 80)}" to ${mapText(role, duties)}` : `Remove the mapping of group "${g!.data.displayName.slice(0, 80)}"`;
      await t.request({ kind: SCIM_MAPPING_KIND, title, subject: g!.id, payload: { groupId: g!.id, role, duties }, needs: 1, approverRoles: ["admin"], forbid: [], ttlMs: 24 * 3600_000 });
      const reviewed = [...((SCIM_MAP_REVIEWED as readonly string[]).includes(role) ? [label(role)] : []), ...duties.filter((x) => isDuty(x) && dutyNeedsSecondAdmin(x)).map(dutyLabel)];
      await t.audit("scim.mapping.requested", `${title} (${g!.data.members.length} member(s))${reviewed.length ? `; each member's ${reviewed.join(" and ")} still needs its own team request` : ""}`, "Access");
      return ok({ pending: true });
    });
  });
  return { "GET ws/data/scim-groups": data, "POST ws/scim-groups/:id/mapping": requestMapping };
}

/* ---------------- the SCIM protocol: /api/scim/v2/Groups ---------------- */
/** Keeps only provisioned users of this company. */
async function cleanMembers(t: WsTx, g: GroupInput) { const links = await linkedOf(t, g.members); return { ...g, members: g.members.filter((x) => links.has(x)) }; }
/** After a group changed: people whose role may change (members before and after) when the group is mapped. */
async function afterChange(d: Deps, c: ScimCtx, mapped: boolean, before: readonly string[], after: readonly string[], why: string) {
  if (!mapped) return;
  await syncRoles(d, c.actor, [...new Set([...before, ...after])], "idp", c.bulkHold, why);
}

export function scimGroupRoutes() {
  const list = scimRoute(async (d, r, c) => {
    const f = parseGroupFilter(r.query?.filter?.[0]); if (f === "invalid") return scimRes(400, "Selvara answers filters of the form displayName eq \"...\" or externalId eq \"...\".", "invalidFilter");
    const start = Math.max(1, Math.floor(Number(r.query?.startIndex?.[0] ?? 1)) || 1); const count = Math.min(SCIM_PAGE_MAX, Math.max(0, Math.floor(Number(r.query?.count?.[0] ?? SCIM_PAGE_MAX)) || 0));
    const bare = /(^|,)\s*members\s*(,|$)/i.test(r.query?.excludedAttributes?.[0] ?? "");
    return d.ws.tx(c.actor, d.now(), async (t) => {
      const all = (await groupsOf(t)).filter((g) => !f || (f.attr === "displayName" ? g.displayName.toLowerCase() === f.value.toLowerCase() : g.externalId === f.value)).sort((x, y) => x.createdAt - y.createdAt || x.id.localeCompare(y.id));
      const page = all.slice(start - 1, start - 1 + count);
      const names = bare ? null : await linkedOf(t, page.flatMap((g) => g.members));
      return ok(listResponse(page.map((g) => groupResource(g, scimBase(d), names)), all.length, start));
    });
  });
  const getOne = scimRoute(async (d, r, c) => d.ws.tx(c.actor, d.now(), async (t) => {
    const g = (await t.get<ScimGroup>("scim-group", str(r.path[3], 60)))?.data; if (!g) return scimRes(404, "Group not found.");
    const bare = /(^|,)\s*members\s*(,|$)/i.test(r.query?.excludedAttributes?.[0] ?? "");
    return ok(groupResource(g, scimBase(d), bare ? null : await linkedOf(t, g.members)));
  }));
  const create = scimRoute(async (d, r, c) => {
    const inp = groupInput(r.body); if (typeof inp === "string") return scimRes(400, inp, "invalidValue");
    const made = await d.ws.tx(c.actor, d.now(), async (t): Promise<Res | ScimGroup> => {
      const all = await groupsOf(t);
      if (all.some((g) => g.displayName.toLowerCase() === inp.displayName.toLowerCase())) return scimRes(409, "A group with this displayName already exists.", "uniqueness");
      if (all.length >= SCIM_GROUPS_MAX) return scimRes(400, `A company has at most ${SCIM_GROUPS_MAX} groups.`, "invalidValue");
      const clean = await cleanMembers(t, inp);
      const g: ScimGroup = { id: randomUUID(), ...clean, createdAt: t.now, updatedAt: t.now, tokenId: c.token.id };
      await t.insert("scim-group", g.id, g);
      await t.audit("scim.group.created", `"${g.displayName}" (${g.members.length} member(s)${inp.members.length > g.members.length ? `; ${inp.members.length - g.members.length} not provisioned, ignored` : ""}); not mapped`, "Access");
      return g;
    });
    if ("status" in made) return made;
    const names = await d.ws.tx(c.actor, d.now(), (t) => linkedOf(t, made.members));
    return { status: 201, body: groupResource(made, scimBase(d), names) };
  });
  /** PUT and PATCH: the new name, externalId and members; then the roles of the people it touched, if the group is mapped. */
  const change = (patch: boolean) => scimRoute(async (d, r, c) => {
    const id = str(r.path[3], 60);
    const res = await d.ws.tx(c.actor, d.now(), async (t): Promise<Res | { g: ScimGroup; before: string[]; mapped: boolean }> => {
      const rec = await t.get<ScimGroup>("scim-group", id); if (!rec) return scimRes(404, "Group not found.");
      const cur = rec.data; const base: GroupInput = { displayName: cur.displayName, externalId: cur.externalId, members: cur.members };
      const next = patch ? applyGroupPatch(base, r.body) : groupInput(r.body);
      if (typeof next === "string") return scimRes(400, next, patch ? "invalidSyntax" : "invalidValue");
      if (next.displayName.toLowerCase() !== cur.displayName.toLowerCase() && (await groupsOf(t)).some((g) => g.id !== id && g.displayName.toLowerCase() === next.displayName.toLowerCase())) return scimRes(409, "A group with this displayName already exists.", "uniqueness");
      const clean = await cleanMembers(t, next);
      const g: ScimGroup = { ...cur, ...clean, updatedAt: t.now };
      await t.update("scim-group", id, g, rec.version);
      const map = await mapOf(t, id);
      if (map && map.data.group !== g.displayName) await t.update("scim-map", id, { ...map.data, group: g.displayName }, map.version);
      const added = g.members.filter((x) => !cur.members.includes(x)).length; const removed = cur.members.filter((x) => !g.members.includes(x)).length;
      await t.audit("scim.group.updated", `"${g.displayName}"${cur.displayName !== g.displayName ? ` (was "${cur.displayName}")` : ""}: ${added} added, ${removed} removed, ${g.members.length} member(s)${map ? `; mapped to ${mapText(map.data.role, map.data.duties)}` : ""}`, "Access");
      return { g, before: cur.members, mapped: !!map };
    });
    if ("status" in res) return res;
    await afterChange(d, c, res.mapped, res.before, res.g.members, `group "${res.g.displayName}" changed by ${c.actor.name}`);
    const names = await d.ws.tx(c.actor, d.now(), (t) => linkedOf(t, res.g.members));
    return ok(groupResource(res.g, scimBase(d), names));
  });
  /** Deleting a group removes its mapping too; its members' roles are recomputed without it. */
  const remove = scimRoute(async (d, r, c) => {
    const res = await d.ws.tx(c.actor, d.now(), async (t): Promise<Res | { g: ScimGroup; mapped: boolean }> => {
      const rec = await t.get<ScimGroup>("scim-group", str(r.path[3], 60)); if (!rec) return scimRes(404, "Group not found.");
      await t.remove("scim-group", rec.id, rec.version);
      const old = await t.get<ScimMap>("scim-map", rec.id); if (old) await t.remove("scim-map", rec.id, old.version); const map = old && isMapped(old.data) ? old : null;
      for (const p of (await pendingOf(t, [SCIM_MAPPING_KIND])).filter((x) => x.subject === rec.id)) { await t.setApproval(p.id, "Withdrawn"); await t.audit(`approval.${SCIM_MAPPING_KIND}.withdrawn`, `${p.title} (${p.id}); the identity provider deleted the group`, "Approval"); }
      await t.audit("scim.group.deleted", `"${rec.data.displayName}" (${rec.data.members.length} member(s))${map ? `; its mapping to ${mapText(map.data.role, map.data.duties)} removed with it` : ""}`, "Access");
      return { g: rec.data, mapped: !!map };
    });
    if ("status" in res) return res;
    await afterChange(d, c, res.mapped, res.g.members, [], `group "${res.g.displayName}" deleted by ${c.actor.name}`);
    return { status: 204 };
  });
  return { "GET scim/v2/Groups": list, "POST scim/v2/Groups": create, "GET scim/v2/Groups/:id": getOne, "PUT scim/v2/Groups/:id": change(false), "PATCH scim/v2/Groups/:id": change(true), "DELETE scim/v2/Groups/:id": remove };
}
/** Group bodies can be large (up to SCIM_GROUP_MEMBERS_MAX members): pages/api reads up to this many bytes for them. */
export const SCIM_GROUP_JSON_MAX = 512 * 1024;
export const isScimGroupWrite = (method: string | undefined, p: readonly string[]) => (method === "POST" || method === "PUT" || method === "PATCH") && p[0] === "scim" && p[1] === "v2" && p[2] === "Groups" && p.length <= 4;
