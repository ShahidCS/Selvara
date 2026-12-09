# ADR-005: Hosting and jobs: Vercel API plus Supabase-native scheduling and queues plus one scanning container

| | |
|---|---|
| Status | **Accepted** (owner, 2026-11-24, OD-19). Amended (rev P5c); owner re-acceptance pending (RA3-02). |
| Date | 2026-11-23; amended 2026-12-09 (rev P5c: product status of Queues and Cron; region pins for Vercel and Supabase) |
| Owners | 2A / 2H |
| Related | Spine v2 S1, S8; ADR-010; ADR-012 (scanner); A-13; `2H-infrastructure.md` H-1, H-2; R2-03 (rev P3); VC-01, VC-10, VC-13, F7 (function region), OD-28, ADR-020, ADR-022 (rev P5c) |

## Context

Today the API runs as Next.js API routes on Vercel and there are no background jobs (E-10: expiry is checked when a record is read; F1-05). v2 needs durable jobs (S8 list), fair per-tenant scheduling, malware scanning, and privileged fleet operations (migrations, decommission drops). There is no operations team (Q-23), the stack is TypeScript and Node (Q-12), and no general cloud has been chosen (Q-11).

## Options considered

| Option | Description | Pros | Cons |
|---|---|---|---|
| A. Vercel functions for API and worker endpoints; Supabase Queues (pgmq) and `pg_cron` + `pg_net` for scheduling; one managed scanner container; GitHub Actions for privileged fleet jobs | Spine S1 | Keeps today's deploy and attestation pipeline; queues are transactional with business writes (same database); no servers to patch apart from one container; cheap at low scale | Function duration limits (300 s default, up to 800 s on Pro *(verify)*); Queues maturity uncertain *(verify)*; worker invocation depends on `pg_net` reaching Vercel |
| B. Container platform for API and workers (for example a managed container service) | Long-running Node processes | No duration limits; persistent pools; could use session features | Servers, scaling, patching and a second deploy path to attest; more cost at low scale; does not remove the need for the Vercel front end |
| C. Supabase Edge Functions for API and jobs | Deno functions next to the database | Close to the data; integrated scheduling | Rewrite of today's Node API; different runtime and libraries; splits the codebase; per-invocation limits *(verify)* |
| D. External queue SaaS (Redis-based or HTTP queue service) | Jobs outside Postgres | Mature tooling | Not transactional with the business change (needs an outbox anyway); another subprocessor holding job payloads |

## Decision

**Option A**, with:

0. Two Vercel production projects (R2-03): `app` (web, tenant and account API, SCIM, public endpoints, provider hooks and the worker endpoints) and `console` (platform API and Admin Console; the only holder of platform-write credentials) (rev P3).
1. Queues per job type in `ops` (pgmq). Messages carry `tkey`, job type and ids only. Enqueue happens inside the tenant transaction through `ops.emit` (and `ops.emit_usage` for meters), which derive `tkey` from `current_user`; these are the only definer functions tenant roles may execute besides the audit append function (2A A-XT-01) (rev P3).
2. `pg_cron` ticks every minute per queue class; `pg_net` calls `/api/internal/worker/<class>` with an HMAC (secret in Supabase Vault), timestamp and nonce. A Vercel Cron job is a watchdog that triggers the same endpoint if the last tick is older than 3 minutes *(verify Vercel Cron limits)*.
3. The worker reads a batch, schedules round-robin by `tkey` with per-tenant concurrency 1 to 2, reads each tenant's status live from `cp` (never cached or replicated, R2-01), enters each tenant through `router`, and stops at 80% of its time budget; unfinished work is re-queued with a continuation cursor. If `cp` is unreachable the tick is skipped and alerted (rev P3).
4. Visibility timeout and dead-letter queue per job type; poison messages after 5 attempts alert S2.
5. Scanner: one always-on container in `workloads-prod` (ADR-012 chooses the engine), pulling by signed URL, posting signed verdicts.
6. Privileged and long jobs (tenant migrations, decommission drops, large restores) run in GitHub Actions environments with approval (SD-H1).
7. Fallback if Queues proves unsuitable (VC-01): a plain `ops.job` table (and `ops.usage_events`) with `FOR UPDATE SKIP LOCKED`, same API, enqueue still transactional with the business write. If `pg_cron` or `pg_net` is missing, the Vercel Cron watchdog becomes the primary tick (verify its frequency limit), otherwise a GitHub scheduled workflow calls the HMAC worker endpoint; tick granularity may become 1 to 5 minutes (rev P3).
8. Outbound calls made by jobs (webhooks, integrations, AI, email, payment) follow the egress design of 2H H-NW-08: public addresses only, allow-listed provider hosts, no redirects (DA-15) (rev P3).
9. **Product status (rev P5c, VC-01, VC-13; read 2026-12-09).** Supabase Queues (pgmq) is **Public Alpha** and Supabase Cron (`pg_cron`) is **Beta**. The Supabase Enterprise SLA does not cover Beta or Alpha products, so neither is vendor-backed on any plan (ADR-020). Supabase's "no more than 8 concurrent jobs, each under 10 minutes" is a recommendation, not a hard limit; this design adopts it as a limit it imposes on itself. Vercel functions: 300 s default and 800 s maximum on Pro (VC-10, confirmed). Open for the owner (RA3-06): whether V2-R0 builds on Queues, or on the `ops.job` table path of decision 7 behind the same API. Design-authority recommendation: build the job API so that both back ends pass the same tests (V-005-07), start V2-R0 on the `ops.job` path, and switch to Queues only when it leaves Alpha. Until the owner decides, decision 1 stands and decision 7 is kept ready.
10. **Region pins (rev P5c, OD-28, F7).** Vercel functions run in `fra1` (Frankfurt, AWS eu-central-1). `regions: ["fra1"]` is pinned in `front-end/vercel.json` (owner approval 2026-12-08), because new Vercel projects default to `iad1` (US). No function may set its own `regions`: a per-function setting overrides the project pin, so a check fails the build if one appears. Vercel Routing Middleware (the edge middleware file, not the in-handler router middleware of 2I I-4.2.7) runs globally before the cache, not in the function region; it therefore reads no tenant data, holds no secrets and makes no database or KMS call. The Supabase projects (`cp`, cells, `ks`) are created in the specific region `eu-central-1`, never the general "Europe" choice, which may place a project in London or Zurich; the project-creation checklist records the region and a release check reads it.

## Consequences

- One codebase, one attested build for API and worker.
- Jobs are bounded to the function duration; every job type must be chunkable.
- The cell database carries queue load; queue tables are small and vacuumed; monitored in H-8.
- GitHub becomes part of the operational path for privileged jobs (availability dependency accepted; nothing user-facing waits on it).

## Security and privacy implications

- The worker uses the same router and roles as the API; no service role or superuser for tenant data.
- Worker endpoints accept only HMAC-signed calls; replay window 60 s; they are excluded from public routing and rate-limited.
- Job payloads contain no business content, so queue tables, dead letters and logs hold no tenant data beyond ids.
- Privileged credentials (CREATEROLE-equivalent function owner aside, migrator, drop) never reach the Vercel runtime.

## Verification

| ID | Check |
|---|---|
| V-005-01 | Load test: tenants at the CR-1 threshold count (provisional 300) with due reminders, no tenant starves (max wait under 2 ticks), per-tenant concurrency respected (rev P3) |
| V-005-02 | Unsigned or replayed worker call is refused (401) |
| V-005-03 | Static check: queue payload schemas contain no free-text fields |
| V-005-04 | Kill the worker mid-batch: messages reappear after the visibility timeout and complete once (idempotency keys) |
| V-005-05 | Watchdog fires when `pg_cron` is disabled in staging |
| V-005-06 | Expiry sweeps run from jobs, not GET handlers (F1-05 closed) |
| V-005-07 | Job API contract tests (rev P5c): the same suite (enqueue inside the tenant transaction, visibility timeout, dead letter after 5 attempts, round-robin fairness) passes on the `ops.job` table path and, when used, on Queues |
| V-005-08 | Region checks (rev P5c): the build fails if any function sets its own `regions` or if `vercel.json` lacks `fra1`; a release check confirms every Supabase project reports region `eu-central-1`; Routing Middleware code imports no database, KMS or secrets client |

## Revision notes

| Rev | Date | Change | Source |
|---|---|---|---|
| P5c | 2026-12-09 | Decision 9 records Queues Public Alpha and Cron Beta, both outside the Supabase Enterprise SLA, the 8-job and 10-minute recommendations adopted as own limits, and the open owner choice between Queues and `ops.job` for V2-R0 with a recommendation. Decision 10 records the `fra1` pin, the ban on per-function regions, global Routing Middleware and the explicit `eu-central-1` Supabase region. V-005-07 and V-005-08 added. Option A is unchanged; the owner re-accepts the amended text (RA3-02). | VC-01, VC-10, VC-13; F7; OD-28; RA3-02, RA3-06; assumptions-log second and third passes; P5-crosscheck-2026-12-09 Part 1 |
