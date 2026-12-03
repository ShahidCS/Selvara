/* Server-only. Paging phase 1a: the reviewed registry of the record fields a targeted read (store.ts `find`, `exists`, `count`, `scan`) may
   filter on, per record kind. Each field is a literal SQL expression over the row `w` (reviewed here and in the SEC-10 test,
   tests/unit/sqlParams.test.ts) and the same value read in memory, so the database and the stand-in agree. A field name never comes from a
   request: callers name fields in code, and an unknown field is refused. A value is always a parameter ($n), never part of the text.

   Field types: `text` compares `w.data ->> '<key>'` (missing and JSON null are null), `bool` is a fixed predicate (true, false, or null when
   the value it reads is missing), `json` is `w.data -> '<key>'` for jsonb containment (`@>`) only. Paging phase 1b: `num` is a JSON number
   (anything else is null) compared by range, a text field may be one level down (`w.data -> '<a>' ->> '<b>'`) or lower-cased, and a text
   field is also compared by range in code-point order (`collate "C"`, ISO days and instants). */

type Obj = Record<string, unknown>;
export type FieldType = "text" | "bool" | "json" | "num";
export interface FieldDef { readonly type: FieldType; readonly sql: string; readonly get: (data: Obj) => unknown }

/** Marks a value that `w.data ->> key` would give as JSON text (an object or array): it never equals a compared text in the stand-in (the
 *  database would compare its JSON text; no caller compares one). */
export const NOT_TEXT: unique symbol = Symbol("not text");
/** What `w.data ->> key` gives for a value, as the stand-in reads it: text as is, numbers and booleans as text, missing or JSON null as null. */
export const textOf = (v: unknown): string | null | typeof NOT_TEXT =>
  v == null ? null : typeof v === "string" ? v : typeof v === "number" || typeof v === "boolean" ? String(v) : NOT_TEXT;

const KEY = /^[A-Za-z][A-Za-z0-9]{0,39}$/;
/** A text field: the SQL must be exactly `(w.data ->> '<key>')`, checked when the module loads, so the two stores read the same key. */
function text(key: string, sql: string): FieldDef {
  if (!KEY.test(key) || sql !== `(w.data ->> '${key}')`) throw new Error(`fields.ts: ${key} is not a reviewed text field`);
  return { type: "text", sql, get: (d) => textOf(d[key]) };
}
/** Paging phase 1b: a text field one level down, `(w.data -> '<a>' ->> '<b>')`: null when `a` is missing or not an object (as `->>` on an
 *  array or a scalar gives null). */
function textAt(a: string, b: string, sql: string): FieldDef {
  if (!KEY.test(a) || !KEY.test(b) || sql !== `(w.data -> '${a}' ->> '${b}')`) throw new Error(`fields.ts: ${a}.${b} is not a reviewed text field`);
  return { type: "text", sql, get: (d) => { const o = d[a]; return o && typeof o === "object" && !Array.isArray(o) ? textOf((o as Obj)[b]) : null; } };
}
/** Paging phase 1b: a text field lower-cased, `(lower(w.data ->> '<key>'))`. Compare it with a lower-cased value. The database's lower()
 *  follows its own character set rules, which agree with JavaScript's for ASCII letters; a caller comparing names that are not plain ASCII
 *  reads them and compares in code instead (vendors.ts nameTakenIn). */
function lower(key: string, sql: string): FieldDef {
  if (!KEY.test(key) || sql !== `(lower(w.data ->> '${key}'))`) throw new Error(`fields.ts: ${key} is not a reviewed lower-case field`);
  return { type: "text", sql, get: (d) => { const v = textOf(d[key]); return typeof v === "string" ? v.toLowerCase() : v; } };
}
/** Paging phase 1b: a number field: the SQL must be exactly the JSON number or null (never a cast of text that could fail). */
function num(key: string, sql: string): FieldDef {
  if (!KEY.test(key) || sql !== `(case when jsonb_typeof(w.data -> '${key}') = 'number' then (w.data ->> '${key}')::numeric end)`) throw new Error(`fields.ts: ${key} is not a reviewed number field`);
  return { type: "num", sql, get: (d) => { const v = d[key]; return typeof v === "number" && Number.isFinite(v) ? v : null; } };
}
/** A jsonb field for containment: the SQL must be exactly `(w.data -> '<key>')`. */
function json(key: string, sql: string): FieldDef {
  if (!KEY.test(key) || sql !== `(w.data -> '${key}')`) throw new Error(`fields.ts: ${key} is not a reviewed json field`);
  return { type: "json", sql, get: (d) => d[key] };
}
/** A fixed predicate (reviewed SQL) and the same test in memory; null when the value it reads is missing (SQL null). */
function bool(sql: string, get: (d: Obj) => boolean | null): FieldDef { return { type: "bool", sql, get }; }

/** A level that may be privileged: it starts with "admin", or with "super" and later "admin", in any case. A superset of rulesWs
 *  `isPrivilegedLevel` (/^(super\s*admin|admin)/i, which matches only these ASCII letters): callers read these grants and decide with
 *  `isPrivilegedLevel` itself, so the result is exactly the rule's in both stores. */
const ADMIN_LIKE = /^(super[\s\S]*admin|admin)/i;
const isObj = (v: unknown): v is Obj => !!v && typeof v === "object" && !Array.isArray(v);
/** `coalesce((<expr>) = 'true', false)` in memory: the text the database reads is "true". */
const isTrueText = (v: unknown) => textOf(v) === "true";
/** One level down, as `w.data -> a ->> b` reads it. */
const at = (d: Obj, a: string, b: string) => (isObj(d[a]) ? (d[a] as Obj)[b] : undefined);
/** Elements of a JSON array (none when it is not one), as jsonb_array_elements reads them under the CASE that guards it. */
const elements = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);

/** The registry: kind → field → definition. Add a field only with a test of it in both stores (tests/unit/wsReads.test.ts, tests/db). */
export const WS_FIELDS: Readonly<Record<string, Readonly<Record<string, FieldDef>>>> = {
  grant: {
    userId: text("userId", "(w.data ->> 'userId')"),
    system: text("system", "(w.data ->> 'system')"),
    adminLike: bool("((w.data ->> 'level') ~* '^(super.*admin|admin)')", (d) => { const v = textOf(d.level); return v === null ? null : typeof v === "string" && ADMIN_LIKE.test(v); }),
  },
  "access-request": {
    userId: text("userId", "(w.data ->> 'userId')"),
    status: text("status", "(w.data ->> 'status')"),
    approvalId: text("approvalId", "(w.data ->> 'approvalId')"),
    level: text("level", "(w.data ->> 'level')"),
  },
  "access-review": { status: text("status", "(w.data ->> 'status')"), accounts: json("accounts", "(w.data -> 'accounts')") },
  contractor: { id: text("id", "(w.data ->> 'id')"), name: text("name", "(w.data ->> 'name')") },
  delegation: {
    fromId: text("fromId", "(w.data ->> 'fromId')"),
    toId: text("toId", "(w.data ->> 'toId')"),
    revokedAt: text("revokedAt", "(w.data ->> 'revokedAt')"),
    until: num("until", "(case when jsonb_typeof(w.data -> 'until') = 'number' then (w.data ->> 'until')::numeric end)"),
    endedLogged: bool("coalesce((w.data ->> 'endedLogged') = 'true', false)", (d) => isTrueText(d.endedLogged)),
  },
  control: {
    ownerId: text("ownerId", "(w.data ->> 'ownerId')"),
    /** an exception whose expiry is not recorded yet (the sweep reads these controls and decides with the rule) */
    exceptionOpen: bool("(case when jsonb_typeof(w.data -> 'exceptions') = 'array' then exists (select 1 from jsonb_array_elements(w.data -> 'exceptions') e where (e ->> 'expiryLogged') is distinct from 'true') else false end)",
      (d) => elements(d.exceptions).some((e) => !(isObj(e) && isTrueText(e.expiryLogged)))),
  },
  test: {
    controls: json("controls", "(w.data -> 'controls')"),
    result: text("result", "(w.data ->> 'result')"),
    syncedAt: num("syncedAt", "(case when jsonb_typeof(w.data -> 'syncedAt') = 'number' then (w.data ->> 'syncedAt')::numeric end)"),
  },
  evidence: { controls: json("controls", "(w.data -> 'controls')"), reviewStatus: textAt("review", "status", "(w.data -> 'review' ->> 'status')") },
  "evidence-request": {
    status: text("status", "(w.data ->> 'status')"),
    assigneeId: text("assigneeId", "(w.data ->> 'assigneeId')"),
    controlId: text("controlId", "(w.data ->> 'controlId')"),
    fw: text("fw", "(w.data ->> 'fw')"),
    ref: text("ref", "(w.data ->> 'ref')"),
    engagementId: text("engagementId", "(w.data ->> 'engagementId')"),
    dueAt: num("dueAt", "(case when jsonb_typeof(w.data -> 'dueAt') = 'number' then (w.data ->> 'dueAt')::numeric end)"),
    reminderSent: bool("((w.data -> 'notified' ->> 'reminder') is not null)", (d) => textOf(at(d, "notified", "reminder")) !== null),
  },
  "export-flag": { status: text("status", "(w.data ->> 'status')"), requesterId: text("requesterId", "(w.data ->> 'requesterId')") },
  policy: {
    ownerId: text("ownerId", "(w.data ->> 'ownerId')"),
    /** an emergency exception still waiting for its decision (the lapse sweep reads these policies and decides by the due day) */
    pendingException: bool("(case when jsonb_typeof(w.data -> 'exceptions') = 'array' then exists (select 1 from jsonb_array_elements(w.data -> 'exceptions') e where (e ->> 'status') = 'Pending') else false end)",
      (d) => elements(d.exceptions).some((e) => isObj(e) && textOf(e.status) === "Pending")),
  },
  "policy-ack": { policyId: text("policyId", "(w.data ->> 'policyId')"), ver: text("ver", "(w.data ->> 'ver')"), /** WS6: a person's acknowledgements */ userId: text("userId", "(w.data ->> 'userId')") },
  /** WS6: remarks and concerns, by policy (for its owner) and by writer (My remarks) */
  "policy-feedback": { policyId: text("policyId", "(w.data ->> 'policyId')"), userId: text("userId", "(w.data ->> 'userId')") },
  risk: {
    ownerId: text("ownerId", "(w.data ->> 'ownerId')"),
    status: text("status", "(w.data ->> 'status')"),
    actions: json("actions", "(w.data -> 'actions')"),
    pendingAcceptance: bool("(jsonb_typeof(w.data -> 'pendingAcceptance') = 'object')", (d) => (d.pendingAcceptance === undefined ? null : isObj(d.pendingAcceptance))),
    acceptanceUntil: textAt("acceptance", "until", "(w.data -> 'acceptance' ->> 'until')"),
    acceptanceLogged: bool("coalesce((w.data -> 'acceptance' ->> 'expiredLogged') = 'true', false)", (d) => isTrueText(at(d, "acceptance", "expiredLogged"))),
  },
  "risk-import": {
    approvalId: text("approvalId", "(w.data ->> 'approvalId')"),
    applied: bool("coalesce((w.data ->> 'applied') = 'true', false)", (d) => isTrueText(d.applied)),
  },
  issue: { ownerId: text("ownerId", "(w.data ->> 'ownerId')"), status: text("status", "(w.data ->> 'status')") },
  /** an incident that is not closed has no closing time (commitments.ts) */
  incident: { closedAt: num("closedAt", "(case when jsonb_typeof(w.data -> 'closedAt') = 'number' then (w.data ->> 'closedAt')::numeric end)") },
  "ai-system": {
    ownerId: text("ownerId", "(w.data ->> 'ownerId')"), status: text("status", "(w.data ->> 'status')"),
    /** "assistant" on the company's built-in AI Assistant (ai.ts) */
    builtin: text("builtin", "(w.data ->> 'builtin')"),
    nameLower: lower("name", "(lower(w.data ->> 'name'))"),
  },
  "ai-shadow": { nameLower: lower("name", "(lower(w.data ->> 'name'))") },
  agent: { autonomy: text("autonomy", "(w.data ->> 'autonomy')") },
  "agent-run": { agentId: text("agentId", "(w.data ->> 'agentId')"), decision: text("decision", "(w.data ->> 'decision')") },
  "offboard-run": { status: text("status", "(w.data ->> 'status')") },
  "trust-request": {
    who: text("who", "(w.data ->> 'who')"),
    whoId: text("whoId", "(w.data ->> 'whoId')"),
    status: text("status", "(w.data ->> 'status')"),
    atMs: num("atMs", "(case when jsonb_typeof(w.data -> 'atMs') = 'number' then (w.data ->> 'atMs')::numeric end)"),
  },
  "trust-chat": {
    whoId: text("whoId", "(w.data ->> 'whoId')"),
    atMs: num("atMs", "(case when jsonb_typeof(w.data -> 'atMs') = 'number' then (w.data ->> 'atMs')::numeric end)"),
  },
  "trust-sub": { token: text("token", "(w.data ->> 'token')") },
  "trust-fanout": { done: bool("coalesce((w.data ->> 'done') = 'true', false)", (d) => isTrueText(d.done)) },
  vendor: { nameLower: lower("name", "(lower(w.data ->> 'name'))") },
  "vendor-request": { status: text("status", "(w.data ->> 'status')"), requesterId: text("requesterId", "(w.data ->> 'requesterId')"), nameLower: lower("name", "(lower(w.data ->> 'name'))") },
  "vendor-questionnaire": {
    vendorId: text("vendorId", "(w.data ->> 'vendorId')"),
    status: text("status", "(w.data ->> 'status')"),
    portalEmail: textAt("portal", "email", "(w.data -> 'portal' ->> 'email')"),
  },
};

/** A condition on one field: equal to a text, a boolean (bool fields) or null (missing or JSON null), one of some texts, anything but one
 *  text (`not`: a missing value counts as different, as `x !== "Closed"` does), or (json fields) containing a JSON value. Several fields are
 *  all required (and). Paging phase 1b: a range (`gt`, `gte`, `lt`, `lte`, one or two of them): numbers for a number field, texts for a text
 *  field (compared by code point, as `collate "C"`); a missing value is never in a range. */
export interface WhereRange { gt?: number | string; gte?: number | string; lt?: number | string; lte?: number | string }
export type WhereValue = string | boolean | null | { in: readonly string[] } | { not: string } | { contains: unknown } | WhereRange;
export type Where = Readonly<Record<string, WhereValue>>;
/** At most this many values in one `in`. */
export const WHERE_IN_MAX = 1000;
const JSON_MAX = 4000; const TEXT_BOUND_MAX = 200;
type RangeOp = keyof WhereRange;
const RANGE_SQL: Readonly<Record<RangeOp, string>> = { gt: ">", gte: ">=", lt: "<", lte: "<=" };
/** The bounds of a range value (one or two of gt, gte, lt, lte and nothing else), or null when `v` is not a range. */
function rangeOf(v: unknown): [RangeOp, unknown][] | null {
  if (!v || typeof v !== "object" || Array.isArray(v)) return null;
  const keys = Object.keys(v); if (!keys.length || !keys.every((k) => Object.hasOwn(RANGE_SQL, k))) return null;
  if (keys.length > 2) throw new Error("where: a range takes one or two bounds");
  return keys.map((k) => [k as RangeOp, (v as Record<string, unknown>)[k]]);
}
const inRange = (op: RangeOp, c: number) => (op === "gt" ? c > 0 : op === "gte" ? c >= 0 : op === "lt" ? c < 0 : c <= 0);
/** Code-point order, as the database's "C" collation compares text (UTF-8 bytes): never the locale's order. */
export const cmpC = (a: string, b: string): number => {
  for (let i = 0, j = 0; i < a.length && j < b.length;) {
    const x = a.codePointAt(i)!, y = b.codePointAt(j)!; if (x !== y) return x < y ? -1 : 1;
    i += x > 0xffff ? 2 : 1; j += y > 0xffff ? 2 : 1;
  }
  return a.length === b.length ? 0 : a.length < b.length ? -1 : 1;
};

/** What a where compiles to: " and <expr> <op> $n" fragments only (reviewed expressions, fixed operators, numbered parameters), the values
 *  for those parameters, and the same test for the stand-in. */
export interface CompiledWhere { sql: string; args: unknown[]; test: (data: Obj) => boolean }
/** Compiles `where` for `kind`, numbering parameters from `$first`. Refuses (throws) an unknown kind or field, a value of the wrong type, an
 *  empty or oversized `in`, or a containment value that is not JSON. Never puts a value, or a name from `where`, into the SQL text. */
export function compileWhere(kind: string, where: Where, first: number): CompiledWhere {
  const reg = Object.hasOwn(WS_FIELDS, kind) ? WS_FIELDS[kind] : null;
  if (!where || typeof where !== "object" || Array.isArray(where)) throw new Error("where: an object of fields");
  if (!Number.isSafeInteger(first) || first < 1) throw new Error("where: parameters start at $1 or later");
  const parts: string[] = []; const args: unknown[] = []; const tests: ((d: Obj) => boolean)[] = [];
  /** Adds a value as the next parameter and returns its placeholder ($n): the only way a value reaches the statement. */
  const param = (v: unknown) => { args.push(v); return `$${first + args.length - 1}`; };
  for (const name of Object.keys(where)) {
    const f = reg && Object.hasOwn(reg, name) ? reg[name] : null;
    if (!f) throw new Error(`where: ${String(kind).slice(0, 40)}.${name.slice(0, 40)} is not a reviewed field`);
    const v = where[name];
    if (f.type === "json") { // containment only: `w.data -> key` is JSON null (not SQL null) for a stored null, so `is null` would differ in memory
      if (!v || typeof v !== "object" || !("contains" in v) || Object.keys(v).length !== 1) throw new Error(`where: ${kind}.${name} takes { contains }`);
      const raw = JSON.stringify((v as { contains: unknown }).contains);
      if (typeof raw !== "string" || raw.length > JSON_MAX) throw new Error(`where: ${kind}.${name} contains a JSON value`);
      const want = JSON.parse(raw) as unknown;
      parts.push(` and ${f.sql} @> ${param(raw)}::jsonb`); tests.push((d) => jsonContains(f.get(d), want));
      continue;
    }
    if (v === null) { parts.push(` and ${f.sql} is null`); tests.push((d) => f.get(d) == null); continue; }
    const range = rangeOf(v);
    if (range) { // paging phase 1b: fixed operators; the bound is a parameter of the field's own type
      if (f.type !== "num" && f.type !== "text") throw new Error(`where: ${kind}.${name} takes no range`);
      for (const [op, x] of range) {
        if (f.type === "num" ? typeof x !== "number" || !Number.isFinite(x) : typeof x !== "string" || x.length > TEXT_BOUND_MAX) throw new Error(`where: ${kind}.${name} takes a ${f.type === "num" ? "finite number" : "text"} bound`);
        parts.push(f.type === "num" ? ` and ${f.sql} ${RANGE_SQL[op]} ${param(x)}::numeric` : ` and ${f.sql} collate "C" ${RANGE_SQL[op]} ${param(x)}::text`);
        tests.push((d) => { const y = f.get(d); return f.type === "num" ? typeof y === "number" && inRange(op, y < (x as number) ? -1 : y > (x as number) ? 1 : 0) : typeof y === "string" && inRange(op, cmpC(y, x as string)); });
      }
      continue;
    }
    if (f.type === "num") throw new Error(`where: ${kind}.${name} takes null or a range`);
    if (f.type === "bool") {
      if (typeof v !== "boolean") throw new Error(`where: ${kind}.${name} takes true, false or null`);
      parts.push(` and ${f.sql} = ${param(v)}::boolean`); tests.push((d) => f.get(d) === v);
      continue;
    }
    if (typeof v === "string") { parts.push(` and ${f.sql} = ${param(v)}::text`); tests.push((d) => f.get(d) === v); continue; }
    if (v && typeof v === "object" && "not" in v && Object.keys(v).length === 1) {
      const x = v.not; if (typeof x !== "string") throw new Error(`where: ${kind}.${name} takes { not: text }`);
      parts.push(` and ${f.sql} is distinct from ${param(x)}::text`); tests.push((d) => f.get(d) !== x);
      continue;
    }
    if (v && typeof v === "object" && "in" in v && Object.keys(v).length === 1 && Array.isArray(v.in)) {
      const xs = v.in;
      if (!xs.length || xs.length > WHERE_IN_MAX || !xs.every((x) => typeof x === "string")) throw new Error(`where: ${kind}.${name} takes 1 to ${WHERE_IN_MAX} texts`);
      const set = new Set(xs); parts.push(` and ${f.sql} = any(${param([...set])}::text[])`);
      tests.push((d) => { const x = f.get(d); return typeof x === "string" && set.has(x); });
      continue;
    }
    throw new Error(`where: ${kind}.${name} takes a text, null, { in } or { not }`);
  }
  return { sql: parts.join(""), args, test: (d) => tests.every((t) => t(d)) };
}

/** jsonb containment (`a @> b`) as Postgres defines it: objects contain the pairs asked for (recursively), arrays contain every element asked
 *  for (in any order, duplicates ignored), an array contains a scalar it holds (top level only), scalars are equal (numbers by value). */
export function jsonContains(a: unknown, b: unknown, top = true): boolean {
  if (b === null) return a === null;
  if (Array.isArray(b)) {
    if (!Array.isArray(a)) return false;
    return b.every((x) => a.some((y) => jsonContains(y, x, false)));
  }
  if (typeof b === "object") {
    if (!a || typeof a !== "object" || Array.isArray(a)) return false;
    return Object.entries(b as Obj).every(([k, x]) => Object.hasOwn(a as Obj, k) && jsonContains((a as Obj)[k], x, false));
  }
  if (Array.isArray(a)) return top && a.some((y) => y !== null && typeof y !== "object" && y === b);
  return a === b;
}
