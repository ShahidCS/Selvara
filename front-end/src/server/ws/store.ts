/* Server-only. The workspace modules' storage (production programme, decision D7; migration 0008). Every unit of work runs in one transaction
   that carries the person and the company (row level security), so a module's change, its audit entry in the company's hash-chained log and any
   four-eyes request are written together or not at all. Records keep the shapes the screens use; a version number refuses a change made on a
   stale copy. MemoryWsStore is the stand-in for the server tests. */
import { STALE_COPY } from "@/lib/rulesWs";
import { randomUUID } from "node:crypto";
import type { Db, Tx } from "../db";
import { auditArgs, auditSql, loadApprovals, loadWsApprovalsById, loadWsPendingApprovals, REJECT_SQL, type ApprovalRow, type ApprovalStatus } from "../directory";
import { PassThrough, UpstreamError, logWarning, upstream } from "../errors";
import type { AuditRow, NoticeRow, Store } from "../types";
import type { MemoryStore } from "../memory";
import type { ChainCheck, ChainHead, ExpectedHead } from "@/lib/auditHead";
import { Tracker, approvalRecord, type AuditExtra, type HookFact } from "./structured";
import { cmpC, compileWhere, groupField, groupValue, type Where } from "./fields";
import { SecondConnection, connectionFree, holding } from "../connGuard";
import type { Duty } from "@/lib/duties";
import type { Tier } from "@/lib/governance";

/** The database's chain check (0020) as the server returns it. */
export const chainCheckOf = (c: Record<string, unknown>): ChainCheck => {
  const head = (c.head ?? {}) as { n?: unknown; hash?: unknown }; const a = c.anchor as { n: unknown; hash: unknown; contained: unknown; reason: unknown } | undefined;
  return { firstBad: c.firstBad == null ? null : Number(c.firstBad), reason: (c.reason ?? null) as ChainCheck["reason"], entries: Number(c.entries ?? 0), head: { n: Number(head.n ?? 0), hash: String(head.hash ?? "") },
    ...(a ? { anchor: { n: Number(a.n), hash: String(a.hash), contained: a.contained === true, reason: String(a.reason) as NonNullable<ChainCheck["anchor"]>["reason"] } } : {}) };
};
export const isoUtc = (ms: number) => new Date(ms).toISOString();
/** The stand-ins' rollback of the audit entries a failed unit of work wrote (the chain's head goes back with them). */
export const rewindAudit = (store: Store, len: number) => {
  const ms = store as unknown as MemoryStore;
  if (typeof ms.truncateAudit === "function") ms.truncateAudit(len); else ms.auditLog.length = len;
};

/** The most records of one kind a list returns (the store's limit). Phase 3c-1c: a list that had more says so (Actor.capped). */
export const WS_LIST_LIMIT = 5000;
/** Paging phase 0: the kinds whose list was cut, by request (the actor is made for one request), so each is logged once. */
const cappedLogged = new WeakMap<Actor, Set<string>>();
/** Paging phase 0: a list cut at the limit is logged for the operator once per request and kind (`ws.list.capped`): the kind, the company
 *  and the limit, never a value or a record. The list itself is unchanged (the oldest WS_LIST_LIMIT records). */
export function logCapped(actor: Actor, kind: string): void {
  let seen = cappedLogged.get(actor); if (!seen) cappedLogged.set(actor, (seen = new Set()));
  if (seen.has(kind)) return; seen.add(kind);
  logWarning("ws.list.capped", { kind: KIND_RE.test(kind) ? kind : "?", tenantId: actor.tenantId, limit: WS_LIST_LIMIT });
}
/** Who acts: always from the session, never from the request. `role` is the base company role (admin, owner, analyst, ...). */
export interface Actor { id: string; name: string; role: string; tenantId: string; ip: string; /** Duties in force (0037; lib/duties.ts) and the plan tier, read once per request. */ duties?: Duty[]; tier?: Tier; /** An Internal Auditor reading a module their role does not open: GET only. */ readOnly?: boolean; /** Phase 3c-1c: the kinds whose list had more than WS_LIST_LIMIT records in this request (the export route passes it to the list routes it runs, server/ws/exports.ts); the list returned the first WS_LIST_LIMIT. */ capped?: Set<string>; /** EDGE-18: the version of the record named in the path that the person loaded (X-Record-Version); checked once per request. */ expect?: { id: string; version: number; done?: boolean }; /** EDGE-16: the viewer's IANA time zone (validated), for "today"; undefined means UTC. */ tz?: string; /** Filled after a commit with what was audited (webhook events, server/ws/webhooks.ts) and the record each entry names, if any (the delegation expiries to tell, server/ws/delegation.ts). */ committed?: Committed[] }
/** One audit entry a unit of work committed: its action, its target and the record it names (recordKind and recordId, as stored). */
export interface Committed { action: string; target: string; recordKind?: string; recordId?: string; hook?: HookFact }
const committedOf = (e: AuditRow, hook?: HookFact): Committed => ({ ...(hook ? { hook } : {}), action: e.action, target: e.target, ...(e.recordKind && e.recordId ? { recordKind: e.recordKind, recordId: e.recordId } : {}) });
export interface Rec<T = Record<string, unknown>> { id: string; data: T; version: number; /** WS7: when and by whom the record was created and last changed, from the row (server-set; migration 0025) */ stamps?: RecStamps }
/** A record's server stamps: ISO 8601 UTC instants; people by user id and display name (null: someone without an account, or "System"). */
export interface RecStamps { createdAt: string; createdBy: string | null; createdByName: string | null; updatedAt: string; updatedBy: string | null; updatedByName: string | null; /** created before 0025: the creator was derived from the audit log, or is unknown */ backfilled: boolean }
/** The stamps as the screens receive them on every record (`_stamps`; names only, never member ids). Never stored: removed from any write. */
export interface ClientStamps { createdAt: string; createdBy: string | null; updatedAt: string; updatedBy: string | null; backfilled?: boolean }
export const clientStamps = (s: RecStamps): ClientStamps => ({ createdAt: s.createdAt, createdBy: s.createdByName, updatedAt: s.updatedAt, updatedBy: s.updatedByName, ...(s.backfilled ? { backfilled: true } : {}) });
export interface NewWsApproval { kind: string; title: string; subject: string; payload: Record<string, unknown>; needs: 1 | 2; approverRoles: string[]; forbid: string[]; ttlMs: number }

/** A change that cannot be made as asked (stale copy, taken id, request decided meanwhile). Becomes a 409 with this message. */
export class WsConflict extends PassThrough {}
/** A rule refused the change. Becomes a 403 (or `status`) with the rule's own message, exactly as the browser explains it. */
export class WsRefused extends PassThrough { /** The whole answer, when it carries more than the message (decisionGate.ts) */ answer?: { status: number; body?: unknown }; constructor(msg: string, public status = 403) { super(msg); } }
/** Paging: a targeted read matched more records than it may return. It is never cut short (a check that saw only part of the records could
 *  pass when it must not): the unit of work is refused and rolled back (503) and one line is logged for the operator (`ws.read.too_large`,
 *  the operation, the kind and the limit; never a value). */
export class WsTooLarge extends WsRefused {
  constructor(public op: string, public kind: string, public limit: number) {
    super("There are more matching records than the server can read in one step, so nothing was changed. Contact your Selvara administrator.", 503);
    console.error(JSON.stringify({ level: "error", event: "ws.read.too_large", op, kind: KIND_RE.test(kind) ? kind : "?", limit }));
  }
}
/** The most open (pending, not expired) four-eyes requests of a module's kinds one read returns; more is refused (WsTooLarge), never cut. */
export const PENDING_APPROVALS_MAX = 2000;
/** Paging phase 1a: the most records `find` returns unless the caller asks for fewer (at most FIND_LIMIT_MAX); more is refused, never cut. */
export const FIND_MAX = 2000; export const FIND_LIMIT_MAX = 5000;
/** Paging phase 1a: `scan` reads this many records a statement by default (1 to 1,000), and refuses more than SCAN_MAX in one scan by default. */
export const SCAN_BATCH = 500; export const SCAN_MAX = 20_000;
/** Paging phase 1a: `getMany` looks ids up this many at a time. */
export const MANY_CHUNK = 500;
export interface FindOptions { /** default FIND_MAX */ limit?: number; /** by (created, id): oldest first (default) or newest first */ order?: "asc" | "desc" }
export interface ScanOptions { /** records a statement, default SCAN_BATCH */ batch?: number; /** default SCAN_MAX */ max?: number; order?: "asc" | "desc";
  /** Paging phase 1b: start after this record (its created time and id, `cursorOf`), for work that continues in a later request */ after?: ScanCursor | null;
  /** BP-020: read only these places of each record ("portal.email"), from the database already cut to them, as `data` keyed by the place (null
   *  when missing). Such a record is not the whole one: its version is -1, so a write with it is refused. Newest first only. */ only?: readonly string[] }
/** Where a scan stopped: a record's created time (ms) and id. */
export interface ScanCursor { createdMs: number; id: string }
/** The cursor of a record a read returned (its server stamps' created time and its id). */
export const cursorOf = (r: Rec<unknown>): ScanCursor => ({ createdMs: Date.parse(r.stamps?.createdAt ?? ""), id: r.id });
const cursorArgs = (c: ScanCursor | null | undefined): [string, string] | null => {
  if (!c) return null;
  if (!Number.isSafeInteger(c.createdMs) || typeof c.id !== "string" || !c.id || c.id.length > 160) throw new Error("scan: a cursor is a record's created time and id");
  return [String(c.createdMs), c.id];
};
/** A scan's callback: return false to stop early. */
export type ScanFn<T> = (batch: Rec<T>[]) => unknown;
/** Paging phase 2: a page holds this many records unless the caller asks for another number (1 to PAGE_MAX; owner decision 2 of phase 2). */
export const PAGE_DEFAULT = 50; export const PAGE_MAX = 100;
/** Paging phase 2: `countBy` refuses (WsTooLarge) more distinct values than this: it counts tabs and KPIs by a status or a band, not by a name. */
export const COUNT_BY_MAX = 200;
/** Paging phase 2: `countMany` takes at most this many named counts (a list's tabs, KPIs and its filtered total, in one read). */
export const COUNT_MANY_MAX = 24;
const countNames = (named: Readonly<Record<string, Where>>): string[] => {
  const keys = Object.keys(named); if (keys.length > COUNT_MANY_MAX) throw new Error(`countMany: at most ${COUNT_MANY_MAX} counts`); return keys;
};
export interface PageOptions { /** default PAGE_DEFAULT, at most PAGE_MAX */ limit?: number; /** start after this record (the `next` of the page before) */ after?: ScanCursor | null;
  /** by (created, id): oldest first (default) or newest first */ sort?: "asc" | "desc" }
/** One page: its records, and where the next page starts (null when there is none). */
export interface Page<T> { rows: Rec<T>[]; next: ScanCursor | null }
/** How many matching records hold one value of the grouped field (null: missing). */
export interface CountGroup { value: string | boolean | null; n: number }
/** Paging phase 2: how a unit of work runs. `readOnly`: one consistent snapshot (the database: repeatable read, read only), so a page, its
 *  totals, its tab counts and its KPIs agree, and an export reads every row as of one moment; any write is refused. */
export interface WsTxOptions { readOnly?: boolean }
/** Groups in one order in both stores: missing first, then false and true, then texts by code point. */
const byGroup = (a: CountGroup, b: CountGroup): number => {
  const rank = (v: CountGroup["value"]) => (v === null ? 0 : typeof v === "boolean" ? 1 : 2);
  return rank(a.value) - rank(b.value) || (typeof a.value === "boolean" ? Number(a.value) - Number(b.value) : typeof a.value === "string" ? cmpC(a.value, String(b.value)) : 0);
};
const READ_ONLY = "This unit of work is read-only: nothing can be written in it.";
/** A read-only unit of work: every write is refused here, before the database (which refuses it too: `read only`). */
const readOnlyTx = (t: WsTx): WsTx => {
  const no = (): never => { throw new Error(READ_ONLY); };
  return { ...t, insert: no, update: no, remove: no, next: no, audit: no, request: no, vote: no, setApproval: no, forbidApprover: no, notify: no };
};
const clampInt = (v: unknown, lo: number, hi: number, dflt: number) => { const n = Number(v); return Number.isFinite(n) ? Math.max(lo, Math.min(hi, Math.floor(n))) : dflt; };

export interface WsTx {
  readonly actor: Actor;
  readonly now: number;
  get<T = Record<string, unknown>>(kind: string, id: string): Promise<Rec<T> | null>;
  list<T = Record<string, unknown>>(kind: string): Promise<Rec<T>[]>;
  insert(kind: string, id: string, data: object): Promise<void>;
  /** Replaces the record's data if it is still at `version`. */
  update(kind: string, id: string, data: object, version: number): Promise<void>;
  /** Marks the record removed (it stays, for the audit trail). */
  remove(kind: string, id: string, version: number): Promise<void>;
  /* Paging phase 1a: targeted reads. Each statement keeps `list`'s scoping exactly (this company, this kind, not removed) in the same unit of
     work, orders by (created, id) with ids compared as the "C" collation does (code points), and names the records it read to the tracker
     (structured audit entries). A where names fields of the reviewed registry only (fields.ts); values are parameters. None is cut short. */
  /** The records of `kind` with these ids (not removed, no lock), oldest first; ids that are not there are left out. */
  getMany<T = Record<string, unknown>>(kind: string, ids: readonly string[]): Promise<Rec<T>[]>;
  /** Every record of `kind` that matches `where`; more than `limit` (default FIND_MAX) is refused (WsTooLarge), never cut. */
  find<T = Record<string, unknown>>(kind: string, where: Where, opts?: FindOptions): Promise<Rec<T>[]>;
  /** Whether any record of `kind` matches `where`. */
  exists(kind: string, where: Where): Promise<boolean>;
  /** How many records of `kind` match `where` (all of them without one). */
  count(kind: string, where?: Where): Promise<number>;
  /** Calls `fn` with the matching records a batch at a time (keyset on created and id; a record changed meanwhile keeps its place), until
   *  they are all read or `fn` returns false; returns how many were read. More than `max` (default SCAN_MAX) is refused (WsTooLarge). */
  scan<T = Record<string, unknown>>(kind: string, where: Where, fn: ScanFn<T>, opts?: ScanOptions): Promise<number>;
  /** Paging phase 2: one page of the matching records (keyset on created and id, oldest or newest first), at most `limit` (default
   *  PAGE_DEFAULT, clamped to 1..PAGE_MAX), after `after`; `next` is the last record's place when more follow. */
  page<T = Record<string, unknown>>(kind: string, where: Where, opts?: PageOptions): Promise<Page<T>>;
  /** Paging phase 2: how many matching records hold each value of `field` (a reviewed text or bool field of `kind`), in `byGroup` order.
   *  More than COUNT_BY_MAX distinct values is refused (WsTooLarge). */
  countBy(kind: string, where: Where, field: string): Promise<CountGroup[]>;
  /** Paging phase 2: in one read of the records of `kind` that match `where`, how many there are (`total`) and how many of them also match
   *  each named where (`counts`, by the same names; at most COUNT_MANY_MAX). The names stay in code: they never reach the statement. */
  countMany(kind: string, where: Where, named: Readonly<Record<string, Where>>): Promise<{ total: number; counts: Record<string, number> }>;
  /** The next number of a per-company sequence, starting after `start`. */
  next(kind: string, start: number): Promise<number>;
  /** Where that sequence stands now, without taking a number (0 before the first). */
  counted(kind: string): Promise<number>;
  /** An entry in the company's log; `system` attributes it to "System" (an expiry noticed during someone else's action). WS7: the entry
   *  also names its record and what changed (structured.ts: from what this unit of work wrote, or as `extra` says), and the delegator. */
  audit(action: string, target: string, cat?: string, system?: boolean, extra?: AuditExtra): Promise<void>;
  /* four-eyes requests of this module (approvals and approval_votes, migration 0003) */
  request(a: NewWsApproval): Promise<ApprovalRow>;
  /** The newest 200 requests of these kinds, newest first (for the screens' lists). Never search it for one request: use `approval` or
   *  `approvalsById`, which see every request (paging phase 1c). */
  approvals(kinds: string[]): Promise<ApprovalRow[]>;
  /** One request, locked for the decision. */
  approval(id: string, kinds: string[]): Promise<ApprovalRow | null>;
  /** Paging phase 1c: the requests with these ids and of these kinds (no lock), however many newer requests there are. An id missing from the
   *  answer names no request of this company and these kinds. */
  approvalsById(ids: string[], kinds: string[]): Promise<ApprovalRow[]>;
  /** Paging phase 1c: pending requests of these kinds, oldest first: those that ran out (`expired`) or those still open, at most `limit`. */
  /** `kinds` null: every kind (the scheduler's approval reminders, job 21). */
  pendingApprovals(kinds: string[] | null, expired: boolean, limit: number): Promise<ApprovalRow[]>;
  vote(id: string, reason: string): Promise<void>;
  setApproval(id: string, status: ApprovalStatus, reason?: string): Promise<void>;
  /** BP-027: adds a person to those who may never decide a pending request (the vote guard of 0003 reads the same list). Nobody is ever taken off it. */
  forbidApprover(id: string, userId: string): Promise<void>;
  /** The roles these people hold in this company now: active members only (suspended, removed or unknown: left out). */
  activeRoles(userIds: readonly string[]): Promise<Map<string, string>>;
  /** An in-app notice for one person, about this company (phase 4a: it shows in their feed while they work in it), with the internal page
   *  of its record when there is one ("/ws/work/ER-3"). Sent only once the change has committed; the same text to the same person once.
   *  A notice holds 300 characters; `max` is for the one kind that is sent whole: a note a person approved word for word (NOTE_NOTICE_MAX). */
  notify(userId: string, text: string, link?: string, max?: number): Promise<void>;
  /** The company's own audit log, newest first: entries before chain number `before` (all when null), at most `limit`. */
  auditPage(before: number | null, limit: number): Promise<CompanyAuditEntry[]>;
  /** GAP-071: the same, only entries made from `fromMs` (inclusive) to `toMs` (exclusive). The caller decides who may read which period. */
  auditPeriod(fromMs: number, toMs: number, before: number | null, limit: number): Promise<CompanyAuditEntry[]>;
  /** The first chain number of the company's log that does not verify, or null when every entry does (0009). */
  auditVerify(): Promise<number | null>;
  /** GAP-069: the head of the company's chain (entry number and hash), to record in an export or package. Any active member (0020). */
  auditHead(): Promise<ChainHead>;
  /** GAP-069: the full check (every entry, then the newest against the head), and whether an exported head is still contained. Admins (0020). */
  auditCheck(expect: ExpectedHead | null): Promise<ChainCheck>;
  /** WS7: one record's entries, newest first (0024's record columns and index). Entries written before 0024 have no record: those whose
   *  target starts with the record id and whose action is one of the kind's are taken instead. The caller decides who may read them. */
  recordAudit(q: RecordAuditQuery): Promise<RecordAuditEntry[]>;
}
export interface RecordAuditQuery { kind: string; id: string; /** action prefixes for the older entries' text match */ legacy: string[]; /** a control: also the requirement mappings that name it */ mappedControl?: boolean; before: number | null; limit: number }
export interface RecordAuditEntry { chainN: number; at: number; actor: string; actorId: string | null; action: string; target: string; cat: string; onBehalfOf: string | null; changes: AuditRow["changes"] | null; recordKind: string | null; recordId: string | null; v: number; redacted?: boolean }
/** `v` 2 (migration 0014): the hash covers `piiHash` in place of actor, target and ip; `redacted`: the person was erased (EDGE-19). */
export interface CompanyAuditEntry { chainN: number; at: number; actor: string; action: string; target: string; cat: string; hash: string; prevHash: string; v?: number; piiHash?: string; redacted?: boolean; /** WS1: the user id the actor acted for by delegation (on_behalf_of) */ onBehalfOf?: string | null }
/** An entry of the company's audit log as auditPage and auditPeriod select it (the same columns, written out in each query). */
const companyEntryOf = (x: Record<string, unknown>): CompanyAuditEntry => ({ chainN: Number(x.chain_n), at: Number(x.at_ms), actor: String(x.actor), action: String(x.action), target: String(x.target), cat: String(x.cat),
  hash: String(x.hash ?? ""), prevHash: String(x.prev_hash ?? ""), v: Number(x.hash_v ?? 1), ...(x.pii_hash ? { piiHash: String(x.pii_hash) } : {}), ...(x.redacted_ms != null ? { redacted: true } : {}),
  ...(x.on_behalf_of ? { onBehalfOf: String(x.on_behalf_of) } : {}) });
export interface WsStore { tx<T>(actor: Actor, now: number, work: (t: WsTx) => Promise<T>, opts?: WsTxOptions): Promise<T> }

/** A notice's link (0027): an internal page path only ("/ws/work/ER-3"); anything else is dropped. */
export const NOTICE_LINK = /^\/(ws|auth|admin|help)(\/(?!\.\.?(\/|$))[A-Za-z0-9._-]+)*$/;
export const noticeLink = (v: unknown): string | null => (typeof v === "string" && v.length <= 200 && NOTICE_LINK.test(v) ? v : null);
const isUuid = (v: string) => /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v);
/** People without an account (API keys, vendor contacts, public Trust Center visitors) act with an empty id: stored as null, never as text. */
const KIND_RE = /^[a-z][a-z0-9.-]{1,39}$/;
type Structured = { record: { kind: string; id: string } | null; changes: AuditRow["changes"]; onBehalfOf?: string | null };
const entry = (a: Actor, at: number, action: string, target: string, cat = "Control", system = false, s?: Structured): AuditRow =>
  ({ at, actor: system ? "System" : a.name, actorId: system || !isUuid(a.id) ? null : a.id, tenantId: a.tenantId, action, target: target.slice(0, 1000), cat, space: "ws", ip: system ? "system" : a.ip,
    ...(s?.record && KIND_RE.test(s.record.kind) && s.record.id && s.record.id.length <= 160 && !/[\u0000-\u001f]/.test(s.record.id) ? { recordKind: s.record.kind, recordId: s.record.id } : {}),
    ...(s?.onBehalfOf && isUuid(s.onBehalfOf) ? { onBehalfOf: s.onBehalfOf } : {}), ...(s?.changes && Object.keys(s.changes).length ? { changes: s.changes } : {}) });
/** An entry written before 0024 is about the record when its target starts with the id as a whole word (as the History card matched it). */
const legacyRe = (id: string) => `^${id.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}([^A-Za-z0-9_-]|$)`;
/** Ms to the stamps' ISO 8601 UTC form. */
const isoOf = (v: unknown) => new Date(Number(v)).toISOString();
const SEL = `select w.id, w.data, w.version, w.created_ms, w.created_by, w.created_backfilled, w.updated_ms, w.updated_by, cp.person as created_name, up.person as updated_name
  from ws_records w left join profiles cp on cp.id = w.created_by left join profiles up on up.id = w.updated_by`;
const recOf = <R,>(x: Record<string, unknown>): Rec<R> => ({ id: String(x.id), data: x.data as R, version: Number(x.version), stamps: {
  createdAt: isoOf(x.created_ms), createdBy: x.created_by == null ? null : String(x.created_by), createdByName: x.created_name == null ? null : String(x.created_name),
  updatedAt: isoOf(x.updated_ms), updatedBy: x.updated_by == null ? null : String(x.updated_by), updatedByName: x.updated_name == null ? null : String(x.updated_name), backfilled: x.created_backfilled === true } });
/** ScanOptions.only: the stand-in's cut, as the database's. */
const cutTo = (only: readonly string[], data: unknown) => Object.fromEntries(only.map((p) => [p, p.split(".").reduce<unknown>((v, k) => (v && typeof v === "object" ? (v as Record<string, unknown>)[k] : undefined), data) ?? null]));
const cutRec = <R,>(r: Rec<R>, data: unknown = r.data): Rec<R> => ({ ...r, data: data as R, version: -1 });
const checkKind = (k: string) => { if (!KIND_RE.test(k)) throw new Error("bad kind"); };

/** A unit of work's notices are written this many at a time, once it has committed. */
export const NOTICE_CHUNK = 500;
export const NOTICE_MAX = 300, NOTE_NOTICE_MAX = 1400;
type Told = { userId: string; text: string; link: string | null };
const addNotice = (to: Told[], userId: string, full: string, link: unknown, max = NOTICE_MAX) => { const text = full.slice(0, max); if (!to.some((n) => n.userId === userId && n.text === text)) to.push({ userId, text, link: noticeLink(link) }); };
const noticeRows = (ns: readonly Told[], at: number, tenantId: string): NoticeRow[] =>
  ns.map((n) => ({ id: randomUUID().replace(/-/g, "").slice(0, 12), userId: n.userId, at, text: n.text, tenantId, link: n.link }));
/** Writes notices in one statement. When a row is refused (class 23: a person who was erased meanwhile), only that one is left out: the
 *  halves are tried again. Any other error drops them (never tried again: some may be there); a notice never fails the change it is about. */
async function putNotices(store: Pick<Store, "insertNotices">, rows: readonly NoticeRow[]): Promise<void> {
  try { await store.insertNotices(rows); }
  catch (e) {
    if (rows.length < 2 || !(e instanceof UpstreamError) || !e.code?.startsWith("23")) return;
    const half = rows.length >> 1; await putNotices(store, rows.slice(0, half)); await putNotices(store, rows.slice(half));
  }
}
export class PgWsStore implements WsStore {
  constructor(private db: Db, private store: Store) {}
  async tx<T>(actor: Actor, now: number, work: (t: WsTx) => Promise<T>, opts: WsTxOptions = {}): Promise<T> {
    const store = this.store; const notices: Told[] = []; const done: Committed[] = [];
    const by = isUuid(actor.id) ? actor.id : null; // the record's last writer (null for someone without an account); the database sets it again (0025)
    const track = new Tracker(); const readOnly = opts.readOnly === true;
    try {
      const out = await this.db.tx({ tenantId: actor.tenantId, userId: actor.id }, async (q: Tx) => {
        const t: WsTx = {
          actor, now,
          async get<R>(kind: string, id: string) {
            checkKind(kind);
            const r = readOnly // paging phase 2: a read-only snapshot takes no row lock (the database refuses one there)
              ? await q.query(`${SEL} where w.tenant_id = $1 and w.kind = $2 and w.id = $3 and w.deleted_ms is null`, [actor.tenantId, kind, id])
              : await q.query(`${SEL} where w.tenant_id = $1 and w.kind = $2 and w.id = $3 and w.deleted_ms is null for update of w`, [actor.tenantId, kind, id]);
            if (r[0]) track.read(kind, id);
            return r[0] ? recOf<R>(r[0]) : null;
          },
          async list<R>(kind: string) {
            checkKind(kind);
            const all = await q.query(`${SEL} where w.tenant_id = $1 and w.kind = $2 and w.deleted_ms is null order by w.created_ms, w.id limit $3`, [actor.tenantId, kind, WS_LIST_LIMIT + 1]);
            if (all.length > WS_LIST_LIMIT) { actor.capped?.add(kind); logCapped(actor, kind); } // one more than the limit was there: the list is cut (phase 3c-1c)
            const r = all.slice(0, WS_LIST_LIMIT);
            track.list(kind, r.map((x) => String(x.id)));
            return r.map((x) => recOf<R>(x));
          },
          async getMany<R>(kind: string, ids: readonly string[]) {
            checkKind(kind);
            const want = [...new Set(ids.filter((x) => typeof x === "string" && x.length > 0 && x.length <= 160))]; const rows: Record<string, unknown>[] = [];
            for (let i = 0; i < want.length; i += MANY_CHUNK) {
              rows.push(...await q.query(`${SEL} where w.tenant_id = $1 and w.kind = $2 and w.deleted_ms is null and w.id = any($3::text[]) order by w.created_ms, w.id collate "C"`,
                [actor.tenantId, kind, want.slice(i, i + MANY_CHUNK)]));
            }
            rows.sort((a, b) => Number(a.created_ms) - Number(b.created_ms) || cmpC(String(a.id), String(b.id))); // one order across chunks
            track.list(kind, rows.map((x) => String(x.id)));
            return rows.map((x) => recOf<R>(x));
          },
          async find<R>(kind: string, where: Where, opts: FindOptions = {}) {
            checkKind(kind); const limit = clampInt(opts.limit, 1, FIND_LIMIT_MAX, FIND_MAX); const c = compileWhere(kind, where, 4);
            const args = [actor.tenantId, kind, limit + 1, ...c.args];
            const r = opts.order === "desc"
              ? await q.query(`${SEL} where w.tenant_id = $1 and w.kind = $2 and w.deleted_ms is null${c.sql} order by w.created_ms desc, w.id collate "C" desc limit $3`, args)
              : await q.query(`${SEL} where w.tenant_id = $1 and w.kind = $2 and w.deleted_ms is null${c.sql} order by w.created_ms, w.id collate "C" limit $3`, args);
            if (r.length > limit) throw new WsTooLarge("find", kind, limit);
            track.list(kind, r.map((x) => String(x.id)));
            return r.map((x) => recOf<R>(x));
          },
          async exists(kind, where) {
            checkKind(kind); const c = compileWhere(kind, where, 3);
            const r = await q.query<{ x: boolean }>(`select exists (select 1 from ws_records w where w.tenant_id = $1 and w.kind = $2 and w.deleted_ms is null${c.sql}) as x`, [actor.tenantId, kind, ...c.args]);
            return r[0]?.x === true;
          },
          async count(kind, where = {}) {
            checkKind(kind); const c = compileWhere(kind, where, 3);
            const r = await q.query<{ n: string }>(`select count(*) as n from ws_records w where w.tenant_id = $1 and w.kind = $2 and w.deleted_ms is null${c.sql}`, [actor.tenantId, kind, ...c.args]);
            return Number(r[0]?.n ?? 0);
          },
          async scan<R>(kind: string, where: Where, fn: ScanFn<R>, opts: ScanOptions = {}) {
            checkKind(kind); if (opts.only && opts.order !== "desc") throw new Error("scan: only reads newest first");
            const c = compileWhere(kind, where, opts.only ? 7 : 6);
            const batch = clampInt(opts.batch, 1, 1000, SCAN_BATCH); const max = clampInt(opts.max, 1, 1_000_000, SCAN_MAX);
            let seen = 0; let after: [string, string] | null = cursorArgs(opts.after);
            for (;;) {
              const ask = Math.min(batch, max - seen + 1); const args = [actor.tenantId, kind, ask, after?.[0] ?? null, after?.[1] ?? null, ...(opts.only ? [opts.only] : []), ...c.args];
              const r = opts.only
                ? await q.query(`select r.id, (select jsonb_object_agg(p, r.data #> string_to_array(p, '.')) from unnest($6::text[]) p) as data, r.version, r.created_ms, r.created_by,
                      r.created_backfilled, r.updated_ms, r.updated_by, r.created_name, r.updated_name from (${SEL} where w.tenant_id = $1 and w.kind = $2 and w.deleted_ms is null
                    and ($4::bigint is null or w.created_ms < $4 or (w.created_ms = $4 and w.id collate "C" < $5::text))${c.sql} order by w.created_ms desc, w.id collate "C" desc limit $3) r
                    order by r.created_ms desc, r.id collate "C" desc`, args)
                : opts.order === "desc"
                ? await q.query(`${SEL} where w.tenant_id = $1 and w.kind = $2 and w.deleted_ms is null
                    and ($4::bigint is null or w.created_ms < $4 or (w.created_ms = $4 and w.id collate "C" < $5::text))${c.sql} order by w.created_ms desc, w.id collate "C" desc limit $3`, args)
                : await q.query(`${SEL} where w.tenant_id = $1 and w.kind = $2 and w.deleted_ms is null
                    and ($4::bigint is null or w.created_ms > $4 or (w.created_ms = $4 and w.id collate "C" > $5::text))${c.sql} order by w.created_ms, w.id collate "C" limit $3`, args);
              if (seen + r.length > max) throw new WsTooLarge("scan", kind, max);
              if (!r.length) return seen;
              seen += r.length; const last = r[r.length - 1]; after = [String(last.created_ms), String(last.id)];
              track.list(kind, r.map((x) => String(x.id)));
              if ((await fn(r.map((x) => (opts.only ? cutRec(recOf<R>(x)) : recOf<R>(x))))) === false || r.length < ask) return seen;
            }
          },
          async page<R>(kind: string, where: Where, opts: PageOptions = {}) {
            checkKind(kind); const after = cursorArgs(opts.after); const c = compileWhere(kind, where, after ? 6 : 4);
            const limit = clampInt(opts.limit, 1, PAGE_MAX, PAGE_DEFAULT); const desc = opts.sort === "desc";
            // one more than the page (whether more follow); the keyset as a row comparison, which the paging index (0028) answers directly
            const args = after ? [actor.tenantId, kind, limit + 1, after[0], after[1], ...c.args] : [actor.tenantId, kind, limit + 1, ...c.args];
            const r = after
              ? desc
                ? await q.query(`${SEL} where w.tenant_id = $1 and w.kind = $2 and w.deleted_ms is null
                    and (w.created_ms, w.id collate "C") < ($4::bigint, $5::text)${c.sql} order by w.created_ms desc, w.id collate "C" desc limit $3`, args)
                : await q.query(`${SEL} where w.tenant_id = $1 and w.kind = $2 and w.deleted_ms is null
                    and (w.created_ms, w.id collate "C") > ($4::bigint, $5::text)${c.sql} order by w.created_ms, w.id collate "C" limit $3`, args)
              : desc
                ? await q.query(`${SEL} where w.tenant_id = $1 and w.kind = $2 and w.deleted_ms is null${c.sql} order by w.created_ms desc, w.id collate "C" desc limit $3`, args)
                : await q.query(`${SEL} where w.tenant_id = $1 and w.kind = $2 and w.deleted_ms is null${c.sql} order by w.created_ms, w.id collate "C" limit $3`, args);
            const rows = r.slice(0, limit); const last = rows[rows.length - 1];
            track.list(kind, rows.map((x) => String(x.id)));
            return { rows: rows.map((x) => recOf<R>(x)), next: r.length > limit && last ? { createdMs: Number(last.created_ms), id: String(last.id) } : null };
          },
          async countBy(kind, where, field) {
            checkKind(kind); const group = groupField(kind, field); const c = compileWhere(kind, where, 4);
            const r = await q.query<{ v: unknown; n: string }>(`select ${group.sql} as v, count(*) as n from ws_records w where w.tenant_id = $1 and w.kind = $2 and w.deleted_ms is null${c.sql} group by 1 limit $3`,
              [actor.tenantId, kind, COUNT_BY_MAX + 1, ...c.args]);
            if (r.length > COUNT_BY_MAX) throw new WsTooLarge("countBy", kind, COUNT_BY_MAX);
            return r.map((x) => ({ value: typeof x.v === "string" || typeof x.v === "boolean" ? x.v : null, n: Number(x.n) })).sort(byGroup);
          },
          async countMany(kind, where, named) {
            checkKind(kind); const keys = countNames(named); const c = compileWhere(kind, where, 3); const args: unknown[] = [actor.tenantId, kind, ...c.args];
            // each named count is `count(*) filter (where true <compiled where>)`, its values numbered after the ones before; aliases n0, n1, ...
            // A count with no conditions is the total, and one asked twice (a KPI that is also a tab) is computed once: each costs a pass of
            // JSON reads over every record.
            const col: string[] = []; const once = new Map<string, string>(); let counts = "";
            for (const [i, k] of keys.entries()) {
              const x = compileWhere(kind, named[k], args.length + 1); const same = JSON.stringify(named[k]);
              if (!x.sql) { col.push("total"); continue; }
              const had = once.get(same); if (had) { col.push(had); continue; }
              args.push(...x.args); counts += `, count(*) filter (where true${x.sql}) as n${i}`; once.set(same, `n${i}`); col.push(`n${i}`);
            }
            const r = await q.query(`select count(*) as total${counts} from ws_records w where w.tenant_id = $1 and w.kind = $2 and w.deleted_ms is null${c.sql}`, args);
            const row = r[0] ?? {};
            return { total: Number(row.total ?? 0), counts: Object.fromEntries(keys.map((k, i) => [k, Number(row[col[i]] ?? 0)])) };
          },
          async insert(kind, id, data) {
            checkKind(kind);
            const r = await q.query(`insert into ws_records (tenant_id, kind, id, data, created_ms, updated_ms, updated_by) values ($1, $2, $3, $4, $5, $5, $6)
              on conflict (tenant_id, kind, id) do nothing returning id`, [actor.tenantId, kind, id, JSON.stringify(data), now, by]);
            if (!r.length) throw new WsConflict("That id is already taken. Reload and try again.");
            track.write(kind, id, null, structuredClone(data));
          },
          async update(kind, id, data, version) { // the copy it replaces comes back, for the entry's changes
            const r = await q.query(`with old as (select data from ws_records where tenant_id = $1 and kind = $2 and id = $3 and version = $7 and deleted_ms is null for update)
              update ws_records w set data = $4, version = w.version + 1, updated_ms = $5, updated_by = $6 from old
              where w.tenant_id = $1 and w.kind = $2 and w.id = $3 and w.version = $7 and w.deleted_ms is null returning old.data as before`, [actor.tenantId, kind, id, JSON.stringify(data), now, by, version]);
            if (!r.length) throw new WsConflict("Someone changed this record meanwhile. Reload and try again.");
            track.write(kind, id, r[0].before, structuredClone(data));
          },
          async remove(kind, id, version) {
            const r = await q.query(`update ws_records set deleted_ms = $4, version = version + 1, updated_ms = $4, updated_by = $5
              where tenant_id = $1 and kind = $2 and id = $3 and version = $6 and deleted_ms is null returning data`, [actor.tenantId, kind, id, now, by, version]);
            if (!r.length) throw new WsConflict("Someone changed this record meanwhile. Reload and try again.");
            track.write(kind, id, r[0].data, null);
          },
          async next(kind, start) {
            checkKind(kind);
            const r = await q.query<{ n: string }>(`insert into ws_counters (tenant_id, kind, n) values ($1, $2, $3 + 1)
              on conflict (tenant_id, kind) do update set n = greatest(ws_counters.n, $3) + 1 returning n`, [actor.tenantId, kind, start]);
            return Number(r[0].n);
          },
          async counted(kind) {
            checkKind(kind); const r = await q.query<{ n: string }>("select n from ws_counters where tenant_id = $1 and kind = $2", [actor.tenantId, kind]); return Number(r[0]?.n ?? 0);
          },
          async audit(action, target, cat, system, extra) {
            const e = entry(actor, now, action, target, cat, system, { ...track.claim(action, target, extra), onBehalfOf: extra?.onBehalfOf });
            await q.query(auditSql, auditArgs(e));
            done.push({ ...committedOf(e, extra?.hook), target });
          },
          async request(a) {
            const r = await q.query<{ id: string }>(`insert into approvals (tenant_id, kind, title, subject_ref, payload, needs, approver_roles, forbid, requested_by, created_ms, expires_ms, domain)
              values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, 'ws') returning id`,
              [actor.tenantId, a.kind, a.title.slice(0, 300), a.subject, JSON.stringify(a.payload), a.needs, a.approverRoles, a.forbid.filter(isUuid), actor.id, now, now + a.ttlMs]);
            await q.query(auditSql, auditArgs(entry(actor, now, `approval.${a.kind}.requested`, `${a.title} (${r[0].id})`, "Approval", false, track.claim(`approval.${a.kind}.requested`, `${a.title} (${r[0].id})`, { record: approvalRecord(a) }))));
            return (await loadApprovals(q, actor.tenantId, r[0].id, [a.kind]))[0];
          },
          approvals: (kinds) => loadApprovals(q, actor.tenantId, undefined, kinds),
          async approval(id, kinds) { return /^[0-9a-f-]{36}$/i.test(id) ? (await loadApprovals(q, actor.tenantId, id, kinds))[0] ?? null : null; },
          approvalsById: (ids, kinds) => loadWsApprovalsById(q, actor.tenantId, ids, kinds),
          pendingApprovals: (kinds, expired, limit) => loadWsPendingApprovals(q, actor.tenantId, kinds, expired, now, limit),
          async vote(id, reason) {
            try { await q.query("insert into approval_votes (approval_id, by_user, at_ms, reason) values ($1, $2, $3, $4)", [id, actor.id, now, reason]); }
            catch (e) { if (e instanceof UpstreamError && e.code === "42501") throw new WsRefused("Segregation of duties: you cannot approve this request."); throw e; } // the database's own guard (0003)
          },
          async setApproval(id, status, reason) { if (status === "Rejected" && isUuid(actor.id)) await q.query(REJECT_SQL, [id, reason ?? null, actor.id]); else await q.query("update approvals set status = $2, decided_reason = coalesce($3, decided_reason) where id = $1", [id, status, reason ?? null]); },
          async forbidApprover(id, userId) { if (isUuid(userId)) await q.query("update approvals set forbid = array_append(forbid, $2::uuid) where id = $1 and status = 'Pending' and not ($2::uuid = any (forbid))", [id, userId]); },
          async activeRoles(ids) {
            const ask = [...new Set(ids)].filter(isUuid); if (!ask.length) return new Map();
            const r = await q.query<{ user_id: string; role: string }>("select user_id, role from memberships where tenant_id = $1 and user_id = any($2::uuid[]) and status = 'Active'", [actor.tenantId, ask]);
            return new Map(r.map((x) => [x.user_id, x.role]));
          },
          async notify(userId, text, link, max) { if (isUuid(userId)) addNotice(notices, userId, text, link, max); }, // sent only once the change has committed
          async auditPage(before, limit) {
            const r = await q.query(`select chain_n, at_ms, actor, action, target, cat, hash, prev_hash, hash_v, pii_hash, redacted_ms, on_behalf_of from audit_log where tenant_id = $1 and chain_n is not null
              and ($2::bigint is null or chain_n < $2) order by chain_n desc limit $3`, [actor.tenantId, before, Math.min(500, Math.max(1, limit))]);
            return r.map(companyEntryOf);
          },
          async auditPeriod(fromMs, toMs, before, limit) {
            const r = await q.query(`select chain_n, at_ms, actor, action, target, cat, hash, prev_hash, hash_v, pii_hash, redacted_ms, on_behalf_of from audit_log where tenant_id = $1 and chain_n is not null and at_ms >= $2 and at_ms < $3
              and ($4::bigint is null or chain_n < $4) order by chain_n desc limit $5`, [actor.tenantId, fromMs, toMs, before, Math.min(500, Math.max(1, limit))]);
            return r.map(companyEntryOf);
          },
          async auditVerify() { const r = await q.query<{ v: string | null }>("select public.company_audit_verify() as v"); return r[0]?.v == null ? null : Number(r[0].v); },
          async auditHead() { const r = await q.query<{ h: { scope: string; n: number; hash: string } }>("select public.company_audit_head() as h"); return { scope: String(r[0].h.scope), n: Number(r[0].h.n), hash: String(r[0].h.hash), at: isoUtc(now) }; },
          async auditCheck(expect) { const r = await q.query<{ c: Record<string, unknown> }>("select public.company_audit_check($1, $2) as c", [expect?.n ?? null, expect?.hash ?? null]); return chainCheckOf(r[0].c); },
          async recordAudit(x) {
            checkKind(x.kind);
            const r = await q.query(`select chain_n, at_ms, actor, actor_id, action, target, cat, on_behalf_of, changes, record_kind, record_id, hash_v, redacted_ms from audit_log
              where tenant_id = $1 and chain_n is not null and ($6::bigint is null or chain_n < $6) and (
                (record_kind = $2 and record_id = $3)
                or (hash_v < 3 and cardinality($5::text[]) > 0 and target ~ $4 and action like any ($5::text[]))
                or ($7 and record_kind = 'fw-req' and (changes -> 'controls' -> 'from' ? $3 or changes -> 'controls' -> 'to' ? $3)))
              order by chain_n desc limit $8`,
            [actor.tenantId, x.kind, x.id, legacyRe(x.id), x.legacy.map((p) => `${p}%`), x.before, !!x.mappedControl, Math.min(200, Math.max(1, x.limit))]);
            return r.map((e) => ({ chainN: Number(e.chain_n), at: Number(e.at_ms), actor: String(e.actor), actorId: e.actor_id == null ? null : String(e.actor_id), action: String(e.action), target: String(e.target), cat: String(e.cat),
              onBehalfOf: e.on_behalf_of == null ? null : String(e.on_behalf_of), changes: (e.changes ?? null) as RecordAuditEntry["changes"], recordKind: e.record_kind == null ? null : String(e.record_kind), recordId: e.record_id == null ? null : String(e.record_id),
              v: Number(e.hash_v ?? 1), ...(e.redacted_ms != null ? { redacted: true } : {}) }));
          },
        };
        return work(versioned(readOnly ? readOnlyTx(t) : t));
      }, { readOnly });
      const rows = noticeRows(notices, now, actor.tenantId);
      for (let i = 0; i < rows.length; i += NOTICE_CHUNK) await putNotices(store, rows.slice(i, i + NOTICE_CHUNK));
      actor.committed?.push(...done);
      return out;
    } catch (e) {
      if (e instanceof UpstreamError && (e.code === "40001" || e.code === "40P01" || e.code === "23505")) throw new WsConflict("Someone changed this record meanwhile. Reload and try again.");
      throw e;
    }
  }
}

export { cmpC }; // code-point order, as the database's "C" collation (fields.ts)
const byCreated = (a: { createdAt: number; id: string }, b: { createdAt: number; id: string }) => a.createdAt - b.createdAt || cmpC(a.id, b.id);
const byRow = (a: { created: number; id: string }, b: { created: number; id: string }) => a.created - b.created || cmpC(a.id, b.id);
/** A stand-in row, with the stamps the database keeps (0008, 0025). */
interface MemRow { tenantId: string; kind: string; id: string; data: unknown; version: number; created: number; createdBy?: string | null; updated?: number; updatedBy?: string | null; deleted?: number; backfilled?: boolean }
/** In-memory workspace storage for the server tests. A unit of work that throws leaves nothing behind (its company's state is restored). */
export class MemoryWsStore implements WsStore {
  private st = {
    rows: new Map<string, MemRow>(),
    counters: new Map<string, number>(),
    requests: [] as (ApprovalRow & { tenantId: string; forbidIds: string[] })[],
  };
  get rows() { return this.st.rows; }
  constructor(private store: Store) { (store as MemoryStore).workspaceRequests = () => this.st.requests; }
  private key = (t: string, k: string, i: string) => `${t}\u0000${k}\u0000${i}`;
  async tx<T>(actor: Actor, now: number, work: (t: WsTx) => Promise<T>, opts: WsTxOptions = {}): Promise<T> {
    const st = this.st; const key = this.key; const team = () => (this.store as MemoryStore).teamRequests?.() ?? []; // one table in the database
    const snap = { rows: structuredClone([...st.rows]), counters: new Map(st.counters), requests: structuredClone(st.requests), team: team().map((r) => ({ r, status: r.status })), log: (this.store as unknown as { auditLog: AuditRow[] }).auditLog.length };
    const store = this.store;
    const person = async (id: string) => (await store.profileById(id))?.person ?? "";
    const pending: AuditRow[] = []; const hooks = new Map<AuditRow, HookFact>(); const pending2: Told[] = [];
    const track = new Tracker(); const by = isUuid(actor.id) ? actor.id : null; // as the database's stamp trigger (0025): the session's person
    const nameOf = async (id: string | null | undefined) => (id ? (await store.profileById(id))?.person ?? null : null);
    /** The company's audit log in the stand-in (MemoryStore), oldest first: numbered in order, with its own hashes. */
    const memoryLog = (): CompanyAuditEntry[] => {
      const ms = store as unknown as MemoryStore;
      return ms.auditLog.filter((e) => e.tenantId === actor.tenantId)
        .map((e, i) => { const s = ms.sealOfEntry?.(e); return { chainN: s?.n ?? i + 1, at: e.at, actor: e.actor, action: e.action, target: e.target, cat: e.cat, hash: s?.hash ?? "", prevHash: s?.prev ?? "", ...(e.onBehalfOf ? { onBehalfOf: e.onBehalfOf } : {}) }; });
    };
    /** This company's records of `kind`, not removed, that pass `test`, in (created, id) order with ids compared by code point ("C"). */
    const matching = (kind: string, test: (data: Record<string, unknown>, id: string) => boolean) => [...st.rows.values()]
      .filter((r) => r.tenantId === actor.tenantId && r.kind === kind && !r.deleted && test(r.data && typeof r.data === "object" && !Array.isArray(r.data) ? r.data as Record<string, unknown> : {}, r.id))
      .sort(byRow);
    const recOfRow = async <R,>(r: MemRow): Promise<Rec<R>> => ({
      id: r.id, data: structuredClone(r.data) as R, version: r.version, stamps: { createdAt: isoUtc(r.created), createdBy: r.createdBy ?? null, createdByName: await nameOf(r.createdBy),
        updatedAt: isoUtc(r.updated ?? r.created), updatedBy: r.updatedBy ?? null, updatedByName: await nameOf(r.updatedBy), backfilled: !!r.backfilled } });
    const t: WsTx = {
      actor, now,
      async get<R>(kind: string, id: string) { const r = st.rows.get(key(actor.tenantId, kind, id)); if (!r || r.deleted) return null; track.read(kind, id); return recOfRow<R>(r); },
      async list<R>(kind: string) {
        const all = [...st.rows.values()].filter((r) => r.tenantId === actor.tenantId && r.kind === kind && !r.deleted).sort((a, b) => a.created - b.created || a.id.localeCompare(b.id));
        if (all.length > WS_LIST_LIMIT) { actor.capped?.add(kind); logCapped(actor, kind); } // as the database's list: the first WS_LIST_LIMIT records
        const rows = all.slice(0, WS_LIST_LIMIT);
        const out: Rec<R>[] = []; for (const r of rows) out.push(await recOfRow<R>(r));
        track.list(kind, out.map((r) => r.id)); return out;
      },
      async getMany<R>(kind: string, ids: readonly string[]) {
        checkKind(kind); const want = new Set(ids.filter((x) => typeof x === "string"));
        const out: Rec<R>[] = []; for (const r of matching(kind, (_d, id) => want.has(id))) out.push(await recOfRow<R>(r));
        track.list(kind, out.map((r) => r.id)); return out;
      },
      async find<R>(kind: string, where: Where, opts: FindOptions = {}) {
        checkKind(kind); const limit = clampInt(opts.limit, 1, FIND_LIMIT_MAX, FIND_MAX); const c = compileWhere(kind, where, 4);
        const rows = matching(kind, c.test); if (opts.order === "desc") rows.reverse();
        if (rows.length > limit) throw new WsTooLarge("find", kind, limit);
        const out: Rec<R>[] = []; for (const r of rows) out.push(await recOfRow<R>(r));
        track.list(kind, out.map((r) => r.id)); return out;
      },
      async exists(kind, where) { checkKind(kind); const c = compileWhere(kind, where, 3); return matching(kind, c.test).length > 0; },
      async count(kind, where = {}) { checkKind(kind); const c = compileWhere(kind, where, 3); return matching(kind, c.test).length; },
      async scan<R>(kind: string, where: Where, fn: ScanFn<R>, opts: ScanOptions = {}) {
        checkKind(kind); if (opts.only && opts.order !== "desc") throw new Error("scan: only reads newest first");
        const c = compileWhere(kind, where, 6);
        const batch = clampInt(opts.batch, 1, 1000, SCAN_BATCH); const max = clampInt(opts.max, 1, 1_000_000, SCAN_MAX);
        const from = cursorArgs(opts.after); let seen = 0; let after: { created: number; id: string } | null = from ? { created: Number(from[0]), id: from[1] } : null; const desc = opts.order === "desc";
        for (;;) { // as the database: each batch is read anew after the last one's (created, id), so changes made by `fn` are seen as there
          const ask = Math.min(batch, max - seen + 1); const last = after;
          const rows = matching(kind, c.test).filter((r) => !last || (desc ? byRow(r, last) < 0 : byRow(r, last) > 0));
          if (desc) rows.reverse();
          const page = rows.slice(0, ask);
          if (seen + page.length > max) throw new WsTooLarge("scan", kind, max);
          if (!page.length) return seen;
          seen += page.length; after = page[page.length - 1];
          const out: Rec<R>[] = []; for (const r of page) { const x = await recOfRow<R>(r); out.push(opts.only ? cutRec(x, cutTo(opts.only, x.data)) : x); }
          track.list(kind, out.map((r) => r.id));
          if ((await fn(out)) === false || page.length < ask) return seen;
        }
      },
      async page<R>(kind: string, where: Where, opts: PageOptions = {}) {
        checkKind(kind); const c = compileWhere(kind, where, 6);
        const limit = clampInt(opts.limit, 1, PAGE_MAX, PAGE_DEFAULT); const from = cursorArgs(opts.after); const desc = opts.sort === "desc";
        const last = from ? { created: Number(from[0]), id: from[1] } : null;
        const rows = matching(kind, c.test).filter((r) => !last || (desc ? byRow(r, last) < 0 : byRow(r, last) > 0));
        if (desc) rows.reverse();
        const page = rows.slice(0, limit); const end = page[page.length - 1];
        const out: Rec<R>[] = []; for (const r of page) out.push(await recOfRow<R>(r));
        track.list(kind, out.map((r) => r.id));
        return { rows: out, next: rows.length > limit && end ? { createdMs: end.created, id: end.id } : null };
      },
      async countBy(kind, where, field) {
        checkKind(kind); const group = groupField(kind, field); const c = compileWhere(kind, where, 4); const n = new Map<string | boolean | null, number>();
        for (const r of matching(kind, c.test)) { const v = groupValue(group, r.data && typeof r.data === "object" && !Array.isArray(r.data) ? r.data as Record<string, unknown> : {}, r.id); n.set(v, (n.get(v) ?? 0) + 1); }
        if (n.size > COUNT_BY_MAX) throw new WsTooLarge("countBy", kind, COUNT_BY_MAX);
        return [...n].map(([value, k]) => ({ value, n: k })).sort(byGroup);
      },
      async countMany(kind, where, named) {
        checkKind(kind); const keys = countNames(named); const base = compileWhere(kind, where, 3); const tests = keys.map((k) => compileWhere(kind, named[k], 1).test);
        const counts = keys.map(() => 0); let total = 0;
        for (const r of matching(kind, base.test)) {
          const d = r.data && typeof r.data === "object" && !Array.isArray(r.data) ? r.data as Record<string, unknown> : {}; total++;
          tests.forEach((t, i) => { if (t(d, r.id)) counts[i]++; });
        }
        return { total, counts: Object.fromEntries(keys.map((k, i) => [k, counts[i]])) };
      },
      async insert(kind, id, data) {
        checkKind(kind); const k = key(actor.tenantId, kind, id); if (st.rows.has(k)) throw new WsConflict("That id is already taken. Reload and try again.");
        st.rows.set(k, { tenantId: actor.tenantId, kind, id, data: structuredClone(data), version: 1, created: now, createdBy: by, updated: now, updatedBy: by }); track.write(kind, id, null, structuredClone(data));
      },
      async update(kind, id, data, version) {
        const r = st.rows.get(key(actor.tenantId, kind, id)); if (!r || r.deleted || r.version !== version) throw new WsConflict("Someone changed this record meanwhile. Reload and try again.");
        const before = r.data; r.data = structuredClone(data); r.version += 1; r.updated = Math.max(now, r.updated ?? r.created); r.updatedBy = by; track.write(kind, id, before, structuredClone(data));
      },
      async remove(kind, id, version) {
        const r = st.rows.get(key(actor.tenantId, kind, id)); if (!r || r.deleted || r.version !== version) throw new WsConflict("Someone changed this record meanwhile. Reload and try again.");
        r.deleted = now; r.version += 1; r.updated = Math.max(now, r.updated ?? r.created); r.updatedBy = by; track.write(kind, id, r.data, null);
      },
      async next(kind, start) { const k = `${actor.tenantId}\u0000${kind}`; const n = Math.max(st.counters.get(k) ?? 0, start) + 1; st.counters.set(k, n); return n; },
      async counted(kind) { return st.counters.get(`${actor.tenantId}\u0000${kind}`) ?? 0; },
      async audit(action, target, cat, system, extra) { const e = entry(actor, now, action, target, cat, system, { ...track.claim(action, target, extra), onBehalfOf: extra?.onBehalfOf }); if (extra?.hook) hooks.set(e, extra.hook); pending.push(e); },
      async request(a) {
        const id = randomUUID();
        const row = { tenantId: actor.tenantId, forbidIds: a.forbid, id, kind: a.kind, title: a.title, subject: a.subject, payload: a.payload, needs: a.needs, approverRoles: a.approverRoles, forbid: a.forbid,
          requestedBy: actor.id, requestedByName: actor.name, status: "Pending" as ApprovalStatus, createdAt: now, expiresAt: now + a.ttlMs, votes: [] };
        st.requests.unshift(row); pending.push(entry(actor, now, `approval.${a.kind}.requested`, `${a.title} (${id})`, "Approval", false, track.claim(`approval.${a.kind}.requested`, `${a.title} (${id})`, { record: approvalRecord(a) })));
        return structuredClone(row);
      },
      async approvals(kinds) { return structuredClone(st.requests.filter((r) => r.tenantId === actor.tenantId && kinds.includes(r.kind)).slice(0, 200)); }, // as the database: the newest 200
      async approval(id, kinds) { const r = st.requests.find((x) => x.id === id && x.tenantId === actor.tenantId && kinds.includes(x.kind)); return r ? structuredClone(r) : null; },
      async approvalsById(ids, kinds) {
        const want = new Set(ids.filter((x) => typeof x === "string").map((x) => x.toLowerCase()));
        return structuredClone(st.requests.filter((r) => r.tenantId === actor.tenantId && kinds.includes(r.kind) && want.has(r.id.toLowerCase())).sort(byCreated));
      },
      async pendingApprovals(kinds, expired, limit) {
        return structuredClone([...st.requests, ...team()].filter((r) => r.tenantId === actor.tenantId && (kinds === null || kinds.includes(r.kind)) && r.status === "Pending" && (expired ? r.expiresAt <= now : r.expiresAt > now))
          .sort(byCreated).slice(0, Math.max(1, Math.min(10_000, Math.floor(limit)))));
      },
      async vote(id, reason) {
        const r = st.requests.find((x) => x.id === id)!;
        if (r.requestedBy === actor.id || r.forbidIds.includes(actor.id)) throw new WsRefused("Segregation of duties: you cannot approve this request."); // the database trigger's rule
        r.votes.push({ by: actor.id, byName: await person(actor.id), at: now, reason });
      },
      async setApproval(id, status, reason) { const r = [...st.requests, ...team()].find((x) => x.id === id)!; r.status = status; if (reason) r.decidedReason = reason; if (status === "Rejected" && actor.id) r.rejectedBy = await person(actor.id); },
      async forbidApprover(id, userId) { const r = st.requests.find((x) => x.id === id)!; if (r.status !== "Pending" || r.forbid.includes(userId)) return; r.forbid = [...r.forbid, userId]; r.forbidIds = r.forbid; },
      async activeRoles(ids) { return new Map(((store as MemoryStore).memberRoles?.(actor.tenantId) ?? []).filter((m) => ids.includes(m.userId)).map((m) => [m.userId, m.role])); },
      async notify(userId, text, link, max) { addNotice(pending2, userId, text, link, max); },
      async auditPage(before, limit) { return memoryLog().filter((x) => before == null || x.chainN < before).reverse().slice(0, limit); },
      async auditPeriod(fromMs, toMs, before, limit) { return memoryLog().filter((x) => x.at >= fromMs && x.at < toMs && (before == null || x.chainN < before)).reverse().slice(0, Math.min(500, Math.max(1, limit))); },
      async auditVerify() { return (store as unknown as MemoryStore).auditStatus?.(actor.tenantId).firstBad ?? null; },
      async auditHead() { const h = (store as unknown as MemoryStore).auditHead?.(actor.tenantId) ?? { n: 0, hash: "0".repeat(64) }; return { scope: actor.tenantId, ...h, at: isoUtc(now) }; },
      async auditCheck(expect) { return (store as unknown as MemoryStore).auditStatus(actor.tenantId, expect); },
      async recordAudit(x) { // as the database: the record's own entries, entries from before 0024 (`legacyV`) by their text, and mappings naming a control
        checkKind(x.kind); const ms = store as unknown as MemoryStore; const re = new RegExp(legacyRe(x.id));
        const hit = (e: AuditRow) => (e.recordKind === x.kind && e.recordId === x.id)
          || (!!e.legacyV && x.legacy.some((p) => e.action.startsWith(p)) && re.test(e.target))
          || (!!x.mappedControl && e.recordKind === "fw-req" && [e.changes?.controls?.from, e.changes?.controls?.to].some((v) => Array.isArray(v) && v.includes(x.id)));
        return ms.auditLog.filter((e) => e.tenantId === actor.tenantId).map((e, i) => ({ e, n: ms.sealOfEntry?.(e)?.n ?? i + 1 }))
          .filter(({ e, n }) => hit(e) && (x.before == null || n < x.before)).reverse().slice(0, Math.min(200, Math.max(1, x.limit)))
          .map(({ e, n }) => ({ chainN: n, at: e.at, actor: e.actor, actorId: e.actorId ?? null, action: e.action, target: e.target, cat: e.cat, onBehalfOf: e.onBehalfOf ?? null,
            changes: e.changes ?? null, recordKind: e.recordKind ?? null, recordId: e.recordId ?? null, v: e.legacyV ?? 3 }));
      },
    };
    try {
      connectionFree("a unit of work (d.ws.tx)"); // the stand-in holds the pool's connection for the work: nothing it awaits may take another (connGuard.ts)
      const out = await holding({ owner: null, what: "a workspace unit of work (d.ws.tx)", tenantId: actor.tenantId, userId: actor.id }, () => work(versioned(opts.readOnly === true ? readOnlyTx(t) : t)));
      for (const e of pending) await store.audit(e);
      await store.insertNotices(noticeRows(pending2, now, actor.tenantId));
      actor.committed?.push(...pending.map((e) => committedOf(e, hooks.get(e))));
      return out;
    } catch (e) {
      st.rows = new Map(snap.rows); st.counters = snap.counters; st.requests = snap.requests; for (const x of snap.team) x.r.status = x.status;
      rewindAudit(store, snap.log);
      throw e instanceof UpstreamError || e instanceof PassThrough || e instanceof SecondConnection ? e : upstream("db.tx", e); // as db.ts Db.tx: only these pass unchanged
    }
  }
}

/* EDGE-18: versioned edits. Every record the server reads carries its version as `_v` (so the screens know which copy they hold); `_v` is never
   stored. When the request names the version the person loaded (X-Record-Version, for the record whose id is in the path), the first change to
   that record compares it: a save made from an older copy is refused (409) instead of silently replacing a newer change. */
export { STALE_COPY };
/* WS7: every record also carries its server stamps as `_stamps` (clientStamps). Like `_v` they are never stored: a write drops them, so a
   time or a name sent by a browser is ignored (the database sets the real ones, 0025). */
const withVersion = <R,>(rec: Rec<R> | null): Rec<R> | null =>
  rec && rec.data && typeof rec.data === "object" && !Array.isArray(rec.data) ? { ...rec, data: { ...(rec.data as object), _v: rec.version, ...(rec.stamps ? { _stamps: clientStamps(rec.stamps) } : {}) } as R } : rec;
const withoutVersion = (data: object): object => {
  if (!data || typeof data !== "object" || Array.isArray(data) || (!("_v" in data) && !("_stamps" in data))) return data;
  const { _v, _stamps, ...rest } = data as Record<string, unknown>; void _v; void _stamps; return rest;
};
/** BP-037: kinds written once and never changed or removed by the server (the database refuses it too, 0049; the timeline and the breach decisions of
 *  incidents, 0053). Only the retention purge, a
 *  company's deletion and a person's erasure touch them, inside the database. */
const APPEND_ONLY = new Set(["trust-nda-acceptance", "incident-event", "incident-decision"]);
const writable = (kind: string) => { if (APPEND_ONLY.has(kind)) throw new WsRefused("This record is kept as it was written and cannot be changed.", 403); };
export function versioned(t: WsTx): WsTx {
  const check = (id: string, version: number) => {
    const ex = t.actor.expect; if (!ex || ex.done || ex.id !== id) return;
    ex.done = true; if (ex.version !== version) throw new WsConflict(STALE_COPY);
  };
  return {
    ...t,
    async get<R>(kind: string, id: string) { return withVersion(await t.get<R>(kind, id)); },
    async list<R>(kind: string) { return (await t.list<R>(kind)).map((r) => withVersion(r)!); },
    /* paging phase 1a: the targeted reads carry `_v` and `_stamps` too (spreading `t` would not wrap them) */
    async getMany<R>(kind: string, ids: readonly string[]) { return (await t.getMany<R>(kind, ids)).map((r) => withVersion(r)!); },
    async find<R>(kind: string, where: Where, opts?: FindOptions) { return (await t.find<R>(kind, where, opts)).map((r) => withVersion(r)!); },
    scan<R>(kind: string, where: Where, fn: ScanFn<R>, opts?: ScanOptions) { return t.scan<R>(kind, where, (b) => fn(b.map((r) => withVersion(r)!)), opts); },
    /* paging phase 2: a page's records carry `_v` and `_stamps` as every other read's */
    async page<R>(kind: string, where: Where, opts?: PageOptions) { const p = await t.page<R>(kind, where, opts); return { rows: p.rows.map((r) => withVersion(r)!), next: p.next }; },
    countBy: (kind, where, field) => t.countBy(kind, where, field),
    countMany: (kind, where, named) => t.countMany(kind, where, named),
    exists: (kind, where) => t.exists(kind, where),
    count: (kind, where) => t.count(kind, where),
    insert: (kind, id, data) => t.insert(kind, id, withoutVersion(data)),
    update: (kind, id, data, version) => { writable(kind); check(id, version); return t.update(kind, id, withoutVersion(data), version); },
    remove: (kind, id, version) => { writable(kind); check(id, version); return t.remove(kind, id, version); },
  };
}
