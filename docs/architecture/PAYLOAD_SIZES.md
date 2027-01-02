# Payload sizes of the module data routes

Paging phase 0. Every `GET /api/ws/data/<module>` route sends a module's whole list to the screen. A serverless function on Vercel may answer
at most **4.5 MB**; past that the screen gets an error instead of its data. This page records how big each answer gets as a company grows, so
paging phase 2 starts with the routes that need it first.

## How it is measured

`front-end/tests/unit/payloadSizes.test.ts`, run with the unit tests:

- Each route is answered by the server's own `handle` (the response guard included), for a company admin (who sees the most), in a fresh
  in-memory company whose record kinds are filled with synthetic records in the shapes the server writes: realistic text lengths (titles of
  about 50 characters, descriptions of about 240, a policy of about 1,500), two attachments per evidence item, four history entries per risk,
  one vendor in five with a 128-pixel logo (about 6 KB), a questionnaire of 40 questions, an access review holding a tenth of the grants.
- The main kinds are filled with N records each (1,000, and 5,000 in a manual run); kinds that grow more slowly with a share of N, and kinds
  that do not grow with the company's activity with a fixed count (the table says which). Small kinds (`src/server/ws/smallKinds.ts`) are at
  their own size.
- The size is the UTF-8 length of the JSON body, before compression.
- The test fails when a route answers more than 4.5 MB at 1,000 records, unless the route is in its `KNOWN_OVER` list (reported here); a
  listed route that falls under the limit fails too, until it is removed from the list.
- `PAYLOAD_5000=1` adds the 5,000 case, `PAYLOAD_REPORT=<file>` writes the table below.

Run of 2026-12-03 (`PAYLOAD_5000=1`); the rows of actionable, commitments and incidents are from a run of 2027-01-01, after the Incidents module was added:

| Route | Kinds (N each; ×f: that share of N; (n): a fixed count) | 1,000 each | 5,000 each |
|---|---|---:|---:|
| `GET ws/data/access` | grant, access-request, contractor (×0.2), access-review (8) | 1.03 MB | 5.17 MB **over 4.5 MB** |
| `GET ws/data/actionable` | issue, risk, access-request, evidence-request, evidence, policy (60), policy-ack, vendor-request (×0.2), incident (×0.5), incident-decision (×0.5), incident-notice (×0.5) | 0.06 MB | 0.29 MB |
| `GET ws/data/ai` | ai-system, ai-shadow | 2.42 MB | 12.11 MB **over 4.5 MB** |
| `GET ws/data/api` | webhook-delivery | 0.04 MB | 0.04 MB |
| `GET ws/data/assistant` | agent-run | 0.15 MB | 0.15 MB |
| `GET ws/data/auditlog` | — (2,000 audit entries at most; the route sends a page of 500) | 0.18 MB | 0.18 MB |
| `GET ws/data/audits` | risk-snapshot (×0.02) | 0.18 MB | 0.18 MB |
| `GET ws/data/billingws` | — (120 monthly invoices and payments) | 0.05 MB | 0.05 MB |
| `GET ws/data/commitments` | commitment | 0.47 MB | 2.37 MB |
| `GET ws/data/controls` | control, test | 1.21 MB | 5.87 MB **over 4.5 MB** |
| `GET ws/data/evidence` | evidence | 1.72 MB | 8.62 MB **over 4.5 MB** |
| `GET ws/data/evidence-requests` | evidence-request | 1.43 MB | 7.17 MB **over 4.5 MB** |
| `GET ws/data/frameworks` | — | 0.01 MB | 0.01 MB |
| `GET ws/data/incidents` | incident, incident-decision (the counts, the rules and one page of 50 decisions) | 0.05 MB | 0.05 MB |
| `GET ws/data/integrations` | test | 0.02 MB | 0.02 MB |
| `GET ws/data/issues` | issue | 1.05 MB | 5.25 MB **over 4.5 MB** |
| `GET ws/data/me` | policy (60), policy-ack | 0.09 MB | 0.09 MB |
| `GET ws/data/overview` | risk, control, issue, evidence, vendor, evidence-request | 0.00 MB | 0.00 MB |
| `GET ws/data/people` | grant, contractor (×0.2) | 0.07 MB | 0.36 MB |
| `GET ws/data/people-approvals` | — | 0.00 MB | 0.00 MB |
| `GET ws/data/policies` | policy (60), policy-ack | 0.28 MB | 0.28 MB |
| `GET ws/data/questionnaires` | questionnaire, answer, vendor-questionnaire (×0.2) | 15.10 MB **over 4.5 MB** | 74.80 MB **over 4.5 MB** |
| `GET ws/data/reports` | — | 0.00 MB | 0.00 MB |
| `GET ws/data/risk` | risk, risk-snapshot (×0.02) | 1.64 MB | 8.21 MB **over 4.5 MB** |
| `GET ws/data/trust` | trust-request, trust-chat, trust-account (×0.2), trust-sub, trust-activity, trust-history (×0.1), answer (×0.2), vendor (×0.2), control (×0.2) | 0.53 MB | 2.23 MB |
| `GET ws/data/vendors` | vendor, vendor-request (×0.2), vendor-questionnaire (×0.5) | 3.81 MB (near) | 19.10 MB **over 4.5 MB** |

"(near)": at least three quarters of the limit.

## Findings

1. **Questionnaires is over the limit at 1,000 questionnaires** (15.1 MB; in the test's `KNOWN_OVER`). Every questionnaire is sent with all its
   questions and answers, about 15 KB for a short one of 40 questions, so the screen fails from about 300 questionnaires (fewer with longer
   ones). Phase 2 first: the list should send a summary and the answers only with the questionnaire that is opened.
2. **Vendors is near the limit at 1,000 vendors** (3.8 MB) and over it from about 1,200: the vendors' logos (sent inline as data URLs) and
   the questionnaires' answers make most of it.
3. Over the limit at 5,000 records of their main kind, in order of size: AI register (12.1 MB; over from about 1,900 systems, each sent with
   its impact assessment and EU classification), evidence (8.6 MB; about 2,600 items), risk (8.2 MB; about 2,700 risks), evidence requests
   (7.2 MB; about 3,100), controls with their tests (5.9 MB; about 3,800 of each), issues (5.3 MB; about 4,300), access (5.2 MB; about 4,400
   grants and requests). The estimates assume the size grows in proportion to the records, as it did between the two runs.
4. Routes that stay small because they already send a bounded page or figures: actionable, overview, auditlog, assistant (the newest 300 runs),
   api (the newest 200 events), people (grants grouped per person), policies and me (tens of policies).

These numbers are what the screens would receive if the store's list returned everything. Today a list stops at the oldest 5,000 records of a
kind (`WS_LIST_LIMIT`; a cut list is now logged as `ws.list.capped`), so the 5,000 column is also the most a route can send today.

## Paging phase 2: one page of a list

`GET /api/ws/query/<dataset>` (`front-end/src/server/ws/query.ts`) answers one page of a list (50 rows by default, 100 at most: owner
decision 2 of phase 2) with its totals, tab counts and KPIs, so its size does not grow with the company. The same harness measures one page
for a company admin with 5,000 records of the dataset's kind (the same synthetic shapes as above) and fails when the default page is over
**256 KB** or the largest over 512 KB. No screen reads its list this way yet (phase 3 switches them).

Run of 2026-12-03:

| Route | Kind (5,000 records) | Default page (50 rows) | Largest page (100 rows) |
|---|---|---:|---:|
| `GET ws/query/issues` | issue | 54.1 KB | 108.0 KB |
| `GET ws/query/evidence` | evidence | 88.4 KB | 177.0 KB |
| `GET ws/query/risks` | risk | 83.8 KB | 167.0 KB |
| `GET ws/query/access` | grant | 16.3 KB | 32.4 KB |

Against Postgres (`front-end/tests/db/paging2.test.ts`, 50,000 issues of about 1.5 KB each in one company, with 2,000 in another and 85,000
other records in the table): the default page of the dataset query is 78 KB and the largest 156 KB, and the query (a page and every count,
in one read-only snapshot) answers under the 300 ms p95 budget, as the test checks on each run (run of 2026-12-03 on a shared four-core
machine running other test suites: p95 250 ms, slowest 292 ms; most of it is one pass over the company's records of the kind for the counts).

## Paging phase 2b: export files

A table export of the four lists read a page at a time reads every row of the table's view from the database
(`front-end/src/server/ws/query.ts` `queryAll`), so its file grows with the view, not with a list limit. Owner decision 1 of phase 2 bounds
it: at most **25,000 rows** and **4 MB** a file (`EXPORT_MAX_ROWS`, `EXPORT_MAX_BYTES` in `front-end/src/lib/exportPolicy.ts`), under
Vercel's 4.5 MB response limit above. More is refused with the reason and audited (`data.export.refused`), never cut short; the person
narrows the view with the table's tabs, filters or search. The same harness measures the file each export makes of 5,000 records (the
synthetic shapes above) as CSV and as JSON (`PAYLOAD_REPORT=1`), and fails if a CSV of 5,000 records is over the file limit or any file
misses a row.

Run of 2026-12-03:

| Export | Kind | CSV, 5,000 rows | JSON, 5,000 rows | CSV rows in 4 MB | JSON rows in 4 MB |
|---|---|---:|---:|---:|---:|
| `issues` | issue | 0.69 MB | 1.41 MB | 29,087 | 14,161 |
| `evidence` | evidence | 0.56 MB | 1.32 MB | 35,520 | 15,138 |
| `risks` | risk | 1.09 MB | 3.32 MB | 18,267 | 6,030 |
| `access` | grant | 0.42 MB | 0.87 MB | 47,618 | 22,910 |

So with these shapes the row limit applies first to a CSV of issues, evidence and the account inventory, and the byte limit first to a CSV of
risks (about 18,000 rows: the register has 25 columns) and to every JSON file. Against Postgres (`front-end/tests/db/paging2.test.ts`), the
export's read of the 16,500 open issues among the 50,000 of about 1.5 KB each runs in one read-only snapshot, 1,000 rows a statement, in
1.4 s (run of 2026-12-03 on the shared four-core machine with a load average of about 10).
