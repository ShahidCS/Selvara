/* Server-only. What every workspace module's routes share: which company roles may open which module (the same table the browser uses,
   data/roles.json), the acting person from the session, turning refusals into answers, and the company's members for owner pickers. */
import { recordIdIn } from "@/lib/recordPath";
import { scalarText } from "@/server/text";
import { fewApproversText, validTimeZone } from "@/lib/rulesWs";
import { approvalBlock, isAssisted } from "@/lib/rules";
import { PLATFORM_STAFF } from "@/lib/assistedReset";
import { dutyReads, NO_COMPLIANCE_LEAD, NO_VENDOR_LEAD, deciderBase, decidesByDuty, dutiesOf, isNoRole, isProgrammeKind, leadsProgramme, sitsOnCommittee } from "@/lib/duties";
import { effectiveAll, type SettingValue, type Tier } from "@/lib/governance";
import roles from "@/data/roles.json";
import { REAUTH_MS } from "@/lib/accountSecurity";
import type { Ctx, Req, Res } from "../core";
import type { Deps } from "../types";
import type { ApprovalRow, MemberRow } from "../directory";
import { WsConflict, WsRefused, type Actor, type Rec, type WsTx } from "./store";
import type { Where } from "./fields";
import { OWN_EXPIRY, requestExpiredText, requestHome, requestPath } from "@/lib/requestPath";
import { approvalRecord } from "./structured";

type H = (d: Deps, r: Req) => Promise<Res>;
export type WsHandler = (d: Deps, r: Req, c: Ctx & { actor: Actor }) => Promise<Res>;
export interface WsHelpers { signed: (h: (d: Deps, r: Req, c: Ctx) => Promise<Res>) => H; /** WS3: the route table's own lookup (core.ts match), for a bulk action that runs the single-record route and an export built from a list route. */ route?: (method: string, path: string[]) => [string, H] | null }

const MODS = (roles as unknown as { ROLE_MODS: Record<string, { ws?: string[] | "*" }> }).ROLE_MODS;
/** Whether a company role may open a workspace module (deny by default; platform staff never). */
/** Who a person counts as when deciding this request (lib/duties.ts deciderBase): their role, or what their duties make them on this tier. */
export const baseOf = (a: Actor, x: { kind: string; approverRoles: string[] }) => deciderBase(a.role, a.duties ?? [], a.tier ?? "standard", x.kind, x.approverRoles);
export const modAllowed = (role: string, mod: string): boolean => { const m = MODS[role]?.ws; return m === "*" || (Array.isArray(m) && m.includes(mod)); };
/** A module this person reads only by the Internal Auditor duty in force (`a.duties` holds effective duties only): their role does not open it,
 *  and they change nothing there (SOD_MATRIX section 25). */
export const readsByDuty = (a: Pick<Actor, "role" | "duties">, mod: string): boolean => dutyReads((m) => modAllowed(a.role, m), a.duties ?? [], mod);
/** Whether this person reads the module's records at all, by their role or by that duty: the one test for what a read may show them. */
export const readsModule = (a: Pick<Actor, "role" | "duties">, mod: string): boolean => modAllowed(a.role, mod) || readsByDuty(a, mod);

/* BP-003: one rule for who may decide a four-eyes request, for the decision and for the check made when it is submitted. */
type Asked = { kind: string; approverRoles: string[] };
/** Whether this person may open the request to decide it: their role opens its module, or their duty decides it (lib/duties.ts decidesByDuty). */
export const opensRequest = (a: Actor, mod: string, x: Asked): boolean => modAllowed(a.role, mod) || decidesByDuty(a.role, a.duties ?? [], a.tier ?? "standard", x.kind, x.approverRoles);
/** The role a kind's own checks read when this person decides it: what baseOf makes them, or their stored role when the tier or their audit duty took the right
 *  away (approvalBlock then says so). */
export const decidingRole = (a: Actor, x: Asked): string => { const b = baseOf(a, x); return isNoRole(b) ? a.role : b; };
/** The active members, other than the person asking, who could decide such a request now. `rows`: read before the unit of work (connGuard.ts). */
export const approversAmong = (rows: readonly MemberRow[], me: Actor, mod: string, x: Asked): Member[] => rows.filter((m) => {
  const a = { ...me, role: m.role, duties: dutiesOf(m.role, m.duties ?? [], me.tier ?? "standard").effective };
  return m.userId !== me.id && m.status === "Active" && opensRequest(a, mod, x) && x.approverRoles.includes(baseOf(a, x));
}).map(asMember);
export const approversFor = async (d: Deps, me: Actor, mod: string, x: Asked): Promise<Member[]> => approversAmong(await d.dir.members(me.tenantId, me.id, "Active"), me, mod, x);
/** What a submission is told when nobody could decide it: `standard` (the kind's own words), or on the Regulated plan that a Compliance Lead is needed. */
export const noApproverText = (me: Actor, kind: string, standard: string): string => (me.tier === "regulated" && isProgrammeKind(kind) ? (kind.startsWith("vendor.") ? NO_VENDOR_LEAD : NO_COMPLIANCE_LEAD) : standard);

/** Refuses a request that could never be approved: fewer of `eligible` (approversFor, by the decision's own rule: active members other than the
 *  person asking) are left without the request's `forbid` list than the approvals it needs. */
export function assertApprovers(me: Actor, eligible: readonly Member[], x: { kind: string; forbid: readonly string[]; needs: number; none: string }): void {
  const left = eligible.filter((m) => !x.forbid.includes(m.id)).length; if (left >= x.needs) return;
  invalid(left ? fewApproversText(x.needs, left, me.tier === "regulated" && isProgrammeKind(x.kind)) : noApproverText(me, x.kind, x.none));
}

export const ok = (body?: unknown): Res => ({ status: body === undefined ? 204 : 200, body });
export const err = (status: number, error: string): Res => ({ status, body: { error } });
export const str = (v: unknown, max = 300) => scalarText(v).slice(0, max);
export const txt = (v: unknown, max = 500) => str(v, max * 2).trim().slice(0, max);

const afterCommit: ((d: Deps, a: Actor) => Promise<void>)[] = [];
/** Runs after a route's changes committed, with what was audited (outgoing webhooks, server/ws/webhooks.ts; Trust Center update emails,
 *  server/trustpublic.ts; delegation expiry notices, server/ws/delegation.ts). Each listener once per module load, each with its own copy of
 *  the committed entries. */
export const onCommitted = (fn: (d: Deps, a: Actor) => Promise<void>) => { if (!afterCommit.includes(fn)) afterCommit.push(fn); };
/** A workspace route: a member of the session's company whose role may open `mod`. Refusals from rules and stale copies become answers. */
/** EDGE-18: the version the person loaded of the record named in the path (lib/recordPath.ts), if the screen sent it. */
const expectedVersion = (r: Req): Actor["expect"] => {
  const v = Number(r.headers["x-record-version"]); const id = recordIdIn(r.path);
  return r.method !== "GET" && id && Number.isSafeInteger(v) && v > 0 ? { id, version: v } : undefined;
};
export function wsRoute(h: WsHelpers, mod: string | null, fn: WsHandler, opts: { /** BP-003: decides a programme request, so a Compliance Lead on the Regulated plan reaches it whatever their role opens */ decides?: boolean;
  /** decides a Risk Committee request, so a member who holds that duty reaches it whatever their role opens */ committee?: boolean } = {}): H {
  return h.signed(async (d, r, c) => {
    if (c.a.platform || !c.a.company) return err(403, "Not permitted.");
    // duties (0037): read before any unit of work (connGuard.ts); a member who left meanwhile has none
    const f = await d.dir.dutyFacts(c.a.company.id, c.p.id); const tier: Tier = f?.tier === "regulated" ? "regulated" : "standard";
    const duties = f ? dutiesOf(c.a.role, f.duties, tier).effective : [];
    // an Internal Auditor reads the programme modules their role does not open, and changes nothing there (SOD_MATRIX section 25)
    const leads = (!!opts.decides && leadsProgramme(duties, tier)) || (!!opts.committee && sitsOnCommittee(duties)); // the route still applies the request's own rules (approvalBlock)
    const readOnly = !leads && !!mod && readsByDuty({ role: c.a.role, duties }, mod);
    if (mod && !modAllowed(c.a.role, mod) && !readOnly && !leads) return err(403, "Not permitted.");
    if (readOnly && r.method !== "GET") return err(403, "Internal Auditors read this module and change nothing in it.");
    const actor: Actor = { id: c.p.id, name: c.p.person, role: c.a.role, tenantId: c.a.company.id, ip: r.ip, duties, tier, ...(readOnly ? { readOnly } : {}), tz: validTimeZone(r.headers["x-time-zone"]), expect: expectedVersion(r), committed: [], ...(r.capped ? { capped: r.capped } : {}) };
    try {
      const out = await fn(d, r, { ...c, actor });
      // never fails the change itself; each listener gets its own copy of the entries, so none depends on the order listeners were registered in
      const done = actor.committed ?? [];
      if (done.length) for (const fn of afterCommit) await fn(d, { ...actor, committed: [...done] }).catch(() => undefined);
      return out;
    }
    catch (e) {
      if (e instanceof WsRefused) return e.answer ?? err(e.status, e.message);
      if (e instanceof WsConflict) return err(409, e.message);
      throw e;
    }
  });
}
/** Throws the first rule refusal (the same text the browser shows on the disabled button). */
export function refuse(...reasons: (string | null | undefined)[]): void { const m = reasons.find((x) => !!x); if (m) throw new WsRefused(m); }
export const invalid = (m: string): never => { throw new WsRefused(m, 400); };
export const missing = (what: string): never => { throw new WsRefused(`${what} not found.`, 404); };

/** The company's active members (id, name, role), for owners and assignees. The directory takes its own database connection: read them
 *  before a unit of work (`d.ws.tx`) and pass them in, never inside one (it holds a connection; connGuard.ts). */
export async function membersOf(d: Deps, a: Actor): Promise<Member[]> {
  return (await d.dir.members(a.tenantId, a.id, "Active")).map(asMember);
}
/** An active member as membersOf gives them. */
export interface Member { id: string; name: string; role: string }
/** A directory row as membersOf gives it. */
export const asMember = (m: { userId: string; person: string; role: string }): Member => ({ id: m.userId, name: m.person, role: m.role });
/** The members' names by id (four-eyes requests show names, not ids). */
export const namesOf = (ms: readonly Member[]) => new Map(ms.map((m) => [m.id, m.name]));
/** Resolves an owner given as a member id (or, from older screens, an exact name) to an active member. */
export async function memberRef(d: Deps, a: Actor, v: { id?: unknown; name?: unknown }, fallbackSelf = true): Promise<{ id: string; name: string }> {
  return memberIn(await membersOf(d, a), a, v, fallbackSelf);
}
/** memberRef among members read before the unit of work (membersOf). */
export function memberIn(ms: readonly Member[], a: Actor, v: { id?: unknown; name?: unknown }, fallbackSelf = true): { id: string; name: string } {
  const id = str(v.id, 100); const name = txt(v.name, 80).toLowerCase();
  const m = (id && ms.find((x) => x.id === id)) || (name && ms.find((x) => x.name.toLowerCase() === name)) || null;
  if (m) return { id: m.id, name: m.name };
  if (!id && !name && fallbackSelf) return { id: a.id, name: a.name };
  return invalid("Choose an active member of your company.");
}

/** Exactly one of `list`, by id or else by exact name; refuses when none matches or two share the name. */
export function pickOne<T extends { id: string; name: string }>(list: T[], id: unknown, name: unknown, msg: string): T {
  const i = str(id, 100); const n = txt(name, 100);
  const hits = i ? list.filter((x) => x.id === i) : n ? list.filter((x) => x.name === n) : [];
  if (hits.length > 1) invalid("Two people share this name. Ask a company admin to tell them apart.");
  if (!hits.length) invalid(msg);
  return hits[0];
}
/** Sensitive changes (MFA resets, offboarding) need the password confirmed in the last few minutes (POST /api/me/reauth). */
export async function stepUp(d: Deps, c: { s: { idHash: string } }) {
  const at = await d.store.kvGet<number>("reauth", c.s.idHash);
  if (!at || d.now() - at >= REAUTH_MS) throw new WsRefused(STEP_UP, 403);
}
export const STEP_UP = "Confirm your password first.";
/** Owner decision 2 (2026-12-06): a request can need more approvals than the approvals.needs column holds (it allows 1 or 2, migration 0003).
 *  The server writes the full count in the request's payload (`needsTotal`, 1 to 5); it only ever raises the count, never lowers it. */
export const needsOf = (a: { needs: number; payload: Record<string, unknown> }): number => {
  const n = a.payload?.needsTotal; return typeof n === "number" && Number.isInteger(n) && n > a.needs && n <= 5 ? n : a.needs;
};
/** Four-eyes requests as the browser's engine shows them (names, not ids; a request Selvara decided names no person there). `block`: why the reader cannot decide a pending one now, by the
 *  decision's own rule (their id, role, duties and plan tier), or null; the decision buttons follow it (lib/decisionWhy.ts). `rejecter`: also
 *  who rejected one, for a list that only the company's admins read. */
export async function approvalsView(t: WsTx, kinds: string[], names: Map<string, string>, rejecter = false) {
  return (await t.approvals(kinds)).map((x) => ({
    id: x.id, kind: x.kind, title: x.title, subject: x.subject ?? undefined, requestedBy: x.requestedByName, requestedById: x.requestedBy, requestedByRole: "", payload: x.payload,
    needs: needsOf(x), approverRoles: x.approverRoles, forbid: x.forbid.map((f) => names.get(f) ?? f), approvals: x.votes.map((v) => ({ by: isAssisted(x.approverRoles) ? PLATFORM_STAFF : v.byName, at: new Date(v.at).toISOString(), reason: v.reason })),
    status: x.status === "Pending" && x.expiresAt <= t.now ? "Expired" : x.status, createdAt: x.createdAt, expiresAt: x.expiresAt, decidedReason: x.decidedReason, ...(rejecter && x.rejectedBy ? { rejectedBy: x.rejectedBy } : {}), domain: "ws" as const,
    ...(x.status === "Pending" ? { block: approvalBlock({ key: t.actor.id, base: baseOf(t.actor, x) }, { status: x.status, expiresAt: x.expiresAt, approverRoles: x.approverRoles, requestedBy: x.requestedBy, forbid: x.forbid, votes: x.votes.map((v) => v.by) }, t.now) } : {}),
  }));
}
/** Paging phase 1c: one read of expired requests, and the most one sweep marks (the rest are marked by the next request; until then every
 *  decision and screen already treats a pending request past its expiry as expired).
 *  Hotfix (v0.4.12): the sweep runs inside the request that reads a module's data, and each request it marks costs two statements (the
 *  status and its audit entry). With a backlog (requests that expired outside the newest-200 window the earlier sweep looked at) 500 a request
 *  meant about 1,000 statements, several seconds to over a minute at the database's round trip, rolled back whole when the request timed out.
 *  So one sweep now marks at most SWEEP_MAX and stops starting new ones after SWEEP_BUDGET_MS; concurrent sweeps skip each other's rows
 *  (the database read locks them, SKIP LOCKED) instead of waiting on them. */
export const SWEEP_BATCH = 50; export const SWEEP_MAX = 50; export const SWEEP_BUDGET_MS = 1_000;
const monotonic = () => (typeof performance !== "undefined" ? performance.now() : Date.now());
/** Paging phase 1b: whether a record of `kind` matching `where` has this `name`, compared without case as before (`toLowerCase` on both),
 *  among every record (never the oldest 5,000 of a list). A plain-ASCII name is looked up by the kind's lower-cased `nameLower` field (the
 *  database lower-cases ASCII letters as JavaScript does); any other name is compared here, every matching record read a batch at a time. */
export async function nameTakenIn(t: WsTx, kind: string, where: Where, name: string): Promise<boolean> {
  const want = name.toLowerCase(); const same = (x: Rec<{ name?: unknown }>) => typeof x.data.name === "string" && x.data.name.toLowerCase() === want;
  if (/^[\x20-\x7e]*$/.test(name)) return (await t.find<{ name?: unknown }>(kind, { ...where, nameLower: want })).some(same);
  let hit = false;
  await t.scan<{ name?: unknown }>(kind, where, (b) => { hit = b.some(same); return !hit; }, { batch: 1000, max: NAME_SCAN_MAX });
  return hit;
}
const NAME_SCAN_MAX = 100_000;
/** Paging phase 1b: the most records one sweep reads in one request (it stops earlier once it changed SWEEP_MAX). */
export const SWEEP_READ_MAX = 5000;
/** Paging phase 1b: a sweep over the records of `kind` that are due (`where`, reviewed fields only, so only those are read), oldest first, a
 *  batch at a time. `fn` handles one record (deciding with the rule itself) and says whether it changed it. The sweep stops once it changed
 *  `max` (default SWEEP_MAX) or read SWEEP_READ_MAX records, so it stays within the request's time; what it changed no longer matches
 *  `where`, so the next request continues where it stopped. Returns how many it changed and whether some were left. */
export async function sweepDue<T>(t: WsTx, kind: string, where: Where, fn: (rec: Rec<T>) => Promise<boolean>, opts: { max?: number; batch?: number; budgetMs?: number; clock?: () => number } = {}): Promise<{ changed: number; more: boolean }> {
  // as sweepApprovals (hotfix, v0.4.12): at most `max` changes and no new one started after the budget (SWEEP_BUDGET_MS by default, so a
  // page's request stays fast; a scheduled job may pass a larger `max` and `budgetMs`)
  const max = opts.max ?? SWEEP_MAX; const clock = opts.clock ?? monotonic; const until = clock() + (opts.budgetMs ?? SWEEP_BUDGET_MS); let changed = 0, read = 0, more = false;
  await t.scan<T>(kind, where, async (batch) => {
    for (const rec of batch) {
      if (changed >= max || read >= SWEEP_READ_MAX || clock() > until) { more = true; return false; }
      read++; if (await fn(rec)) changed++;
    }
    return true;
  }, { batch: opts.batch ?? SWEEP_BATCH });
  return { changed, more };
}
/** How long after it ran out a request is still told to the person who made it: one recorded later than that (an old one, found late) is only recorded. */
export const EXPIRED_TOLD_MS = 7 * 86_400_000;
/** The page a request opens on for someone with this role: its own page when they open its module, else My Work, else none. */
export function requestLink(role: string | undefined, a: Pick<ApprovalRow, "kind" | "subject" | "payload">): string | undefined {
  const mod = requestHome(a.kind); return recordPath(role, mod ?? "work", mod ? requestPath(a.kind, mod, a.subject, a.payload) : "/ws/work");
}
/** Tells one person about a request, with its page: an active member whose role opens it or My Work, and never the person acting (`ranOut`:
 *  nobody acted, the time ran out, so it is news also to the one whose visit records it). A request of Team & Rules names people and addresses:
 *  only to somebody whose role still opens that page. */
export async function tellAbout(t: WsTx, userId: string | null | undefined, a: Pick<ApprovalRow, "kind" | "subject" | "payload">, text: string, ranOut = false): Promise<boolean> {
  if (!userId || (!ranOut && userId === t.actor.id)) return false;
  const role = (await t.activeRoles([userId])).get(userId); if (requestHome(a.kind) === "team" && !(role && modAllowed(role, "team"))) return false;
  const link = requestLink(role, a); if (!link) return false;
  await t.notify(userId, text, link); return true;
}
/** Where a role reads about a record: `path` when it opens the module, else My Work; undefined for a role that opens neither (an External
 *  Auditor, a vendor contact, a viewer), who is told nothing about it. */
export const recordPath = (role: string | undefined, mod: string, path: string): string | undefined => (role && modAllowed(role, mod) ? path : role && modAllowed(role, "work") ? "/ws/work" : undefined);
/** Tells people about a record, each once, with the page they read it on (recordPath): active members only, and never the person acting (`ranOut`:
 *  nobody acted, the time ran out). */
export async function tellAboutRecord(t: WsTx, ids: Iterable<string | null | undefined>, mod: string, path: string, text: string, ranOut = false): Promise<void> {
  const who = [...new Set([...ids].filter((x): x is string => !!x && (ranOut || x !== t.actor.id)))]; if (!who.length) return;
  for (const [id, role] of await t.activeRoles(who)) { const link = recordPath(role, mod, path); if (link) await t.notify(id, text, link); }
}
/** Whether the person who asked is told here that nobody decided their request in time. */
export const tellsExpiry = (a: Pick<ApprovalRow, "kind" | "expiresAt">, now: number): boolean => !OWN_EXPIRY.test(a.kind) && now - a.expiresAt <= EXPIRED_TOLD_MS;
/** What a kind does itself when its request ran out (foureyes.ts FourEyesKind.expired), whoever's sweep finds it, in the same unit of work. */
export const expiredHooks = new Map<string, (t: WsTx, a: ApprovalRow) => Promise<void>>();
/** Marks pending requests of these kinds that ran out as Expired, once, with their audit entry, tells the person who asked (kinds with a
 *  sweep of their own tell it there), and returns them. Every pending request is
 *  found (by status and expiry, oldest first, in batches), not only those among the newest 200 (paging phase 1c). `clock` (milliseconds,
 *  monotonic) is for tests. */
export async function sweepApprovals(t: WsTx, kinds: string[], clock: () => number = monotonic): Promise<ApprovalRow[]> {
  const out: ApprovalRow[] = []; const seen = new Set<string>(); const until = clock() + SWEEP_BUDGET_MS;
  while (out.length < SWEEP_MAX) {
    const batch = (await t.pendingApprovals(kinds, true, Math.min(SWEEP_BATCH, SWEEP_MAX - out.length))).filter((a) => !seen.has(a.id));
    for (const a of batch) {
      if (clock() > until) return out; // the rest wait for the next request
      seen.add(a.id); await t.setApproval(a.id, "Expired"); out.push(a);
      await t.audit(`approval.${a.kind}.expired`, `${a.title} (${a.id})`, a.kind.startsWith("team-") ? "Access" : "Approval", true, { record: approvalRecord(a) });
      await expiredHooks.get(a.kind)?.(t, a);
      if (tellsExpiry(a, t.now)) await tellAbout(t, a.requestedBy, a, requestExpiredText(a.title), true);
    }
    if (batch.length < SWEEP_BATCH) break;
  }
  return out;
}

/** The company's governance settings in force (migrations 0035), read before a unit of work (connGuard.ts). */
export async function governanceIn(d: Deps, a: { tenantId: string; id: string }): Promise<Record<string, SettingValue>> {
  const g = await d.dir.governanceOf(a.tenantId, a.id); return effectiveAll(g.platform, g.company);
}
