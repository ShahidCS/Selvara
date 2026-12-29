/* Server-only. Phase 3c-1c (owner decision 1): a table export (POST ws/exports/<dataset>) that holds a value that looks like a secret is
   refused, and company admins review it (lib/exportFlags.ts has the shared rules and words).
   - Flag (flagCheck, called by the export route in the same unit of work as its audit entry): a review record (kind export-flag: who asked,
     the export, the filters, how many values and where; never a value), audited export.secret.flagged (Security), an in-app notice to every
     other company admin with a link to Team & Rules › Export permissions, and a My Work task for each (server/ws/insight.ts). While a block
     covers the person (theirs or the company's), the record is Blocked-person or Blocked-company, the admins are told, and there is no task.
   - Decision (POST ws/export-flags/:id/:decision; allow, refuse, block-person, block-company): a company admin other than the person who
     asked, on a Pending flag only; audited with the record and its change; the person who asked is told. "Allow once" lets the same person
     run the same export (dataset and filters compared here) once within 24 hours: that run includes the values as they are and marks the
     flag Used (export.secret.used). An allowance not used in time becomes Expired (sweepFlags, System).
   - Lifting a block (POST ws/export-flags/unblock): a four-eyes request (export.secret.unblock) a different company admin approves, never the
     requester, never an owner, and never the blocked person; applied only on approval, audited with the blocks before and after. */
import {
  EXPORT_FLAG_KIND, EXPORT_FLAGGED, FLAG_ADMIN_ONLY, FLAG_ALLOW_MS, FLAG_DECISIONS, OWN_FLAG, allowanceCovers, blockedFor, flagRefusal, isFlagDecision, locationsText,
  type ExportFlag, type FlagBlocks, type FlagLocation,
} from "@/lib/exportFlags";
import { EXPORT_UNBLOCK_KIND, EXPORT_WIDEN_TTL_H } from "@/lib/exportPolicy";
import { exportDataset, filterText, type ExportFilter } from "@/lib/exportDatasets";
import { packPage } from "@/lib/reportPacks";
import { secretKindOf } from "@/lib/secretPatterns";
import { reasonBlock } from "@/lib/rules";
import type { Res } from "../core";
import type { Deps } from "../types";
import type { ApprovalRow } from "../directory";
import { invalid, membersOf, missing, ok, refuse, str, sweepApprovals, sweepDue, txt, wsRoute, type WsHelpers } from "./common";
import { pendingOf, registerFourEyes } from "./foureyes";
import { EXPORT_SETTINGS, flagBlocksOf, writeFlagBlocks } from "./exportSettings";
import type { Actor, WsTx } from "./store";

/** Where company admins review flagged exports. */
export const FLAGS_PAGE = "/ws/team/exports";
/** The page a dataset's table is on (the four-eyes requests are under Team & Rules). */
export const exportPage = (mod: string) => `/ws/${mod === "approvals" ? "team" : mod}`;
const BLOCKS_ROW = "flag-blocks";
const blocksRecord = { kind: EXPORT_SETTINGS.kind, id: BLOCKS_ROW };
const flagRecord = (id: string) => ({ kind: EXPORT_FLAG_KIND, id });
const values = (n: number) => `${n} secret-looking value${n === 1 ? "" : "s"}`;
const utcMin = (ms: number) => `${new Date(ms).toISOString().slice(0, 16).replace("T", " ")} UTC`;
/** The blocks as an audit entry's changes compare them: the company-wide state and the blocked people (by member id). */
const blocksChange = (a: FlagBlocks, b: FlagBlocks) => ({ companyBlock: { from: !!a.company, to: !!b.company }, blockedPeople: { from: Object.keys(a.people).sort(), to: Object.keys(b.people).sort() } });
const adminOnly = (role: string) => (role === "admin" ? null : FLAG_ADMIN_ONLY);

/** An "Allow once" not used within its 24 hours becomes Expired, once, with its audit entry (System). Paging: only the allowances are read
 *  (every one, never the oldest 5,000 of a list), at most SWEEP_MAX expired a request; the next continues (sweepDue). An allowance past its
 *  time never covers an export, swept or not (allowanceCovers). */
export async function sweepFlags(t: WsTx) {
  await sweepDue<ExportFlag>(t, EXPORT_FLAG_KIND, { status: "Allowed" }, async (r) => {
    if (r.data.status !== "Allowed" || Number(r.data.allowedUntil) > t.now) return false;
    await t.update(EXPORT_FLAG_KIND, r.id, { ...r.data, status: "Expired" }, r.version);
    await t.audit("export.secret.expired", `${r.id}: ${r.data.datasetLabel} for ${r.data.requesterName}, not used within 24 hours`, "Security", true, { record: flagRecord(r.id) });
    return true;
  });
}

/** The company admins to tell (everyone but the person who asked). */
export async function flagAdmins(d: Deps, me: Actor) {
  return (await membersOf(d, me)).filter((m) => m.role === "admin" && m.id !== me.id);
}

/** An export (a table's, or a report's: packs.ts) that holds secret-looking values: refused at once by a block (a Blocked record), run under a live "Allow once" (the flag
 *  becomes Used), or refused and sent for review (a Pending record). Admins are told in the first and last case. Never stores a value.
 *  `closing`: the company is in its closure's export window, where one export is allowed or refused and no block is set (closure.ts closingMay). */
export async function flagCheck(t: WsTx, me: Actor, ds: { id: string; label: string }, filter: ExportFilter, filterKey: string, found: { count: number; locations: FlagLocation[] }, admins: { id: string; name: string }[], closing: boolean): Promise<{ refused: Res } | { used: ExportFlag }> {
  await sweepFlags(t);
  const blocked = blockedFor(await flagBlocksOf(t), me.id);
  if (!blocked) { // a block always wins over an allowance (deny by default)
    // this person's allowances, oldest first, however many flags there are (paging: never the oldest 5,000 of a list); the rule decides each
    const allow = (await t.find<ExportFlag>(EXPORT_FLAG_KIND, { status: "Allowed", requesterId: me.id })).find((r) => allowanceCovers(r.data, me.id, ds.id, filterKey, found, t.now));
    if (allow) {
      const used: ExportFlag = { ...allow.data, status: "Used", usedAt: t.now };
      await t.update(EXPORT_FLAG_KIND, allow.id, used, allow.version);
      await t.audit("export.secret.used", `${allow.id}: ${ds.label} by ${me.name}, with ${values(found.count)} as allowed once by ${allow.data.decidedBy ?? "a company admin"}`, "Security", false, { record: flagRecord(allow.id) });
      return { used };
    }
  }
  const id = `EXF-${String(await t.next(EXPORT_FLAG_KIND, 0)).padStart(3, "0")}`;
  const status = blocked === "company" ? "Blocked-company" : blocked === "person" ? "Blocked-person" : "Pending";
  const flag: ExportFlag = {
    id, requesterId: me.id, requesterName: me.name, dataset: ds.id, datasetLabel: ds.label,
    filter: { ...(filter.tab ? { tab: String(filter.tab) } : {}), ...(filter.q?.trim() ? { q: filter.q.trim() } : {}), ...(filter.filters && Object.keys(filter.filters).length ? { filters: { ...filter.filters } } : {}) },
    filterKey, count: found.count, locations: found.locations, createdAt: t.now, status,
  };
  await t.insert(EXPORT_FLAG_KIND, id, flag);
  const where = locationsText(found.locations, found.count);
  await t.audit("export.secret.flagged", `${id}: ${ds.label} by ${me.name}; ${values(found.count)} in ${where}; filters: ${filterText(filter)}; ${blocked ? `refused at once (${blocked === "company" ? "blocked for the whole company" : "blocked for this person"})` : "refused, waiting for a company admin's review"}`,
    "Security", false, { record: flagRecord(id) });
  const text = blocked
    ? `${me.name}'s ${ds.label} export was refused at once (${id}): ${values(found.count)} in ${where}. Exports with secret-looking values are blocked ${blocked === "company" ? "for the whole company" : "for this person"}; no decision is needed.`
    : `Review ${id}: ${me.name}'s ${ds.label} export was refused, ${values(found.count)} in ${where}. ${closing ? "Allow it once or refuse it." : "Allow it once, refuse it or block."}`;
  for (const a of admins) await t.notify(a.id, text, FLAGS_PAGE);
  return { refused: { status: 403, body: { error: flagRefusal(found.count, found.locations, blocked), code: EXPORT_FLAGGED, flag: { id, status, count: found.count, locations: found.locations.slice(0, 20) } } } };
}

/** The flags and the blocks, for Team & Rules › Export permissions (company admins). `mine`: the viewer asked for it (they cannot decide). */
export async function flagsView(t: WsTx, me: Actor) {
  await sweepFlags(t);
  const flags = (await t.list<ExportFlag>(EXPORT_FLAG_KIND)).map((r) => {
    const f = r.data;
    return { id: f.id, requestedBy: f.requesterName, mine: f.requesterId === me.id, dataset: f.dataset, datasetLabel: f.datasetLabel, filters: filterText(f.filter), count: f.count, locations: f.locations.slice(0, 50),
      createdAt: f.createdAt, status: f.status, decidedBy: f.decidedBy ?? null, decidedAt: f.decidedAt ?? null, note: f.note ?? null, allowedUntil: f.allowedUntil ?? null, usedAt: f.usedAt ?? null };
  }).reverse();
  const b = await flagBlocksOf(t);
  const pending = (await pendingOf(t, [EXPORT_UNBLOCK_KIND])).map((a) => a.subject);
  return {
    flags,
    blocks: {
      company: b.company ? { by: b.company.by, at: b.company.at, note: b.company.note ?? null, liftPending: pending.includes("company") } : null,
      people: Object.entries(b.people).map(([id, x]) => ({ id, name: x.name, by: x.by, at: x.at, note: x.note ?? null, self: id === me.id, liftPending: pending.includes(`person:${id}`) })),
    },
  };
}

/* Lifting a block, approved by a second company admin: the block named is taken off the blocks as they are then (another block stays). */
registerFourEyes(EXPORT_UNBLOCK_KIND, {
  mod: "team",
  async apply(_d, t, a: ApprovalRow, by) {
    const scope = a.payload.scope === "company" ? "company" : "person"; const uid = String(a.payload.userId ?? "");
    const cur = await flagBlocksOf(t);
    const next: FlagBlocks = { company: scope === "company" ? null : cur.company, people: Object.fromEntries(Object.entries(cur.people).filter(([id]) => scope === "company" || id !== uid)) };
    await writeFlagBlocks(t, next);
    const who = scope === "company" ? "the whole company" : String(a.payload.name ?? "a member");
    await t.audit("export.secret.unblocked", `Exports with secret-looking values no longer blocked for ${who}; requested by ${a.requestedByName}, approved by ${by} (${a.id})`, "Security", false,
      { record: blocksRecord, changes: blocksChange(cur, next) });
    if (scope === "person" && uid) await t.notify(uid, `Your exports are no longer blocked when they hold secret-looking values: such an export goes to a company admin's review again (lifted by ${by}).`);
  },
});

export function exportFlagRoutes(h: WsHelpers) {
  const tx = <T,>(d: Deps, c: { actor: Actor }, w: (t: WsTx) => Promise<T>) => d.ws.tx(c.actor, d.now(), w);

  /** A company admin decides a flagged export: allow once, refuse, block this person, block for the whole company. Never their own. */
  const decide = wsRoute(h, "team", async (d, r, c) => {
    const me = c.actor; refuse(adminOnly(me.role));
    const decision = r.path[3]; if (!isFlagDecision(decision)) return missing("Decision");
    const note = txt(r.body.note, 300); if (note && secretKindOf(note)) invalid("The note looks like a secret. Remove it, then decide again.");
    return tx(d, c, async (t) => {
      await sweepFlags(t);
      const rec = (await t.get<ExportFlag>(EXPORT_FLAG_KIND, str(r.path[2], 40))) ?? missing("Flagged export");
      const f = rec.data;
      if (f.requesterId === me.id) refuse(OWN_FLAG); // never their own, even as a company admin
      if (f.status !== "Pending") invalid(`This flagged export is ${f.status.toLowerCase()}: it was decided already.`);
      const D = FLAG_DECISIONS[decision];
      const next: ExportFlag = { ...f, status: D.status, decidedBy: me.name, decidedById: me.id, decidedAt: t.now, ...(note ? { note } : {}), ...(decision === "allow" ? { allowedUntil: t.now + FLAG_ALLOW_MS } : {}) };
      await t.update(EXPORT_FLAG_KIND, rec.id, next, rec.version);
      let changes: Record<string, { from: unknown; to: unknown }> | undefined;
      if (decision === "block-person" || decision === "block-company") {
        const cur = await flagBlocksOf(t);
        const block = { by: me.name, byId: me.id, at: t.now, flagId: f.id, ...(note ? { note } : {}) };
        const nb: FlagBlocks = decision === "block-company" ? { ...cur, company: cur.company ?? block } : { ...cur, people: { ...cur.people, [f.requesterId]: cur.people[f.requesterId] ?? { ...block, name: f.requesterName } } };
        await writeFlagBlocks(t, nb); changes = blocksChange(cur, nb);
      }
      const what = decision === "allow" ? `allowed once until ${utcMin(t.now + FLAG_ALLOW_MS)}` : decision === "refuse" ? "refused"
        : decision === "block-person" ? `refused; ${f.requesterName}'s exports with secret-looking values are blocked` : "refused; exports with secret-looking values are blocked for the whole company";
      await t.audit(D.action, `${f.id}: ${f.datasetLabel} by ${f.requesterName}, ${what}; decided by ${me.name}${note ? `; note: ${note}` : ""}`, "Security", false, { record: flagRecord(f.id), ...(changes ? { changes } : {}) });
      const tell = decision === "allow" ? `${me.name} allowed your ${f.datasetLabel} export once (${f.id}). Run the same export with the same filters before ${utcMin(t.now + FLAG_ALLOW_MS)}; it will include the values as they are.`
        : decision === "refuse" ? `${me.name} refused your ${f.datasetLabel} export (${f.id}): it held secret-looking values. ${c.a.closing ? `While the company is closing its records cannot be changed. Contact ${me.name} if you still need the export.` : "Remove them from the records, then export again."}`
        : decision === "block-person" ? `${me.name} refused your ${f.datasetLabel} export (${f.id}) and blocked your exports that hold secret-looking values: such exports are now refused at once. Your other exports still work.`
        : `${me.name} refused your ${f.datasetLabel} export (${f.id}) and blocked exports with secret-looking values for the whole company: such exports are now refused at once.`;
      await t.notify(f.requesterId, tell, packPage(f.dataset) ?? exportPage(exportDataset(f.dataset)?.module ?? "work"));
      return ok({ id: f.id, status: next.status, ...(next.allowedUntil ? { allowedUntil: next.allowedUntil } : {}) });
    });
  });

  /** A company admin asks to lift a block (one person's or the company's): a four-eyes request for a second company admin. */
  const unblock = wsRoute(h, "team", async (d, r, c) => {
    const me = c.actor; refuse(adminOnly(me.role));
    const scope = r.body.scope === "company" ? "company" : r.body.scope === "person" ? "person" : null; if (!scope) invalid("Say which block to lift.");
    const uid = scope === "person" ? str(r.body.userId, 100) : "";
    if (scope === "person" && uid === me.id) refuse("You cannot ask to lift a block on your own exports: another company admin asks, and a third approves.");
    const reason = txt(r.body.reason, 300); const short = reasonBlock(reason); if (short) invalid(short);
    if (secretKindOf(reason)) invalid("The reason looks like a secret. Remove it, then ask again.");
    const others = (await flagAdmins(d, me)).filter((m) => m.id !== uid);
    return tx(d, c, async (t) => {
      await sweepApprovals(t, [EXPORT_UNBLOCK_KIND]);
      const b = await flagBlocksOf(t);
      const name = scope === "person" ? b.people[uid]?.name : null;
      if (scope === "company" ? !b.company : !Object.hasOwn(b.people, uid)) invalid("There is no such block.");
      if (!others.length) invalid("No other company admin can approve this. Invite a second company admin first.");
      const subject = scope === "company" ? "company" : `person:${uid}`;
      if ((await pendingOf(t, [EXPORT_UNBLOCK_KIND])).some((a) => a.subject === subject)) invalid("A request to lift this block is already waiting.");
      const a = await t.request({ kind: EXPORT_UNBLOCK_KIND, title: scope === "company" ? "Lift the company-wide block on exports with secret-looking values" : `Lift the block on ${name}'s exports with secret-looking values`,
        subject, payload: { scope, ...(scope === "person" ? { userId: uid, name } : {}), reason }, needs: 1, approverRoles: ["admin"], forbid: scope === "person" ? [uid] : [], ttlMs: EXPORT_WIDEN_TTL_H * 3600_000 });
      return { status: 202, body: { pending: a.id } };
    });
  });

  return { "POST ws/export-flags/:id/:decision": decide, "POST ws/export-flags/unblock": unblock };
}
