/* Server-only. Paging phase 0: the workspace record kinds that stay small, so reading them whole with the store's `list` (the oldest
   WS_LIST_LIMIT records of a kind, store.ts) never misses a record in practice. Every other kind is read with the targeted reads (`find`,
   `exists`, `count`, `scan`, `getMany`) where a rule depends on it; the static guard (tests/unit/listGuard.test.ts) refuses a new `t.list`
   of any kind that is not here, unless the call site is in its commented allowlist of call sites still to be migrated.

   `rule`: bounded by the code (a cap, pruning, or a fixed set of ids), cited. `design`: records an admin creates one at a time (most of them
   behind a second approver), which no company holds thousands of; the code does not cap them yet (an open owner decision: a cap would make
   them `rule`). A kind is added here only with its bound; a kind that can grow with the company's business (people, requests, evidence,
   runs, logs) never is. Changing `list()` or its limit is not this registry's job. */

export interface SmallKind { readonly bound: "rule" | "design"; readonly why: string }

export const SMALL_KINDS: Readonly<Record<string, SmallKind>> = {
  fw: { bound: "rule", why: "one record per framework the company works with (id = the framework's id: the library catalogue or its own custom frameworks), assurance.ts saveFw" },
  "kb-doc": { bound: "rule", why: "at most 500 knowledge base documents (questionnaires.ts: \"The knowledge base holds at most 500 documents.\")" },
  "api-event": { bound: "rule", why: "pushed events are pruned to the newest 200 (apikeys.ts pushEvent, EVENT_CAP)" },
  "api-read-hour": { bound: "rule", why: "one record per API key and hour, removed once the hour's reads are audited (apikeys.ts flushReadHours)" },
  "report-schedule": { bound: "rule", why: "one schedule per report pack of the fixed catalogue (reports.ts: found by name and replaced; REPORT_CATALOGUE)" },
  integration: { bound: "rule", why: "at most 20 connections not disconnected (integrations.ts); a disconnected one stays as a record (design)" },
  webhook: { bound: "rule", why: "at most 20 approved or pending endpoints (apikeys.ts); a deleted one is removed; an unapproved one stays (design)" },
  "fw-custom": { bound: "design", why: "custom frameworks an admin adds one at a time (assurance.ts fwAdd)" },
  agent: { bound: "design", why: "assistant agents an admin creates, each enabled by a second admin (assistant.ts); the certification sweep reads them by autonomy (scan)" },
  "api-key": { bound: "design", why: "API keys an admin requests, each approved by a second admin (apikeys.ts)" },
  "custom-test": { bound: "design", why: "custom tests an admin defines for the company API (apikeys.ts)" },
  "trust-resource": { bound: "design", why: "Trust Center documents an admin publishes, a public one only after a second admin approves (trust.ts)" },
  audit: { bound: "design", why: "audit engagements an admin or owner opens (audits.ts): a few a year" },
  ropa: { bound: "design", why: "RoPA activities an admin adds one at a time: at most 200 not retired (ropa.ts, ROPA_MAX); a retired or discarded one stays as a record (design)" },
  "vendor-question": { bound: "design", why: "the company's own vendor questions a company admin adds one at a time: at most 50 active (lib/vendorQuestions.ts MAX_ACTIVE, ws/vendorQuestions.ts); a retired one stays as a record (design)" },
  "incident-rule": { bound: "design", why: "the company's own notification rules an admin or owner writes one at a time: at most 50 not retired (lib/incidentRules.ts RULES_MAX); a retired one stays as a record (design)" },
  "risk-party": { bound: "design", why: "interested parties of the risk register (ISO/IEC 27001 clause 4.2) an editor adds one at a time (risk.ts)" },
};

export const isSmallKind = (kind: string): boolean => Object.hasOwn(SMALL_KINDS, kind);
