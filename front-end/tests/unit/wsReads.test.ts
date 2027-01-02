import { describe, expect, it, vi } from "vitest";
import { MemoryStore } from "@/server/memory";
import type { Db, Tx } from "@/server/db";
import { UpstreamError } from "@/server/errors";
import { MemoryWsStore, NOTICE_CHUNK, PgWsStore, WsConflict, cmpC, type Actor } from "@/server/ws/store";
import { WS_FIELDS, compileWhere, jsonContains, type Where, type WhereValue } from "@/server/ws/fields";
import { isPrivilegedLevel } from "@/lib/rulesWs";
import { wsReadsContract } from "./wsReadsContract";

/* Paging phase 1a: the store's targeted reads. The contract (wsReadsContract.ts) runs here against the in-memory stand-in and in tests/db
   against Postgres. Here also: the where compiler (reviewed fields only, values only as parameters, fuzzed), the reviewed registry itself,
   jsonb containment, and the exact scoping of every statement the Postgres store sends. Synthetic data only. */
const X = "00000000-0000-4000-8000-0000000000a1", Y = "00000000-0000-4000-8000-0000000000b2";
const actor = (tenantId: string): Actor => ({ id: "00000000-0000-4000-8000-0000000000c3", name: "Alex Kim", role: "admin", tenantId, ip: "198.51.100.7" });

const mem = new MemoryStore(() => 1_800_000_000_000);
wsReadsContract("in-memory stand-in", () => ({
  ws: new MemoryWsStore(mem), X: actor(X), Y: actor(Y), t0: 1_800_000_000_000,
  audits: async (tenantId, action) => mem.auditLog.filter((e) => e.tenantId === tenantId && e.action === action).map((e) => ({ recordKind: e.recordKind ?? null, recordId: e.recordId ?? null })),
}));

/** The registry as reviewed. Changing a field (or adding one) changes this list: review the SQL, and test the field in both stores. */
const NUM = (k: string) => `(case when jsonb_typeof(w.data -> '${k}') = 'number' then (w.data ->> '${k}')::numeric end)`;
/** Paging phase 2: a risk's current likelihood or impact (riskNorm fills a missing one, then sCur's `cl || l`) and its current score. */
const CUR = (c: string, l: string, r: string) => `(case when ${NUM(c)} is not null then coalesce(nullif(${NUM(c)}, 0), ${NUM(l)}) else coalesce(nullif(case when ${NUM(r)} is not null and ${NUM(l)} is not null then greatest(${NUM(r)}, ${NUM(l)} - 1) end, 0), ${NUM(l)}) end)`;
const SCORE = `(${CUR("cl", "l", "rl")} * ${CUR("ci", "i", "ri")})`;
const REVIEWED_FIELDS = [
  "grant.userId (w.data ->> 'userId')", "grant.system (w.data ->> 'system')", "grant.adminLike ((w.data ->> 'level') ~* '^(super.*admin|admin)')",
  // paging phase 2: the account inventory's query
  "grant.status (w.data ->> 'status')", "grant.user (w.data ->> 'user')", "grant.level (w.data ->> 'level')",
  "access-request.userId (w.data ->> 'userId')", "access-request.requesterId (w.data ->> 'requesterId')", "access-request.status (w.data ->> 'status')", "access-request.approvalId (w.data ->> 'approvalId')", "access-request.level (w.data ->> 'level')",
  // paging phase 1b
  "access-review.status (w.data ->> 'status')", "access-review.accounts (w.data -> 'accounts')", "contractor.id (w.data ->> 'id')", "contractor.name (w.data ->> 'name')", "contractor.sponsorId (w.data ->> 'sponsorId')", "contractor.email (w.data ->> 'email')", // BP-017
  "delegation.fromId (w.data ->> 'fromId')", "delegation.toId (w.data ->> 'toId')", "delegation.revokedAt (w.data ->> 'revokedAt')", `delegation.until ${NUM("until")}`,
  "delegation.endedLogged coalesce((w.data ->> 'endedLogged') = 'true', false)",
  "control.ownerId (w.data ->> 'ownerId')",
  "control.archived coalesce(jsonb_typeof(w.data -> 'archived') = 'object', false)", // BP-015
  "control.exceptionOpen (case when jsonb_typeof(w.data -> 'exceptions') = 'array' then exists (select 1 from jsonb_array_elements(w.data -> 'exceptions') e where (e ->> 'expiryLogged') is distinct from 'true') else false end)",
  "test.controls (w.data -> 'controls')", "test.result (w.data ->> 'result')", `test.syncedAt ${NUM("syncedAt")}`, "test.pending coalesce(jsonb_typeof(w.data -> 'pending') = 'object', false)",
  "evidence.controls (w.data -> 'controls')", "evidence.reviewStatus (w.data -> 'review' ->> 'status')", "evidence.reviewerId (w.data -> 'reviewer' ->> 'userId')", "evidence.byId (w.data ->> 'byId')", // BP-019
  // paging phase 2: the evidence register's query (the row's own id, for an external auditor's shared evidence)
  "evidence.rowId w.id", "evidence.id (w.data ->> 'id')", "evidence.name (w.data ->> 'name')", "evidence.type (w.data ->> 'type')", "evidence.by (w.data ->> 'by')",
  "evidence.noFile (case when jsonb_typeof(w.data -> 'attachments') = 'array' then jsonb_array_length(w.data -> 'attachments') = 0 else true end)", // BP-016
  "evidence-request.status (w.data ->> 'status')", "evidence-request.assigneeId (w.data ->> 'assigneeId')", "evidence-request.controlId (w.data ->> 'controlId')", "evidence-request.fw (w.data ->> 'fw')",
  "evidence-request.ref (w.data ->> 'ref')", "evidence-request.engagementId (w.data ->> 'engagementId')", `evidence-request.dueAt ${NUM("dueAt")}`, "evidence-request.reminderSent ((w.data -> 'notified' ->> 'reminder') is not null)",
  "export-flag.status (w.data ->> 'status')", "export-flag.requesterId (w.data ->> 'requesterId')", // paging: the remaining checks
  "policy.ownerId (w.data ->> 'ownerId')",
  "policy.pendingException (case when jsonb_typeof(w.data -> 'exceptions') = 'array' then exists (select 1 from jsonb_array_elements(w.data -> 'exceptions') e where (e ->> 'status') = 'Pending') else false end)",
  "policy-ack.policyId (w.data ->> 'policyId')", "policy-ack.ver (w.data ->> 'ver')", "policy-ack.userId (w.data ->> 'userId')", // WS6: a person's acknowledgements
  "policy-feedback.policyId (w.data ->> 'policyId')", "policy-feedback.userId (w.data ->> 'userId')", // WS6: remarks and concerns by policy and by writer
  "risk.ownerId (w.data ->> 'ownerId')", "risk.status (w.data ->> 'status')", "risk.actions (w.data -> 'actions')", "risk.linked (w.data -> 'linked')", "risk.pendingAcceptance (jsonb_typeof(w.data -> 'pendingAcceptance') = 'object')",
  "risk.acceptanceUntil (w.data -> 'acceptance' ->> 'until')", "risk.acceptanceLogged coalesce((w.data -> 'acceptance' ->> 'expiredLogged') = 'true', false)",
  // paging phase 2: the risk register's query: filters, search, heat-map cells and the current rating band (riskNorm, then sCur and rband)
  "risk.id (w.data ->> 'id')", "risk.title (w.data ->> 'title')", "risk.desc (w.data ->> 'desc')", "risk.cat (w.data ->> 'cat')", "risk.team (w.data ->> 'team')", "risk.jur (w.data ->> 'jur')",
  `risk.l ${NUM("l")}`, `risk.i ${NUM("i")}`, `risk.rl ${NUM("rl")}`, `risk.ri ${NUM("ri")}`, `risk.curL ${CUR("cl", "l", "rl")}`, `risk.curI ${CUR("ci", "i", "ri")}`,
  `risk.curBand (case when ${SCORE} between 20 and 25 then 'Extreme' when ${SCORE} between 11 and 19 then 'High' when ${SCORE} between 6 and 10 then 'Medium' else 'Low' end)`,
  "risk-import.approvalId (w.data ->> 'approvalId')", "risk-import.applied coalesce((w.data ->> 'applied') = 'true', false)",
  "issue.ownerId (w.data ->> 'ownerId')", "issue.status (w.data ->> 'status')",
  // paging phase 2: the issues list's query: severity, owner, search, and the due buckets from the stored due day
  "issue.sev (w.data ->> 'sev')", "issue.owner (w.data ->> 'owner')", "issue.id (w.data ->> 'id')", "issue.title (w.data ->> 'title')", "issue.dueDate (w.data ->> 'dueDate')",
  "issue.dueIsDay coalesce((w.data ->> 'dueDate') ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$', false)",
  // incidents: a row of release 0.9.0 and earlier has no status; the computed fields read it as lib/incidents.ts asIncident does
  `incident.closedAt ${NUM("closedAt")}`, "incident.id (w.data ->> 'id')", `incident.status coalesce((w.data ->> 'status'), (case when ${NUM("closedAt")} is not null then 'Closed' else 'Investigating' end))`,
  "incident.title coalesce((w.data ->> 'title'), (w.data ->> 'summary'))", "incident.severity (w.data ->> 'severity')", "incident.type (w.data ->> 'type')", "incident.lead (w.data ->> 'lead')", "incident.leadId (w.data ->> 'leadId')",
  "incident.reporterId coalesce((w.data ->> 'reporterId'), (w.data ->> 'startedById'))", "incident.restricted coalesce((w.data ->> 'restricted') = 'true', false)", "incident.accessIds (w.data -> 'accessIds')", "incident.links (w.data -> 'links')",
  "incident.followUpOf (w.data ->> 'followUpOf')", `incident.reportedAt coalesce(${NUM("reportedAt")}, ${NUM("startedAt")})`,
  `incident.nextDueAt (case when (w.data ->> 'status') is not null then ${NUM("nextDueAt")} when ${NUM("closedAt")} is null then ${NUM("deadline")} end)`,
  `incident.needsDecision (case when (w.data ->> 'status') is not null then coalesce((w.data ->> 'needsDecision') = 'true', false) else ${NUM("closedAt")} is null end)`,
  "incident-event.incidentId (w.data ->> 'incidentId')", `incident-event.at ${NUM("at")}`, "incident-decision.incidentId (w.data ->> 'incidentId')",
  "incident-notice.incidentId (w.data ->> 'incidentId')", "incident-notice.status (w.data ->> 'status')", `incident-notice.dueAt ${NUM("dueAt")}`, "incident-rule.status (w.data ->> 'status')",
  "ai-system.ownerId (w.data ->> 'ownerId')", "ai-system.status (w.data ->> 'status')",
  "ai-system.builtin (w.data ->> 'builtin')", "ai-system.nameLower (lower(w.data ->> 'name'))", "ai-shadow.nameLower (lower(w.data ->> 'name'))", // paging: the remaining checks
  "agent.autonomy (w.data ->> 'autonomy')", "agent-run.agentId (w.data ->> 'agentId')", "agent-run.decision (w.data ->> 'decision')", "offboard-run.status (w.data ->> 'status')",
  "scim-user.userName (w.data ->> 'userName')", "scim-user.externalId (w.data ->> 'externalId')", "scim-user.gone coalesce(jsonb_typeof(w.data -> 'removedAt') = 'number', false)",
  "trust-request.who (w.data ->> 'who')", "trust-request.whoId (w.data ->> 'whoId')", "trust-request.status (w.data ->> 'status')", `trust-request.atMs ${NUM("atMs")}`,
  "trust-chat.whoId (w.data ->> 'whoId')", `trust-chat.atMs ${NUM("atMs")}`, "trust-sub.token (w.data ->> 'token')", "trust-sub.userId (w.data ->> 'userId')", "trust-nda-acceptance.accountId (w.data ->> 'accountId')", "trust-fanout.done coalesce((w.data ->> 'done') = 'true', false)",
  "vendor.nameLower (lower(w.data ->> 'name'))", "vendor-request.status (w.data ->> 'status')", "vendor-request.requesterId (w.data ->> 'requesterId')", "vendor-request.nameLower (lower(w.data ->> 'name'))",
  "vendor-questionnaire.vendorId (w.data ->> 'vendorId')", "vendor-questionnaire.status (w.data ->> 'status')", "vendor-questionnaire.portalEmail (w.data -> 'portal' ->> 'email')",
  // My Work: what can still be a task
  "questionnaire.status (w.data ->> 'status')", "questionnaire.assignees (w.data -> 'assignees')", "answer.verified coalesce((w.data ->> 'verified') = 'true', false)", "commitment.status (w.data ->> 'status')",
];

describe("what a unit of work passes on when it fails", () => {
  it("the stand-in as Db.tx: an expected refusal unchanged, any other error as a failed step", async () => {
    const run = (e: Error) => new MemoryWsStore(new MemoryStore(() => 0)).tx(actor(X), 0, async () => { throw e; }).catch((x: unknown) => x);
    const no = new WsConflict("Someone else changed it."); expect(await run(no)).toBe(no); expect(await run(new Error("unexpected"))).toMatchObject({ name: "UpstreamError", step: "db.tx" });
  });
});

describe("paging phase 1a: the reviewed field registry and the where compiler", () => {
  it("holds exactly the reviewed fields", () => {
    expect(Object.entries(WS_FIELDS).flatMap(([k, fs]) => Object.entries(fs).map(([n, f]) => `${k}.${n} ${f.sql}`))).toEqual(REVIEWED_FIELDS);
  });

  it("compiles to reviewed expressions, fixed operators and numbered parameters", () => {
    const c = compileWhere("grant", { userId: "u1", system: { in: ["Vault", "HR", "Vault"] }, adminLike: true }, 4);
    expect(c.sql).toBe(" and (w.data ->> 'userId') = $4::text and (w.data ->> 'system') = any($5::text[]) and ((w.data ->> 'level') ~* '^(super.*admin|admin)') = $6::boolean");
    expect(c.args).toEqual(["u1", ["Vault", "HR"], true]);
    expect(compileWhere("risk", { ownerId: null, status: { not: "Closed" }, actions: { contains: [{ ownerId: "u1" }] } }, 3)).toEqual(expect.objectContaining({
      sql: " and (w.data ->> 'ownerId') is null and (w.data ->> 'status') is distinct from $3::text and (w.data -> 'actions') @> $4::jsonb", args: ["Closed", '[{"ownerId":"u1"}]'] }));
    expect(compileWhere("contractor", {}, 3)).toEqual(expect.objectContaining({ sql: "", args: [] })); // nothing to filter: any valid kind
  });

  it("refuses unknown kinds and fields, prototype keys, and values of the wrong type or size", () => {
    const bad: [string, unknown][] = [
      ["grant", { tier: "Admin" }], ["grant", JSON.parse('{"__proto__": "x"}')], ["grant", { constructor: "x" }], ["grant", { toString: "x" }],
      ["contractor", { userId: "u1" }], ["grant", { userId: 1 }], ["grant", { userId: ["u1"] }], ["grant", { userId: { in: [] } }], ["grant", { userId: { in: [1] } }],
      ["grant", { userId: { in: Array.from({ length: 1001 }, (_, i) => `u${i}`) } }], ["grant", { userId: { in: ["u1"], not: "u2" } }], ["grant", { userId: { not: null } }],
      ["grant", { adminLike: "true" }], ["grant", { adminLike: { in: ["true"] } }], ["risk", { actions: null }], ["risk", { actions: "u1" }], ["risk", { actions: { contains: undefined } }],
      ["risk", { actions: { contains: "x".repeat(5000) } }], ["grant", null], ["grant", ["userId"]],
    ];
    for (const [kind, where] of bad) expect(() => compileWhere(kind, where as Where, 3), JSON.stringify(where)?.slice(0, 80)).toThrow(/^where: |^fields/);
    expect(() => compileWhere("grant", {}, 0)).toThrow(/where:/);
  });

  it("fuzz: whatever the values, the text is only the reviewed fragments; the values travel as parameters, untouched", () => {
    let seed = 20261202; const rnd = () => ((seed = (seed * 1103515245 + 12345) % 2 ** 31) / 2 ** 31);
    const CH = ["'", '"', "\\", "$", "$1", ";", "--", "/*", "*/", " or 1=1", ")", "(", "::text", "\u0000", "‮", "é", "😀", "%", "_", "\n", "w.data", "and", " "];
    const str = () => Array.from({ length: Math.floor(rnd() * 12) }, () => CH[Math.floor(rnd() * CH.length)]).join("");
    // one fragment: the field's own reviewed SQL, one fixed operator, one numbered parameter (paging phase 1b: ranges, one fragment per bound)
    const ONE = {
      text: String.raw`(?:= \$\d+::text|= any\(\$\d+::text\[\]\)|is distinct from \$\d+::text|is null|collate "C" (?:>|>=|<|<=) \$\d+::text)`,
      bool: String.raw`(?:= \$\d+::boolean|is null)`, json: String.raw`(?:@> \$\d+::jsonb)`, num: String.raw`(?:is null|(?:>|>=|<|<=) \$\d+::numeric)`,
    };
    const esc = (x: string) => x.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    for (let n = 0; n < 500; n++) {
      const kinds = Object.keys(WS_FIELDS); const kind = kinds[Math.floor(rnd() * kinds.length)]; const fields = Object.keys(WS_FIELDS[kind]);
      const where: Record<string, WhereValue> = {};
      for (const f of fields) if (rnd() < 0.6) {
        const type = WS_FIELDS[kind][f].type; const r = rnd();
        where[f] = type === "json" ? { contains: rnd() < 0.5 ? [{ ownerId: str() }] : str() } : type === "bool" ? (r < 0.4 ? true : r < 0.8 ? false : null)
          : type === "num" ? (r < 0.3 ? null : r < 0.6 ? { lt: Math.floor(rnd() * 1e13) } : { gte: rnd() * 100, lte: 1e13 })
          : r < 0.3 ? str() : r < 0.45 ? { in: [str(), str()] } : r < 0.6 ? { not: str() } : r < 0.8 ? { gte: str(), lt: str() } : null;
      }
      const first = 3 + Math.floor(rnd() * 4); const c = compileWhere(kind, where, first);
      let rest = c.sql; let next = first;
      for (const [name, v] of Object.entries(where)) { // the fragments, in the where's order
        const f = WS_FIELDS[kind][name];
        const bounds = v && typeof v === "object" && !("in" in v) && !("not" in v) && !("contains" in v) ? Object.keys(v).length : 1;
        for (let b = 0; b < bounds; b++) {
          const m = new RegExp(`^ and ${esc(f.sql)} ${ONE[f.type]}`).exec(rest);
          expect(m, rest.slice(0, 200)).not.toBeNull();
          for (const p of m![0].slice(f.sql.length + 5).matchAll(/\$(\d+)/g)) expect(Number(p[1])).toBe(next++);
          rest = rest.slice(m![0].length);
        }
      }
      expect(rest).toBe("");
      expect(c.args.length).toBe(next - first);
      for (const [f, v] of Object.entries(where)) { // every text value is among the parameters exactly as given
        if (typeof v === "string") expect(c.args).toContain(v);
        else if (v && typeof v === "object" && "not" in v) expect(c.args).toContain(v.not);
        else if (v && typeof v === "object" && "in" in v) expect(c.args).toContainEqual([...new Set(v.in)]);
        else if (v && typeof v === "object" && "contains" in v) expect(c.args).toContain(JSON.stringify(v.contains));
        else if (v && typeof v === "object") for (const b of Object.values(v)) expect(c.args).toContain(b); // a range's bounds
        void f;
      }
    }
  });

  it("field names never come from outside the registry: any other name is refused", () => {
    let seed = 7; const rnd = () => ((seed = (seed * 1103515245 + 12345) % 2 ** 31) / 2 ** 31);
    for (let n = 0; n < 300; n++) {
      const name = Array.from({ length: 1 + Math.floor(rnd() * 20) }, () => "abcdefghIJK_') -;*".charAt(Math.floor(rnd() * 18))).join("");
      const known = Object.hasOwn(WS_FIELDS.grant, name);
      if (known) expect(() => compileWhere("grant", { [name]: null }, 3)).not.toThrow();
      else expect(() => compileWhere("grant", { [name]: "x" }, 3)).toThrow(/is not a reviewed field/);
    }
  });

  it("the admin-like predicate is a superset of isPrivilegedLevel (callers decide with the rule itself)", () => {
    const like = (level: unknown) => WS_FIELDS.grant.adminLike.get({ level });
    for (const l of ["Admin", "admin", "ADMIN", "Administrator", "admin-ro", "Super Admin", "superadmin", "Super Admin", "super\nadmin", "SUPER  ADMIN"]) {
      expect(like(l), l).toBe(true); if (isPrivilegedLevel(l)) expect(like(l)).toBe(true);
    }
    for (const l of ["Read", "Write", "Owner", " admin", "sudo", ""]) { expect(isPrivilegedLevel(l), l).toBe(false); expect(like(l), l).toBe(false); }
    expect(like("superuser admin")).toBe(true); expect(isPrivilegedLevel("superuser admin")).toBe(false); // the superset; the rule decides
    expect(like(undefined)).toBeNull(); expect(like(null)).toBeNull();
  });

  it("jsonb containment as Postgres defines it", () => {
    expect(jsonContains([1, 2, 3], [3, 1])).toBe(true); expect(jsonContains([1, 2], [1, 1])).toBe(true);
    expect(jsonContains({ a: [1, 2], b: "x" }, { a: [2] })).toBe(true); expect(jsonContains({ a: 1 }, { a: 1, b: null })).toBe(false);
    expect(jsonContains({ a: null }, { a: null })).toBe(true); expect(jsonContains([{ a: 1, b: 2 }], [{ a: 1 }])).toBe(true);
    expect(jsonContains([{ a: 1 }, { b: 2 }], [{ a: 1, b: 2 }])).toBe(false); // one element must hold both
    expect(jsonContains(["foo", "bar"], "foo")).toBe(true); expect(jsonContains({ a: ["foo"] }, { a: "foo" })).toBe(false); // a scalar in an array: top level only
    expect(jsonContains([[1, 2]], [1])).toBe(false); expect(jsonContains([[1, 2]], [[1]])).toBe(true);
    expect(jsonContains(1, 1)).toBe(true); expect(jsonContains("1", 1)).toBe(false); expect(jsonContains(undefined, [])).toBe(false); expect(jsonContains(null, [])).toBe(false);
  });

  it("compares ids by code point, as the C collation does (not the locale)", () => {
    expect(["a", "B", "g-1", "G-9", "G-10", "Z", "é", "😀", "￿"].sort(cmpC)).toEqual(["B", "G-10", "G-9", "Z", "a", "g-1", "é", "￿", "😀"]);
  });
});

describe("paging phase 1a: every statement of the targeted reads keeps the list's scoping", () => {
  it("this company, this kind, not removed; values only as parameters; in the unit of work's own connection", async () => {
    const sent: { text: string; values: unknown[]; ctx: unknown }[] = [];
    const db = { tx: async (ctx: unknown, work: (q: Tx) => Promise<unknown>) => work({ query: async (text: string, values: unknown[] = []) => { sent.push({ text, values, ctx }); return []; } } as Tx) } as unknown as Db;
    const ws = new PgWsStore(db, new MemoryStore(() => 1));
    const evil = "x' or tenant_id <> tenant_id --";
    await ws.tx(actor(X), 1, async (t) => {
      await t.getMany("grant", ["G-1", evil]); await t.find("grant", { userId: evil }); await t.find("grant", { userId: { in: [evil] } }, { order: "desc" });
      await t.exists("risk", { actions: { contains: [{ ownerId: evil }] } }); await t.count("grant", { userId: { not: evil } }); await t.count("contractor");
      await t.scan("grant", { adminLike: true }, () => undefined); await t.scan("grant", { userId: evil }, () => undefined, { order: "desc" });
    });
    expect(sent).toHaveLength(8);
    for (const s of sent) {
      expect(s.text).toContain("from ws_records w");
      expect(s.text).toMatch(/where w\.tenant_id = \$1 and w\.kind = \$2 and w\.deleted_ms is null(\s|$|\))/);
      expect(s.values[0]).toBe(X); expect(["grant", "risk", "contractor"]).toContain(s.values[1]);
      expect(s.text).not.toContain(evil); expect(s.text).not.toContain("tenant_id <>");
      expect(s.ctx).toEqual({ tenantId: X, userId: actor(X).id }); // the same unit of work (row level security binds the company too)
    }
    expect(sent.filter((s) => /order by/.test(s.text)).every((s) => /order by w\.created_ms( desc)?, w\.id collate "C"( desc)?( limit \$3)?$/.test(s.text))).toBe(true);
    expect(JSON.stringify(sent.map((s) => s.values))).toContain(JSON.stringify(evil).slice(1, -1)); // the value went as a parameter
  });

  it("logs a refused read for the operator without any value", async () => {
    const err = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const ws = new MemoryWsStore(new MemoryStore(() => 1));
    await ws.tx(actor(X), 1, async (t) => { await t.insert("grant", "G-1", { userId: "secret-person" }); await t.insert("grant", "G-2", { userId: "secret-person" }); });
    await expect(ws.tx(actor(X), 2, (t) => t.find("grant", { userId: "secret-person" }, { limit: 1 }))).rejects.toThrow(/more matching records/);
    expect(err).toHaveBeenCalledWith(JSON.stringify({ level: "error", event: "ws.read.too_large", op: "find", kind: "grant", limit: 1 }));
    expect(JSON.stringify(err.mock.calls)).not.toContain("secret-person");
    err.mockRestore();
  });
});

describe("two people change the same records at the same moment", () => {
  it.each(["40001", "40P01", "23505"])("the database's refusal %s asks the person to reload and try again", async (code) => {
    const db = { tx: async () => { throw new UpstreamError("db.query", code); } } as unknown as Db;
    await expect(new PgWsStore(db, new MemoryStore(() => 1)).tx(actor(X), 1, async () => null)).rejects.toThrow(WsConflict);
  });
});

describe("a unit of work's notices are written together once it has committed", () => {
  const who = (i: number) => `00000000-0000-4000-8000-${String(i).padStart(12, "0")}`;
  const setup = () => {
    const store = new MemoryStore(() => 1); const calls: number[] = []; store.insertNotice = async () => { throw new Error("one by one"); };
    const ws = new PgWsStore({ tx: async (_: unknown, work: (q: Tx) => Promise<unknown>) => work({ query: async () => [] } as unknown as Tx) } as unknown as Db, store);
    return { store, calls, ws, send: (n: number) => ws.tx(actor(X), 1, async (t) => { for (let i = 0; i < n; i++) { await t.notify(who(i), "Synthetic notice", "/ws/vendors"); await t.notify(who(i), "Synthetic notice"); } }) };
  };
  it("in chunks, the same text to the same person once", async () => {
    const { store, calls, send } = setup(); const got: string[] = []; store.insertNotices = async (ns) => { calls.push(ns.length); got.push(...ns.map((n) => n.userId)); expect(ns[0]).toMatchObject({ tenantId: X, link: "/ws/vendors", at: 1 }); };
    await send(NOTICE_CHUNK + 20); expect(calls).toEqual([NOTICE_CHUNK, 20]); expect(new Set(got).size).toBe(NOTICE_CHUNK + 20);
  });
  it("one refused row (a person erased meanwhile) leaves out that one only; any other error is not tried again and never fails the change", async () => {
    const { store, calls, send } = setup(); const got = new Set<string>();
    store.insertNotices = async (ns) => { if (ns.some((n) => n.userId === who(3))) throw new UpstreamError("db.notices", "23503"); for (const n of ns) got.add(n.userId); };
    await send(20); expect(got.size).toBe(19);
    store.insertNotices = async (ns) => { calls.push(ns.length); throw new UpstreamError("db.notices", "57014"); };
    await send(20); expect(calls).toEqual([20]);
  });
});
