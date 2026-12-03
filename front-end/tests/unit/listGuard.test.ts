import { describe, expect, it } from "vitest";
import { SMALL_KINDS, isSmallKind } from "@/server/ws/smallKinds";
import { listCalls, type ListCall } from "./listGuardScan";

/* Paging phase 0: a static guard on the workspace store's `list` (the oldest 5,000 records of a kind, store.ts WS_LIST_LIMIT). Every
   `<tx>.list(...)` call in src/server must read a kind of the small-kinds registry (src/server/ws/smallKinds.ts), or be one of the call sites
   below, still to be migrated to the targeted reads (`find`, `exists`, `count`, `scan`, `getMany`). The counts are exact both ways: a new call
   fails, and a migrated call fails until its entry is lowered or removed, so the allowlist always says what is left. Removing entries is how
   the later phases show their progress. */

/** Workspace lists still to be migrated, by file, kind and number of calls. "display": a screen's or the API's list (phases 2 and 3: server
 *  paging and filtering); "check": a rule or a sweep reads it (phase 1b migrates these; those left are named in the report). A kind of "?" is
 *  chosen at run time. */
const TO_MIGRATE: Readonly<Record<string, Readonly<Record<string, number>>>> = {
  "src/server/trustpublic.ts": {
    "trust-request": 2, // display: a visitor's own requests (view); check: rate limit, one pending, organisation and overall caps (request) — 1b
    "trust-sub": 2, // check: unsubscribe by token; the update emails' fan-out (capped at 2,000) — 1b
    answer: 1, // display: the chatbot's verified answers
  },
  "src/server/ws/access.ts": {
    contractor: 1, // check: personRef, a contractor by id or name — 1b
    grant: 2, // display: the inventory; check: an access review's population — 1b
    "access-request": 3, // display: the requests; check: the same pending request twice (request, recorded access) — 1b
    "access-review": 2, // display: the reviews; check: a grant already in an open review (recertify) — 1b
  },
  "src/server/ws/ai.ts": {
    "ai-system": 3, // check: the built-in assistant's record (signals, registration); display: the register
    "ai-shadow": 1, // display: shadow AI
  },
  "src/server/ws/apikeys.ts": {
    "webhook-delivery": 1, // display: deliveries
    "?": 1, // display: GET /api/v1/<collection> (the company API's read of a whole collection)
  },
  "src/server/ws/assistant.ts": {
    "ai-system": 1, // check: the AI register governs the assistant (archived, blocked or prohibited stops it)
    contractor: 1, // check: people's names to mask in a request
    control: 1, risk: 1, evidence: 1, questionnaire: 1, // check: what an agent's trigger reads (at most 25 records are sent)
    "?": 1, // check: the weekly posture figures (counts of controls, risks, issues, evidence)
    "agent-run": 1, // display: the runs
  },
  "src/server/ws/assurance.ts": {
    test: 5, // check: status follows tests, manual status, the stale automated tests, the sync; display: the tests — 1b
    control: 2, // check: control exception expiry sweep; display: the controls — 1b
    evidence: 1, // check: a manual Pass needs independent evidence (GAP-091) — 1b
  },
  "src/server/ws/audits.ts": {
    "risk-snapshot": 1, // display: snapshots shared with an engagement
    "audit-package": 1, // display: evidence packages of the audit log
  },
  "src/server/ws/commitments.ts": {
    incident: 2, // check: the active incident; display: incidents
    commitment: 2, // display: commitments and their analysis
  },
  "src/server/ws/delegation.ts": {
    delegation: 4, // check: sweepDelegations, actsAs, one live delegation and no loops; display: a person's delegations — 1b
  },
  "src/server/ws/evidence.ts": { evidence: 1 }, // display: the evidence register
  "src/server/ws/evidenceRequests.ts": {
    "evidence-request": 3, // check: the overdue and reminder sweep, one open request per person and target — 1b; display: the requests
  },
  "src/server/ws/exportFlags.ts": {
    "export-flag": 3, // check: the "allow once" sweep and lookup; display: flagged exports
  },
  "src/server/ws/insight.ts": {
    issue: 2, risk: 2, "access-request": 1, "evidence-request": 2, evidence: 2, vendor: 1, control: 1, "export-flag": 1, // display: My Work and Overview
    "vendor-request": 1, // check: one pending request per vendor name, 20 per requester — 1b
  },
  "src/server/ws/integrations.ts": {
    "integration-run": 2, // check: runs pruned to the newest 200; display: runs
    "ai-shadow": 1, "ai-system": 1, vendor: 1, // check: what discovery already knows
    test: 1, // display: the integration's tests
  },
  "src/server/ws/issues.ts": { issue: 1 }, // display: the issues
  "src/server/ws/people.ts": { grant: 1, contractor: 1 }, // display: the workforce (People)
  "src/server/ws/policies.ts": {
    "policy-ack": 4, // display: acknowledgements; check: the acknowledgement reminder — 1b
    policy: 4, // check: emergency changes that lapse, My Work's decisions; display: the policies
  },
  "src/server/ws/questionnaires.ts": {
    "vendor-questionnaire": 1, questionnaire: 1, // display
    answer: 2, // display: the library; check: drafting from the library
  },
  "src/server/ws/reports.ts": { risk: 1, control: 1, "access-review": 1, grant: 1, vendor: 1, issue: 1 }, // display: generated report figures
  "src/server/ws/risk.ts": {
    risk: 3, // check: sweepRisk, the register snapshot's population — 1b; display: the register
    "risk-import": 2, // check: sweepRisk's staged imports, the import decision's staged file — 1b
    "risk-snapshot": 1, // display: snapshots
  },
  "src/server/ws/routes.ts": { control: 1 }, // display: the number of controls in an export's audit entry
  "src/server/ws/trust.ts": {
    "trust-account": 1, // check: the accounts and their viewers (accountsOf)
    answer: 2, vendor: 1, control: 1, "trust-activity": 1, "trust-history": 1, // display: the page and the admin view
    "trust-request": 3, // display: requests; check: a member's rate limit, one pending, 200 pending — 1b
    "trust-chat": 2, // display: questions; check: a member's 20 questions an hour — 1b
    "trust-sub": 1, // display: the number of subscribers
  },
  "src/server/ws/vendors.ts": {
    "vendor-questionnaire": 5, // check: a portal contact's questionnaires, one waiting questionnaire per vendor — 1b; display: contacts
    vendor: 2, // check: vendor names are unique — 1b; display: the vendors
    "vendor-request": 1, // display: requests
  },
};
/** Lists of other stores, never the workspace store: the platform's own records (PTx, server/platstore.ts, read by platform staff and jobs),
 *  a company's view of them (CompanyView), stored files and CSP reports. Listed so that a workspace list never hides among them. */
const OTHER_STORES: Readonly<Record<string, Readonly<Record<string, Readonly<Record<string, number>>>>>> = {
  "src/server/admin8.ts": { t: { "billing-entry": 3, "billing-account": 2, "billing-invoice": 1, "billing-plan-answer": 1, "billing-plan-request": 1, "billing-checkout": 2 } },
  "src/server/billing.ts": { t: { "billing-rate": 1 } },
  "src/server/closure.ts": { t: { "company-closure": 2 } },
  "src/server/erasure.ts": { t: { "account-erasure": 1 } },
  "src/server/platform.ts": { t: { "company-closure": 1 } },
  "src/server/purge.ts": { t: { "purge-run": 1 } },
  "src/server/closing.ts": { v: { "company-closure": 1 } },
  "src/server/ws/billingws.ts": { v: { "billing-account": 2, "billing-invoice": 2, "billing-plan-answer": 2, "billing-entry": 1, "billing-plan-request": 2, "billing-checkout": 1 } },
  "src/server/core.ts": { "d.csp": { "?": 1 } },
  "src/server/checkpoint.ts": { "d.files": { "platform/audit-checkpoints": 1 } },
  "src/server/ws/files.ts": { "this.client()": { "?": 1 } },
};

const count = (calls: ListCall[]) => { const m = new Map<string, number>(); for (const c of calls) m.set(`${c.file}|${c.receiver}|${c.kind}`, (m.get(`${c.file}|${c.receiver}|${c.kind}`) ?? 0) + 1); return m; };
/** What the guard refuses in these calls (empty: nothing). */
function violations(calls: ListCall[], toMigrate = TO_MIGRATE): string[] {
  const out: string[] = []; const ws: ListCall[] = []; const other: ListCall[] = [];
  for (const c of calls) (OTHER_STORES[c.file]?.[c.receiver] ? other : ws).push(c);
  const seen = count(other);
  for (const [file, recv] of Object.entries(OTHER_STORES)) for (const [r, kinds] of Object.entries(recv)) for (const [kind, n] of Object.entries(kinds)) {
    const k = `${file}|${r}|${kind}`; if ((seen.get(k) ?? 0) !== n) out.push(`${k}: ${seen.get(k) ?? 0} call(s), ${n} listed (another store)`); seen.delete(k);
  }
  for (const k of seen.keys()) out.push(`${k}: not listed (another store)`);
  const per = new Map<string, number>();
  for (const c of ws) {
    if (isSmallKind(c.kind)) continue;
    const k = `${c.file}|${c.kind}`; per.set(k, (per.get(k) ?? 0) + 1);
  }
  for (const [k, n] of per) {
    const [file, kind] = k.split("|"); const allowed = toMigrate[file]?.[kind] ?? 0;
    if (n > allowed) out.push(`${file}: ${n} list(s) of "${kind}", ${allowed} allowed — read a large kind with the targeted reads (find, exists, count, scan, getMany), or add the kind to SMALL_KINDS with its bound`);
  }
  for (const [file, kinds] of Object.entries(toMigrate)) for (const [kind, n] of Object.entries(kinds)) {
    const found = per.get(`${file}|${kind}`) ?? 0;
    if (found < n) out.push(`${file}: ${found} list(s) of "${kind}" left, ${n} listed — lower or remove the allowlist entry`);
    if (isSmallKind(kind)) out.push(`${file}: "${kind}" is a small kind and needs no allowlist entry`);
  }
  return out;
}

describe("paging phase 0: the static guard on the store's list", () => {
  const calls = listCalls();
  it("finds the calls (the parser works on this tree)", () => {
    expect(calls.length).toBeGreaterThan(100);
    expect(calls).toContainEqual(expect.objectContaining({ file: "src/server/ws/delegation.ts", receiver: "t", kind: "delegation" }));
    expect(calls).toContainEqual(expect.objectContaining({ file: "src/server/ws/evidenceRequests.ts", kind: "evidence-request" })); // ER_KIND resolved
  });
  it("passes on the current tree: every list reads a small kind or an allowlisted call site", () => {
    expect(violations(calls)).toEqual([]);
  });
  it("fails on a new list of a large kind, wherever it is and whatever the transaction is called", () => {
    const add = (c: Partial<ListCall>) => [...calls, { file: "src/server/ws/vendors.ts", receiver: "t", kind: "vendor", line: 1, ...c }];
    expect(violations(add({}))).toEqual([expect.stringMatching(/^src\/server\/ws\/vendors\.ts: 3 list\(s\) of "vendor", 2 allowed/)]);
    expect(violations(add({ file: "src/server/ws/newModule.ts", kind: "risk" }))).toHaveLength(1);
    expect(violations(add({ receiver: "tt" }))).toHaveLength(1); // another name for the unit of work
    expect(violations(add({ kind: "?" }))).toHaveLength(1); // a kind chosen at run time
    expect(violations(add({ file: "src/server/admin8.ts", kind: "billing-entry" }))).toHaveLength(1); // more lists of another store must be listed too
    expect(violations(add({ kind: "kb-doc" }))).toEqual([]); // a small kind is fine
  });
  it("fails when an allowlisted call is gone, so the list always says what is left", () => {
    expect(violations(calls.filter((c) => !(c.file === "src/server/ws/routes.ts" && c.kind === "control")))).toEqual(["src/server/ws/routes.ts: 0 list(s) of \"control\" left, 1 listed — lower or remove the allowlist entry"]);
    expect(violations(calls, { ...TO_MIGRATE, "src/server/ws/x.ts": { fw: 1 } })).toContain("src/server/ws/x.ts: \"fw\" is a small kind and needs no allowlist entry");
  });
  it("every small kind says why it stays small", () => {
    for (const [kind, k] of Object.entries(SMALL_KINDS)) {
      expect(kind).toMatch(/^[a-z][a-z0-9.-]{1,39}$/);
      expect(["rule", "design"]).toContain(k.bound); expect(k.why.length).toBeGreaterThan(30);
    }
  });
});
