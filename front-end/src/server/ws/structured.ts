/* Server-only. Structured audit entries (phase 2, WS7; migration 0024): which record an entry is about, who the actor acted for by
   delegation, and what changed field by field. Every unit of work keeps a small tracker of the records it read and wrote (store.ts); when the
   route writes its audit entry, the tracker names the record and computes the changes from what was really stored before and after, so a
   route cannot claim a change it did not make and a change it made is not left out. A route may also name the record (or none) and add
   changes itself, for example a file served, an acknowledgement or an approval by delegation.

   Personal data: people are recorded by user id (fields ending in "Id" or "Ids"), never by name or email address; statuses, dates,
   severities, scores and control ids by value. Free text a person wrote (a not-applicable justification, a review note) may appear: the
   database keeps `changes` under the entry's salted personal-data hash, so erasing a person can rewrite it without breaking the chain
   (0024, docs/security/DATA_RETENTION.md). */
import type { AuditChanges } from "../types";

export interface RecordRef { kind: string; id: string }
/** The optional structured part of an audit entry. `record: null` says the entry is about no record (nothing is inferred). */
export interface AuditExtra { record?: RecordRef | null; /** the delegator's user id, when the actor acted by delegation */ onBehalfOf?: string | null; changes?: AuditChanges; /** What an outgoing webhook says of this change (server/ws/webhooks.ts), when the entry's text cannot; handed to the listeners after the commit, never stored */ hook?: HookFact }
/** A webhook event and the ids of the records it is about (never a name). */
export interface HookFact { event: string; records: string[] }

interface Kind {
  /** The actions about this kind of record (longest matching prefix wins when two kinds match). */
  actions: string[];
  /** The fields compared before and after a write: dotted paths; "x.*" compares each key of the object x. */
  keys: string[];
  /** A flat view of the stored record to compare instead (for records whose key facts are nested, such as a policy's versions). */
  derive?: (x: Record<string, unknown>) => Record<string, unknown>;
}
type Obj = Record<string, unknown>;
const arr = (v: unknown): Obj[] => (Array.isArray(v) ? (v.filter((x) => x && typeof x === "object") as Obj[]) : []);
/** A policy: its own fields, the working version's approver and effective date, and each version's status. */
const policyView = (p: Obj): Obj => {
  const vs = arr(p.versions); const w = vs.find((v) => ["Draft", "In review", "Approved"].includes(String(v.status))) ?? vs.find((v) => v.status === "Published");
  return { status: p.status, ownerId: p.ownerId, review: p.review, mappedControls: p.mappedControls, approverId: w?.approverId ?? null, effective: w?.effective ?? null,
    versions: Object.fromEntries(vs.map((v) => [String(v.ver), v.status])), exceptions: Object.fromEntries(arr(p.exceptions).map((x) => [String(x.id), x.status])) };
};
/** Evidence: its fields and review, and the names of its files. */
const evidenceView = (e: Obj): Obj => ({ name: e.name, type: e.type, ver: e.ver, review: e.review, controls: e.controls, files: arr(e.attachments).map((a) => a.name), reviewerId: (e.reviewer as Obj | undefined)?.userId ?? null });
/** WS4: an evidence request: its fields, and (phase 4c follow-up) the co-requesters still on it (not withdrawn or removed), by user id. */
const requestView = (x: Obj): Obj => ({ status: x.status, assigneeId: x.assigneeId, due: x.due, types: x.types, evidenceIds: x.evidenceIds, engagementId: x.engagementId ?? null,
  coRequesterIds: arr(x.coRequesters).filter((c) => !c.withdrawn && !c.removed).map((c) => c.userId) });
/** An audit engagement: its fields, and (owner decision 2026-12-06) the auditors assigned besides the lead whose assignment has not ended, by user id. */
const auditRecordView = (x: Obj): Obj => ({ ...x, assignedAuditorIds: arr((x.access as Obj | undefined)?.team).filter((m) => !m.endedAt).map((m) => m.auditorId) });
const GENERIC = ["status", "ownerId", "assigneeId", "sev", "severity", "dueDate", "due", "tier", "result", "stage"];
/** The record kinds that have a record page (and so an Activity tab), with their actions and key fields. Others get no record reference
 *  unless the route names one. */
export const RECORD_KINDS: Record<string, Kind> = {
  control: { actions: ["control.", "approval.control."], keys: ["status", "ownerId", "map.*"] },
  test: { actions: ["test."], keys: ["result", "controls", "cadence"] },
  evidence: { actions: ["evidence.", "approval.evidence."], keys: ["name", "type", "ver", "review.status", "review.byId", "controls", "files", "reviewerId"], derive: evidenceView },
  /* WS4: an evidence request (its actions are longer than evidence's "evidence.", so an entry about the request never names the evidence) */
  "evidence-request": { actions: ["evidence.request."], keys: ["status", "assigneeId", "due", "types", "evidenceIds", "coRequesterIds", "engagementId"], derive: requestView },
  policy: { actions: ["policy.", "approval.policy."], keys: ["status", "ownerId", "review", "mappedControls", "approverId", "effective", "versions.*", "exceptions.*"], derive: policyView },
  risk: { actions: ["risk.", "approval.risk."], keys: ["status", "review", "ownerId", "l", "i", "cl", "ci", "rl", "ri", "treat", "linked", "planned"] },
  issue: { actions: ["issue.", "approval.issue."], keys: ["status", "sev", "ownerId", "dueDate", "linkedControls", "linkedRisks"] },
  vendor: { actions: ["vendor.", "approval.vendor."], keys: ["status", "tier", "score", "gate", "nextReview"] },
  "vendor-questionnaire": { actions: ["vendor.questionnaire.", "vendor.portal."], keys: ["status"] },
  "vendor-request": { actions: ["vendor.request."], keys: ["status", "crit"] },
  audit: { actions: ["audit.", "approval.audit."], keys: ["stage", "populationsFrozen", "access.status", "access.auditorId", "access.until", "progress", "assignedAuditorIds"], derive: auditRecordView },
  fw: { actions: ["framework."], keys: ["scope", "snooze"] },
  "fw-req": { actions: ["framework.req."], keys: [] },
  "trust-resource": { actions: ["trust.resource.", "trust.visibility."], keys: ["access", "status", "name"] },
  "trust-request": { actions: ["trust.access."], keys: ["status"] },
  questionnaire: { actions: ["questionnaire."], keys: ["status", "dueDate", "answered"] },
  answer: { actions: ["answer."], keys: ["verified", "visibility"] },
  "ai-system": { actions: ["ai.", "approval.ai."], keys: ["status", "tier", "ownerId", "euClass", "nextReview", "autonomy", "guardrail"] },
  grant: { actions: ["access.granted", "access.revoked", "access.recorded", "access.revoke."], keys: ["status", "level", "userId"] },
  "access-request": { actions: ["access.request", "access.requested", "approval.access-request."], keys: ["status", "stage"] },
  "access-review": { actions: ["access.review."], keys: ["status"] },
  commitment: { actions: ["contract."], keys: ["status"] },
  /* people by id, codes and times only: never a title, a reason or anything about the people affected */
  incident: { actions: ["incident.", "approval.incident."], keys: ["status", "severity", "type", "leadId", "restricted", "accessIds", "personalData", "awareAt", "mergedInto", "followUpOf", "outcomeKind", "closedAt"] },
  agent: { actions: ["assistant.agent.", "approval.assistant."], keys: ["status", "autonomy", "certifiedUntil"] },
  "api-key": { actions: ["api.key.", "approval.api.key."], keys: ["status", "expiresAt"] },
  webhook: { actions: ["webhook.", "approval.api.webhook."], keys: ["status"] },
  integration: { actions: ["integration."], keys: ["status"] },
  delegation: { actions: ["delegation."], keys: ["until", "revokedAt"] },
  contractor: { actions: ["contractor."], keys: ["role", "dept"] },
  "kb-doc": { actions: ["kb."], keys: ["name"] },
  "report-schedule": { actions: ["report."], keys: ["freq", "next"] },
};
/** The record a four-eyes request is about: its subject, for the kinds whose subject is a record id (others name a person or a setting). */
const APPROVAL_RECORD: Record<string, string> = {
  "ai.archive": "ai-system", "ai.guardrail": "ai-system", "api.key": "api-key", "api.webhook": "webhook", "assistant.agent.autonomy": "agent", "assistant.agent.enable": "agent",
  "assistant.agent.recertify": "agent", "control.exception": "control", "control.restore": "control", "evidence.delete": "evidence", "issue.close": "issue", "policy.approve": "policy", "policy.emergency": "policy", "q.send": "questionnaire",
  "risk.board-evidence": "risk", "trust.publish": "trust-resource", "vendor.gate": "vendor", "vendor.tier": "vendor", "vendor.waiver": "vendor", "vendor.request.critical": "vendor-request",
  "integration.connect": "integration", "incident.close": "incident", "incident.breach": "incident",
};
export function approvalRecord(a: { kind: string; subject?: string | null; payload?: Record<string, unknown> }): RecordRef | undefined {
  if (a.kind === "access-request" && typeof a.payload?.reqId === "string") return { kind: "access-request", id: a.payload.reqId };
  if (a.kind === "q.publish") return a.subject && a.subject !== "answer-library" ? { kind: "answer", id: String(a.subject) } : undefined; // several answers in one request: no single record
  return Object.hasOwn(APPROVAL_RECORD, a.kind) && a.subject ? { kind: APPROVAL_RECORD[a.kind], id: String(a.subject) } : undefined;
}
const kindOf = (k: string): Kind => (Object.hasOwn(RECORD_KINDS, k) ? RECORD_KINDS[k] : { actions: [], keys: GENERIC });

/** How far `action` matches the kind's actions (the length of the longest prefix), 0 for none. */
export function actionMatch(kind: string, action: string): number {
  return Math.max(0, ...(Object.hasOwn(RECORD_KINDS, kind) ? RECORD_KINDS[kind].actions : []).filter((p) => action === p.replace(/\.$/, "") || action.startsWith(p)).map((p) => p.length));
}
const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
/** Where the record id appears in the text as a whole token ("EV-209 v1", "R-014: ..."), or -1. */
export function mentionAt(text: string, id: string): number {
  const m = new RegExp(`(^|[^A-Za-z0-9_-])${esc(id)}(?![A-Za-z0-9_-])`).exec(text);
  return m ? m.index + m[1].length : -1;
}

const MAX_TEXT = 300; const MAX_LIST = 50;
/** A value as recorded: scalars, short text and short lists of them; anything else is left out (undefined). */
export function clip(v: unknown): unknown {
  if (v === undefined) return undefined;
  if (v === null || typeof v === "boolean") return v;
  if (typeof v === "number") return Number.isFinite(v) ? v : undefined;
  if (typeof v === "string") return v.length > MAX_TEXT ? v.slice(0, MAX_TEXT) + "…" : v;
  if (Array.isArray(v)) { const xs = v.slice(0, MAX_LIST).map(clip); return xs.every((x) => x !== undefined && (x === null || typeof x !== "object")) ? xs : undefined; }
  return undefined;
}
const same = (a: unknown, b: unknown) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
const at = (o: unknown, path: string[]): unknown => path.reduce<unknown>((x, k) => (x && typeof x === "object" && !Array.isArray(x) ? (x as Record<string, unknown>)[k] : undefined), o);

/** The key fields that differ between two stored copies of a record (`before` null: created; `after` null: removed, nothing recorded). */
export function diffRecord(kind: string, before: unknown, after: unknown): AuditChanges {
  const out: AuditChanges = {};
  if (after == null || typeof after !== "object") return out;
  const k = kindOf(kind);
  if (k.derive) { after = k.derive(after as Obj); before = before && typeof before === "object" ? k.derive(before as Obj) : before; }
  for (const key of k.keys) {
    const parts = key.split(".");
    if (parts.at(-1) === "*") {
      const base = parts.slice(0, -1); const b = at(before, base) as Record<string, unknown> | undefined; const a = at(after, base) as Record<string, unknown> | undefined;
      const names = new Set([...Object.keys(b && typeof b === "object" ? b : {}), ...Object.keys(a && typeof a === "object" ? a : {})]);
      for (const n of [...names].sort().slice(0, 40)) {
        const from = clip(b?.[n] ?? null); const to = clip(a?.[n] ?? null);
        if (from !== undefined && to !== undefined && !same(from, to)) out[`${base.join(".")}[${n}]`] = { from, to };
      }
      continue;
    }
    const from = before == null ? null : clip(at(before, parts) ?? null); const to = clip(at(after, parts) ?? null);
    if (from === undefined || to === undefined || same(from, to)) continue;
    if (before == null && (to === null || to === "" || (Array.isArray(to) && !to.length))) continue; // created: only the fields it has
    out[key] = { from, to };
  }
  return out;
}

/** Changes given by a route, made safe to store: known shapes only, short values, at most 40 fields. */
export function cleanChanges(c: AuditChanges | undefined): AuditChanges {
  const out: AuditChanges = {};
  for (const [k, v] of Object.entries(c ?? {}).slice(0, 40)) {
    if (!/^[A-Za-z][A-Za-z0-9_.[\]:\- ]{0,79}$/.test(k) || !v || typeof v !== "object") continue;
    const from = clip(v.from ?? null); const to = clip(v.to ?? null);
    if (from !== undefined && to !== undefined && !same(from, to)) out[k] = { from, to };
  }
  return out;
}

interface Touched { kind: string; id: string; written: boolean; before: unknown; after: unknown; order: number }
/** One unit of work's view of the records it read and wrote, for the structured part of its audit entries. */
export class Tracker {
  private touched = new Map<string, Touched>(); private n = 0;
  private key = (kind: string, id: string) => `${kind}\u0000${id}`;
  private listed = new Map<string, Set<string>>();
  /** Records read through a list or a targeted read (a sweep over expiries, a scan): named only when the text names one of them as a whole
   *  word. Paging phase 1a: every read adds to what the unit of work has read of the kind (several reads, or a scan's batches, all count). */
  list(kind: string, ids: string[]) {
    if (!Object.hasOwn(RECORD_KINDS, kind)) return;
    const s = this.listed.get(kind) ?? new Set<string>(); for (const id of ids) s.add(id); this.listed.set(kind, s);
  }
  private fromList(action: string, target: string): RecordRef | null {
    let best: { kind: string; id: string; m: number; at: number } | null = null;
    for (const [kind, ids] of this.listed) {
      const m = actionMatch(kind, action); if (!m) continue;
      for (const tok of target.matchAll(/[A-Za-z0-9][A-Za-z0-9_.:-]*/g)) {
        const id = ids.has(tok[0]) ? tok[0] : ids.has(tok[0].replace(/[.:]+$/, "")) ? tok[0].replace(/[.:]+$/, "") : null;
        if (id && (!best || m > best.m || (m === best.m && tok.index < best.at))) best = { kind, id, m, at: tok.index };
      }
    }
    return best ? { kind: best.kind, id: best.id } : null;
  }
  read(kind: string, id: string) { const k = this.key(kind, id); if (!this.touched.has(k)) this.touched.set(k, { kind, id, written: false, before: null, after: null, order: this.n++ }); }
  /** A write: `before` is the stored copy it replaced (null for an insert), `after` what is stored now (null when removed). */
  write(kind: string, id: string, before: unknown, after: unknown) {
    const k = this.key(kind, id); const x = this.touched.get(k);
    if (x?.written) { x.after = after; x.order = this.n++; return; }
    this.touched.set(k, { kind, id, written: true, before, after, order: this.n++ });
  }
  /** The structured fields of an entry for `action`: the record (named by the route, else the one record of a matching kind this unit of
   *  work wrote since its last entry, or read and names in the target), and the changes of that record since its last entry. */
  claim(action: string, target: string, extra: AuditExtra = {}): { record: RecordRef | null; changes: AuditChanges } {
    let rec: RecordRef | null = null;
    if (extra.record === null) rec = null;
    else if (extra.record) rec = { kind: extra.record.kind, id: extra.record.id };
    else {
      const all = [...this.touched.values()].map((x) => ({ x, m: actionMatch(x.kind, action), at: mentionAt(target, x.id) })).filter((c) => c.m > 0);
      const best = Math.max(0, ...all.map((c) => c.m)); const cs = all.filter((c) => c.m === best);
      const pick = (xs: typeof cs) => (xs.length === 1 ? xs[0] : xs.length > 1 && xs.some((c) => c.at >= 0) ? xs.filter((c) => c.at >= 0).sort((a, b) => a.at - b.at)[0] : null);
      const hit = pick(cs.filter((c) => c.x.written && c.at >= 0)) ?? pick(cs.filter((c) => c.x.written)) ?? pick(cs.filter((c) => c.at >= 0));
      if (hit) rec = { kind: hit.x.kind, id: hit.x.id };
      else rec = this.fromList(action, target);
    }
    let changes: AuditChanges = {};
    if (rec) {
      const x = this.touched.get(this.key(rec.kind, rec.id));
      if (x?.written) { changes = diffRecord(rec.kind, x.before, x.after); x.written = false; x.before = x.after; }
    }
    return { record: rec, changes: { ...changes, ...cleanChanges(extra.changes) } };
  }
}
