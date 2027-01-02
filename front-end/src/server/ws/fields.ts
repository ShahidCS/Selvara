/* Server-only. Paging phase 1a: the reviewed registry of the record fields a targeted read (store.ts `find`, `exists`, `count`, `scan`) may
   filter on, per record kind. Each field is a literal SQL expression over the row `w` (reviewed here and in the SEC-10 test,
   tests/unit/sqlParams.test.ts) and the same value read in memory, so the database and the stand-in agree. A field name never comes from a
   request: callers name fields in code, and an unknown field is refused. A value is always a parameter ($n), never part of the text.

   Field types: `text` compares `w.data ->> '<key>'` (missing and JSON null are null), `bool` is a fixed predicate (true, false, or null when
   the value it reads is missing), `json` is `w.data -> '<key>'` for jsonb containment (`@>`) only. Paging phase 1b: `num` is a JSON number
   (anything else is null) compared by range, a text field may be one level down (`w.data -> '<a>' ->> '<b>'`) or lower-cased, and a text
   field is also compared by range in code-point order (`collate "C"`, ISO days and instants).
   Paging phase 2: the record's own id (`w.id`, the row's key), two reviewed computed fields (an issue's due date is a day; a risk's current
   rating band), and three ways to combine conditions for the dataset query layer (ws/query.ts): `$and` and `$or` (lists of wheres), a
   case-insensitive substring (`{ has }`, search) and `{ notIn }`. Field names in a where still come only from code (ws/query.ts declares
   them per dataset); a request's text is only ever a value. */

type Obj = Record<string, unknown>;
export type FieldType = "text" | "bool" | "json" | "num";
/** `get` reads the same value in memory: from the record's data, or (`rowId`) the record's id. */
export interface FieldDef { readonly type: FieldType; readonly sql: string; readonly get: (data: Obj, id?: string) => unknown }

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
/** Paging phase 2: the record's own id (the row's key, `w.id`, compared in code-point order as `collate "C"`), never a value from its data. */
function rowId(sql: string): FieldDef {
  if (sql !== "w.id") throw new Error("fields.ts: the row id is w.id");
  return { type: "text", sql, get: (_d, id) => id ?? null };
}
/** Paging phase 2: a reviewed text value computed in SQL from the record's own fields (a CASE over typed reads), and the same in memory. */
function computed(sql: string, get: (d: Obj) => string | null): FieldDef { return { type: "text", sql, get }; }
/** Paging phase 2: a reviewed number computed in SQL from the record's own number fields, and the same in memory (null when it cannot be). */
function computedNum(sql: string, get: (d: Obj) => number | null): FieldDef { return { type: "num", sql, get }; }

/** A JSON number as the database reads it under `jsonb_typeof(...) = 'number'`: anything else is missing. */
const numOf = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);
/** The SQL of one numeric field of the record, or null when it is not a JSON number (the same guard as `num`). */
const NUM_SQL = (k: string) => `(case when jsonb_typeof(w.data -> '${k}') = 'number' then (w.data ->> '${k}')::numeric end)`;
/** An ISO day (YYYY-MM-DD, ASCII digits), as rulesWs issueDueText tests it before counting days. */
const ISO_DAY = /^[0-9]{4}-[0-9]{2}-[0-9]{2}$/;
/** A risk's current likelihood (`cl`, `l`, `rl`) or impact (`ci`, `i`, `ri`) as the register reads it: lib/riskData.ts riskNorm fills a
 *  missing current value with the inherent one less one but at least the residual one, then sCur takes `cl || l`. So: the stored current
 *  number unless it is 0; when it is not a number, max(residual, inherent − 1) unless that is 0 or cannot be computed; otherwise the inherent
 *  number (null when that is missing too). Every risk the server writes stores all six as numbers 1 to 5; a stored text there (which the
 *  browser would multiply as a number) is outside this mirror. */
const curOf = (d: Obj, c: string, inh: string, res: string): number | null => {
  const x = numOf(d[c]); const l = numOf(d[inh]); if (x !== null) return x !== 0 ? x : l;
  const r = numOf(d[res]); const n = l !== null && r !== null ? Math.max(r, l - 1) : null; return n !== null && n !== 0 ? n : l;
};
const CUR_SQL = (c: string, inh: string, res: string) => `(case when ${NUM_SQL(c)} is not null then coalesce(nullif(${NUM_SQL(c)}, 0), ${NUM_SQL(inh)}) else coalesce(nullif(case when ${NUM_SQL(res)} is not null and ${NUM_SQL(inh)} is not null then greatest(${NUM_SQL(res)}, ${NUM_SQL(inh)} - 1) end, 0), ${NUM_SQL(inh)}) end)`;
const CUR_L_SQL = CUR_SQL("cl", "l", "rl"); const CUR_I_SQL = CUR_SQL("ci", "i", "ri");
/** The register's rating band of a score (lib/riskData.ts rband, ISO 27005 on a 5×5 scale): Extreme 20 to 25, High 11 to 19, Medium 6 to 10,
 *  anything else Low (rband's own fallback, also for a score that cannot be computed). */
export const bandOf = (s: number | null): string => (s === null ? "Low" : s >= 20 && s <= 25 ? "Extreme" : s >= 11 && s <= 19 ? "High" : s >= 6 && s <= 10 ? "Medium" : "Low");
export const curScore = (d: Obj): number | null => { const l = curOf(d, "cl", "l", "rl"); const i = curOf(d, "ci", "i", "ri"); return l === null || i === null ? null : l * i; };
const CUR_SCORE_SQL = `(${CUR_L_SQL} * ${CUR_I_SQL})`;
const CUR_BAND_SQL = `(case when ${CUR_SCORE_SQL} between 20 and 25 then 'Extreme' when ${CUR_SCORE_SQL} between 11 and 19 then 'High' when ${CUR_SCORE_SQL} between 6 and 10 then 'Medium' else 'Low' end)`;

/** A level that may be privileged: it starts with "admin", or with "super" and later "admin", in any case. A superset of rulesWs
 *  `isPrivilegedLevel` (/^(super\s*admin|admin)/i, which matches only these ASCII letters): callers read these grants and decide with
 *  `isPrivilegedLevel` itself, so the result is exactly the rule's in both stores. */
const ADMIN_LIKE = /^(super[\s\S]*admin|admin)/i;
/** An incident's state: a row without one (release 0.9.0 and earlier) is closed when it has a closing time, else open (lib/incidents.ts asIncident). */
const INC_STATUS_SQL = `coalesce((w.data ->> 'status'), (case when ${NUM_SQL("closedAt")} is not null then 'Closed' else 'Investigating' end))`;
/** A text for a computed field; a JSON object or array there (the server writes none) equals no text asked for. */
const asText = (v: string | null | typeof NOT_TEXT): string | null => (v === NOT_TEXT ? "(JSON)" : v);
const incStatus = (d: Obj) => asText(textOf(d.status)) ?? (numOf(d.closedAt) !== null ? "Closed" : "Investigating");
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
    /* paging phase 2: the account inventory's query (ws/query.ts "access") */
    status: text("status", "(w.data ->> 'status')"), user: text("user", "(w.data ->> 'user')"), level: text("level", "(w.data ->> 'level')"),
  },
  "access-request": {
    userId: text("userId", "(w.data ->> 'userId')"), requesterId: text("requesterId", "(w.data ->> 'requesterId')"),
    status: text("status", "(w.data ->> 'status')"),
    approvalId: text("approvalId", "(w.data ->> 'approvalId')"),
    level: text("level", "(w.data ->> 'level')"),
  },
  "access-review": { status: text("status", "(w.data ->> 'status')"), accounts: json("accounts", "(w.data -> 'accounts')") },
  contractor: { id: text("id", "(w.data ->> 'id')"), name: text("name", "(w.data ->> 'name')"),
    /** BP-017: whose contractors they are, and one address per person */ sponsorId: text("sponsorId", "(w.data ->> 'sponsorId')"), email: text("email", "(w.data ->> 'email')") },
  delegation: {
    fromId: text("fromId", "(w.data ->> 'fromId')"),
    toId: text("toId", "(w.data ->> 'toId')"),
    revokedAt: text("revokedAt", "(w.data ->> 'revokedAt')"),
    until: num("until", "(case when jsonb_typeof(w.data -> 'until') = 'number' then (w.data ->> 'until')::numeric end)"),
    endedLogged: bool("coalesce((w.data ->> 'endedLogged') = 'true', false)", (d) => isTrueText(d.endedLogged)),
  },
  control: {
    ownerId: text("ownerId", "(w.data ->> 'ownerId')"),
    /** BP-015: archived controls are left out of every count and scheduled job */
    archived: bool("coalesce(jsonb_typeof(w.data -> 'archived') = 'object', false)", (d) => isObj(d.archived)),
    /** an exception whose expiry is not recorded yet (the sweep reads these controls and decides with the rule) */
    exceptionOpen: bool("(case when jsonb_typeof(w.data -> 'exceptions') = 'array' then exists (select 1 from jsonb_array_elements(w.data -> 'exceptions') e where (e ->> 'expiryLogged') is distinct from 'true') else false end)",
      (d) => elements(d.exceptions).some((e) => !(isObj(e) && isTrueText(e.expiryLogged)))),
  },
  test: {
    controls: json("controls", "(w.data -> 'controls')"),
    result: text("result", "(w.data ->> 'result')"),
    syncedAt: num("syncedAt", "(case when jsonb_typeof(w.data -> 'syncedAt') = 'number' then (w.data ->> 'syncedAt')::numeric end)"),
    /** a Pass that waits for a second person's sign-off */
    pending: bool("coalesce(jsonb_typeof(w.data -> 'pending') = 'object', false)", (d) => isObj(d.pending)),
  },
  evidence: {
    controls: json("controls", "(w.data -> 'controls')"), reviewStatus: textAt("review", "status", "(w.data -> 'review' ->> 'status')"),
    /** BP-019: evidence waiting for one person's review */ reviewerId: textAt("reviewer", "userId", "(w.data -> 'reviewer' ->> 'userId')"),
    /** who collected it (My Work: their own rejected items) */ byId: text("byId", "(w.data ->> 'byId')"),
    /* paging phase 2: the evidence register's query (ws/query.ts "evidence"); `rowId` is an external auditor's shared ids */
    rowId: rowId("w.id"), id: text("id", "(w.data ->> 'id')"), name: text("name", "(w.data ->> 'name')"), type: text("type", "(w.data ->> 'type')"), by: text("by", "(w.data ->> 'by')"),
    /** BP-016: no file attached (the filter that finds items accepted without one) */
    noFile: bool("(case when jsonb_typeof(w.data -> 'attachments') = 'array' then jsonb_array_length(w.data -> 'attachments') = 0 else true end)", (d) => !elements(d.attachments).length),
  },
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
    /** phase 4c: the controls a risk is mapped to (a control is high-risk when a High or Extreme risk maps it) */
    linked: json("linked", "(w.data -> 'linked')"),
    pendingAcceptance: bool("(jsonb_typeof(w.data -> 'pendingAcceptance') = 'object')", (d) => (d.pendingAcceptance === undefined ? null : isObj(d.pendingAcceptance))),
    acceptanceUntil: textAt("acceptance", "until", "(w.data -> 'acceptance' ->> 'until')"),
    acceptanceLogged: bool("coalesce((w.data -> 'acceptance' ->> 'expiredLogged') = 'true', false)", (d) => isTrueText(at(d, "acceptance", "expiredLogged"))),
    /* paging phase 2: the risk register's query (ws/query.ts "risks"): its filters, search and heat-map cells */
    id: text("id", "(w.data ->> 'id')"), title: text("title", "(w.data ->> 'title')"), desc: text("desc", "(w.data ->> 'desc')"), cat: text("cat", "(w.data ->> 'cat')"),
    team: text("team", "(w.data ->> 'team')"), jur: text("jur", "(w.data ->> 'jur')"),
    l: num("l", NUM_SQL("l")), i: num("i", NUM_SQL("i")), rl: num("rl", NUM_SQL("rl")), ri: num("ri", NUM_SQL("ri")),
    /** the current likelihood and impact as the register reads them (`curOf`): the heat map's "current" cells */
    curL: computedNum(CUR_L_SQL, (d) => curOf(d, "cl", "l", "rl")), curI: computedNum(CUR_I_SQL, (d) => curOf(d, "ci", "i", "ri")),
    /** the current rating band (owner decision 3 of phase 2: exact, computed from the stored scores; see `bandOf`) */
    curBand: computed(CUR_BAND_SQL, (d) => bandOf(curScore(d))),
  },
  "risk-import": {
    approvalId: text("approvalId", "(w.data ->> 'approvalId')"),
    applied: bool("coalesce((w.data ->> 'applied') = 'true', false)", (d) => isTrueText(d.applied)),
  },
  issue: {
    ownerId: text("ownerId", "(w.data ->> 'ownerId')"), status: text("status", "(w.data ->> 'status')"),
    /* paging phase 2: the issues list's query (ws/query.ts "issues"): severity, owner, search, and the due buckets from the stored due day */
    sev: text("sev", "(w.data ->> 'sev')"), owner: text("owner", "(w.data ->> 'owner')"), id: text("id", "(w.data ->> 'id')"), title: text("title", "(w.data ->> 'title')"),
    dueDate: text("dueDate", "(w.data ->> 'dueDate')"),
    /** the due date is a day (issueDueText counts days only then; anything else is shown as written and is never overdue) */
    dueIsDay: bool("coalesce((w.data ->> 'dueDate') ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$', false)", (d) => { const v = textOf(d.dueDate); return typeof v === "string" && ISO_DAY.test(v); }),
  },
  /** incidents (lib/incidents.ts asIncident). A row of release 0.9.0 and earlier has no status: a summary, who started it and when, a deadline and perhaps a
   *  closing time. Each field reads such a row as asIncident does, in both stores, so a list, a tile and a sweep count it like any other. */
  incident: {
    closedAt: num("closedAt", "(case when jsonb_typeof(w.data -> 'closedAt') = 'number' then (w.data ->> 'closedAt')::numeric end)"),
    id: text("id", "(w.data ->> 'id')"),
    status: computed(INC_STATUS_SQL, (d) => incStatus(d)),
    title: computed("coalesce((w.data ->> 'title'), (w.data ->> 'summary'))", (d) => asText(textOf(d.title) ?? textOf(d.summary))),
    severity: text("severity", "(w.data ->> 'severity')"), type: text("type", "(w.data ->> 'type')"), lead: text("lead", "(w.data ->> 'lead')"), leadId: text("leadId", "(w.data ->> 'leadId')"),
    /** who reported it: an old row's starter */
    reporterId: computed("coalesce((w.data ->> 'reporterId'), (w.data ->> 'startedById'))", (d) => asText(textOf(d.reporterId) ?? textOf(d.startedById))),
    restricted: bool("coalesce((w.data ->> 'restricted') = 'true', false)", (d) => isTrueText(d.restricted)), accessIds: json("accessIds", "(w.data -> 'accessIds')"), links: json("links", "(w.data -> 'links')"),
    followUpOf: text("followUpOf", "(w.data ->> 'followUpOf')"),
    reportedAt: computedNum(`coalesce(${NUM_SQL("reportedAt")}, ${NUM_SQL("startedAt")})`, (d) => numOf(d.reportedAt) ?? numOf(d.startedAt)),
    /** the earliest open deadline, which every write keeps (lib/incidentSteps.ts listFacts): an open old row's own */
    nextDueAt: computedNum(`(case when (w.data ->> 'status') is not null then ${NUM_SQL("nextDueAt")} when ${NUM_SQL("closedAt")} is null then ${NUM_SQL("deadline")} end)`, (d) => (textOf(d.status) !== null ? numOf(d.nextDueAt) : numOf(d.closedAt) === null ? numOf(d.deadline) : null)),
    /** a breach decision is missing: always so on an open old row */
    needsDecision: bool(`(case when (w.data ->> 'status') is not null then coalesce((w.data ->> 'needsDecision') = 'true', false) else ${NUM_SQL("closedAt")} is null end)`, (d) => (textOf(d.status) !== null ? isTrueText(d.needsDecision) : numOf(d.closedAt) === null)),
  },
  "incident-event": { incidentId: text("incidentId", "(w.data ->> 'incidentId')"), at: num("at", NUM_SQL("at")) },
  "incident-decision": { incidentId: text("incidentId", "(w.data ->> 'incidentId')") },
  "incident-notice": { incidentId: text("incidentId", "(w.data ->> 'incidentId')"), status: text("status", "(w.data ->> 'status')"), dueAt: num("dueAt", NUM_SQL("dueAt")) },
  "incident-rule": { status: text("status", "(w.data ->> 'status')") },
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
  /* SSO phase S4: the identity provider finds a user by userName or externalId before creating one (server/scim.ts) */
  "scim-user": { userName: text("userName", "(w.data ->> 'userName')"), externalId: text("externalId", "(w.data ->> 'externalId')"),
    /** deleted by the identity provider (lib/scim.ts removedAt) */
    gone: bool("coalesce(jsonb_typeof(w.data -> 'removedAt') = 'number', false)", (d) => typeof d.removedAt === "number") },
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
  "trust-sub": { token: text("token", "(w.data ->> 'token')"), userId: text("userId", "(w.data ->> 'userId')") }, // GAP-062: a member's subscription names them
  "trust-nda-acceptance": { accountId: text("accountId", "(w.data ->> 'accountId')") }, // BP-037: an account's NDA records
  "trust-fanout": { done: bool("coalesce((w.data ->> 'done') = 'true', false)", (d) => isTrueText(d.done)) },
  vendor: { nameLower: lower("name", "(lower(w.data ->> 'name'))") },
  "vendor-request": { status: text("status", "(w.data ->> 'status')"), requesterId: text("requesterId", "(w.data ->> 'requesterId')"), nameLower: lower("name", "(lower(w.data ->> 'name'))") },
  "vendor-questionnaire": {
    vendorId: text("vendorId", "(w.data ->> 'vendorId')"),
    status: text("status", "(w.data ->> 'status')"),
    portalEmail: textAt("portal", "email", "(w.data -> 'portal' ->> 'email')"),
  },
  /* My Work (ws/insight.ts) reads only what can still be a task */
  questionnaire: { status: text("status", "(w.data ->> 'status')"), assignees: json("assignees", "(w.data -> 'assignees')") },
  answer: { verified: bool("coalesce((w.data ->> 'verified') = 'true', false)", (d) => isTrueText(d.verified)) },
  commitment: { status: text("status", "(w.data ->> 'status')") },
};

/** A condition on one field: equal to a text, a boolean (bool fields) or null (missing or JSON null), one of some texts, anything but one
 *  text (`not`: a missing value counts as different, as `x !== "Closed"` does), or (json fields) containing a JSON value. Several fields are
 *  all required (and). Paging phase 1b: a range (`gt`, `gte`, `lt`, `lte`, one or two of them): numbers for a number field, texts for a text
 *  field (compared by code point, as `collate "C"`); a missing value is never in a range.
 *  Paging phase 2 (text fields): `notIn` (none of some texts; a missing value is none of them) and `has` (contains the text, ignoring case:
 *  `strpos(lower(...), $n) > 0`, never a LIKE pattern; the value is lower-cased here, and the database's lower() and JavaScript's agree for
 *  ASCII letters; owner decision 5 of phase 2: no accent folding). And two lists of wheres: `$and` (every one holds) and `$or` (at least one
 *  holds), so a request's conditions are added to a scope and never replace one of its fields. */
export interface WhereRange { gt?: number | string; gte?: number | string; lt?: number | string; lte?: number | string }
export type WhereValue = string | boolean | null | { in: readonly string[] } | { not: string } | { notIn: readonly string[] } | { has: string } | { contains: unknown } | WhereRange;
export type Where = { readonly [field: string]: WhereValue | readonly Where[] | undefined; readonly $and?: readonly Where[]; readonly $or?: readonly Where[] };
/** At most this many values in one `in` or `notIn`. */
export const WHERE_IN_MAX = 1000;
/** Paging phase 2: at most this many wheres in one `$and` or `$or`, nested at most this deep, and this many conditions in all (the query layer
 *  builds a where in code from a dataset's declared filters and at most a few search words; ws/query.ts bounds them first). */
export const WHERE_LIST_MAX = 24; export const WHERE_DEPTH_MAX = 4; export const WHERE_TERMS_MAX = 128;
const JSON_MAX = 4000; const TEXT_BOUND_MAX = 200; const HAS_MAX = 100;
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

/** What a where compiles to: " and <expr> <op> $n" fragments only (reviewed expressions, fixed operators, numbered parameters, and for `$or`
 *  the fixed words `or` and `true` in parentheses), the values for those parameters, and the same test for the stand-in (on the record's data
 *  and, for the `rowId` field, its id). */
export interface CompiledWhere { sql: string; args: unknown[]; test: (data: Obj, id?: string) => boolean }
type Test = (d: Obj, id?: string) => boolean;
/** Compiles `where` for `kind`, numbering parameters from `$first`. Refuses (throws) an unknown kind or field, a value of the wrong type, an
 *  empty or oversized `in`, `notIn` or list, a containment value that is not JSON, or a where nested too deep or too large. Never puts a
 *  value, or a name from `where`, into the SQL text. */
export function compileWhere(kind: string, where: Where, first: number): CompiledWhere {
  const reg = Object.hasOwn(WS_FIELDS, kind) ? WS_FIELDS[kind] : null;
  if (!Number.isSafeInteger(first) || first < 1) throw new Error("where: parameters start at $1 or later");
  const args: unknown[] = []; let terms = 0;
  /** Adds a value as the next parameter and returns its placeholder ($n): the only way a value reaches the statement. */
  const param = (v: unknown) => { args.push(v); return `$${first + args.length - 1}`; };
  /** One where: its predicates (each a whole boolean expression), all required, and the same tests in memory. */
  const one = (w: Where, depth: number): { preds: string[]; tests: Test[] } => {
    if (!w || typeof w !== "object" || Array.isArray(w)) throw new Error("where: an object of fields");
    if (depth > WHERE_DEPTH_MAX) throw new Error("where: nested too deep");
    const preds: string[] = []; const tests: Test[] = [];
    for (const name of Object.keys(w)) {
      if (++terms > WHERE_TERMS_MAX) throw new Error("where: too many conditions");
      const v = (w as Record<string, unknown>)[name];
      if (name === "$and" || name === "$or") { // paging phase 2: a list of wheres, every one or at least one
        if (!Array.isArray(v) || !v.length || v.length > WHERE_LIST_MAX) throw new Error(`where: ${name} takes 1 to ${WHERE_LIST_MAX} wheres`);
        const parts = (v as Where[]).map((x) => one(x, depth + 1));
        if (name === "$and") for (const p of parts) { preds.push(...p.preds); tests.push(...p.tests); }
        else {
          preds.push(`(${parts.map((p) => `(${p.preds.length ? p.preds.join(" and ") : "true"})`).join(" or ")})`);
          tests.push((d, id) => parts.some((p) => p.tests.every((t) => t(d, id))));
        }
        continue;
      }
      const f = reg && Object.hasOwn(reg, name) ? reg[name] : null;
      if (!f) throw new Error(`where: ${String(kind).slice(0, 40)}.${name.slice(0, 40)} is not a reviewed field`);
      if (f.type === "json") { // containment only: `w.data -> key` is JSON null (not SQL null) for a stored null, so `is null` would differ in memory
        if (!v || typeof v !== "object" || !("contains" in v) || Object.keys(v).length !== 1) throw new Error(`where: ${kind}.${name} takes { contains }`);
        const raw = JSON.stringify((v as { contains: unknown }).contains);
        if (typeof raw !== "string" || raw.length > JSON_MAX) throw new Error(`where: ${kind}.${name} contains a JSON value`);
        const want = JSON.parse(raw) as unknown;
        preds.push(`${f.sql} @> ${param(raw)}::jsonb`); tests.push((d, id) => jsonContains(f.get(d, id), want));
        continue;
      }
      if (v === null) { preds.push(`${f.sql} is null`); tests.push((d, id) => f.get(d, id) == null); continue; }
      const range = rangeOf(v);
      if (range) { // paging phase 1b: fixed operators; the bound is a parameter of the field's own type
        if (f.type !== "num" && f.type !== "text") throw new Error(`where: ${kind}.${name} takes no range`);
        for (const [op, x] of range) {
          if (f.type === "num" ? typeof x !== "number" || !Number.isFinite(x) : typeof x !== "string" || x.length > TEXT_BOUND_MAX) throw new Error(`where: ${kind}.${name} takes a ${f.type === "num" ? "finite number" : "text"} bound`);
          preds.push(f.type === "num" ? `${f.sql} ${RANGE_SQL[op]} ${param(x)}::numeric` : `${f.sql} collate "C" ${RANGE_SQL[op]} ${param(x)}::text`);
          tests.push((d, id) => { const y = f.get(d, id); return f.type === "num" ? typeof y === "number" && inRange(op, y < (x as number) ? -1 : y > (x as number) ? 1 : 0) : typeof y === "string" && inRange(op, cmpC(y, x as string)); });
        }
        continue;
      }
      if (f.type === "num") throw new Error(`where: ${kind}.${name} takes null or a range`);
      if (f.type === "bool") {
        if (typeof v !== "boolean") throw new Error(`where: ${kind}.${name} takes true, false or null`);
        preds.push(`${f.sql} = ${param(v)}::boolean`); tests.push((d, id) => f.get(d, id) === v);
        continue;
      }
      if (typeof v === "string") { preds.push(`${f.sql} = ${param(v)}::text`); tests.push((d, id) => f.get(d, id) === v); continue; }
      const keys = v && typeof v === "object" && !Array.isArray(v) ? Object.keys(v) : [];
      if (keys.length === 1 && keys[0] === "not") {
        const x = (v as { not: unknown }).not; if (typeof x !== "string") throw new Error(`where: ${kind}.${name} takes { not: text }`);
        preds.push(`${f.sql} is distinct from ${param(x)}::text`); tests.push((d, id) => f.get(d, id) !== x);
        continue;
      }
      if (keys.length === 1 && (keys[0] === "in" || keys[0] === "notIn")) {
        const xs = (v as Record<string, unknown>)[keys[0]];
        if (!Array.isArray(xs) || !xs.length || xs.length > WHERE_IN_MAX || !xs.every((x) => typeof x === "string")) throw new Error(`where: ${kind}.${name} takes 1 to ${WHERE_IN_MAX} texts`);
        const set = new Set(xs as string[]);
        if (keys[0] === "in") { preds.push(`${f.sql} = any(${param([...set])}::text[])`); tests.push((d, id) => { const x = f.get(d, id); return typeof x === "string" && set.has(x); }); }
        else { // paging phase 2: none of them; a missing value is none of them (as `not` counts it different), so an unknown comparison is true
          preds.push(`coalesce(${f.sql} <> all(${param([...set])}::text[]), true)`); tests.push((d, id) => { const x = f.get(d, id); return typeof x !== "string" || !set.has(x); });
        }
        continue;
      }
      if (keys.length === 1 && keys[0] === "has") { // paging phase 2: search, ignoring case; strpos, so % and _ are plain characters
        const x = (v as { has: unknown }).has;
        if (typeof x !== "string" || !x.length || x.length > HAS_MAX) throw new Error(`where: ${kind}.${name} takes { has: 1 to ${HAS_MAX} characters }`);
        const want = x.toLowerCase();
        preds.push(`strpos(lower(${f.sql}), ${param(want)}::text) > 0`); tests.push((d, id) => { const y = f.get(d, id); return typeof y === "string" && y.toLowerCase().includes(want); });
        continue;
      }
      throw new Error(`where: ${kind}.${name} takes a text, null, { in }, { notIn }, { not } or { has }`);
    }
    return { preds, tests };
  };
  const top = one(where, 0);
  return { sql: top.preds.map((p) => ` and ${p}`).join(""), args, test: (d, id) => top.tests.every((t) => t(d, id)) };
}

/** Paging phase 2: a field `countBy` may group by: a reviewed text or bool field of `kind` (named in code, never by a request). */
export function groupField(kind: string, name: string): FieldDef {
  const reg = Object.hasOwn(WS_FIELDS, kind) ? WS_FIELDS[kind] : null; const f = reg && Object.hasOwn(reg, name) ? reg[name] : null;
  if (!f || (f.type !== "text" && f.type !== "bool")) throw new Error(`where: ${String(kind).slice(0, 40)}.${String(name).slice(0, 40)} is not a reviewed field to group by`);
  return f;
}
/** A record's value of a grouped field as the database returns it: a text, a boolean or null. A JSON object or array in a text field (the
 *  server never writes one there) is grouped as "(JSON)" here, where the database would group it under its JSON text. */
export function groupValue(f: FieldDef, d: Obj, id: string): string | boolean | null {
  const v = f.get(d, id); return v === NOT_TEXT ? "(JSON)" : typeof v === "string" || typeof v === "boolean" ? v : null;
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
