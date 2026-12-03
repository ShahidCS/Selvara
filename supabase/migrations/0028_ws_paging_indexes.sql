-- Paging phase 2: indexes for the workspace records' pages, counts and filters (server/ws/store.ts `page`, `countBy`, `find`, `count`,
-- `scan`; the dataset query layer server/ws/query.ts). Run after 0027, in each project (staging first), BEFORE deploying the code that needs
-- schema 28. Safe to run more than once (every statement is "if not exists" or "on conflict do nothing") and while the previous release is
-- live (it adds indexes only: no table, column, constraint, function or policy changes, and nothing the previous release reads differently).
--
-- Every index is partial (records that are not removed: `deleted_ms is null`, as every read filters) and starts with the company and the kind,
-- as every read does (row level security binds the company too, 0008). Each expression is exactly the one the reviewed field registry
-- (server/ws/fields.ts) sends, or the planner would not use it:
--   - ws_records_page: the paging order, `order by w.created_ms, w.id collate "C"` (ids compared by code point, as the in-memory stand-in
--     does), read either way (a backward scan serves newest first), with the keyset `(w.created_ms, w.id collate "C") > ($4, $5)`.
--   - ws_records_status, ws_records_owner, ws_records_user: `(w.data ->> 'status')`, `(w.data ->> 'ownerId')` and `(w.data ->> 'userId')`
--     (the tabs and KPIs; "only mine" and an owner's work; a person's grants and requests), followed by the paging order, so one tab or one
--     person's records come in page order without a sort.
--
-- Row level security limits what the last three do for the app's own role (selvara_app). Postgres checks a policy before any condition whose
-- function is not "leakproof", and jsonb's ->> is not, so for that role `(w.data ->> 'status') = $n` is never an index condition: the company's
-- records of the kind are read through the company-and-kind indexes and filtered (or, for a count over most of the table, by one sequential
-- read), and a page reads the paging index in order and stops at its end.
-- Reads that row level security does not apply to (the table owner, maintenance, support tooling) use them as written; tests/db/paging2.test.ts
-- checks both. Making them serve the app too needs either stored columns for these fields (a table rewrite) or leakproof wrappers (a
-- superuser), an owner decision recorded for phase 3 (docs/architecture/DECISIONS.md).
--
-- Owner decision 4 of phase 2: the indexes are built inside this migration. CREATE INDEX blocks writes to ws_records (reads continue) while it
-- builds, a few seconds for a company table of a few hundred thousand records. To avoid even that on a large database, run each CREATE INDEX
-- below by hand first, outside a transaction, as CREATE INDEX CONCURRENTLY IF NOT EXISTS with the same name and definition (one statement at a
-- time; check afterwards that none is left INVALID: select indexrelid::regclass from pg_index where not indisvalid), then run this file: its
-- statements then find the indexes there and do nothing.

insert into public.schema_version (version, name, applied_ms) values (28, '0028_ws_paging_indexes', (extract(epoch from now()) * 1000)::bigint)
on conflict (version) do nothing;

create index if not exists ws_records_page on public.ws_records (tenant_id, kind, created_ms, id collate "C") where deleted_ms is null;
create index if not exists ws_records_status on public.ws_records (tenant_id, kind, (data ->> 'status'), created_ms, id collate "C") where deleted_ms is null;
create index if not exists ws_records_owner on public.ws_records (tenant_id, kind, (data ->> 'ownerId'), created_ms, id collate "C") where deleted_ms is null;
create index if not exists ws_records_user on public.ws_records (tenant_id, kind, (data ->> 'userId'), created_ms, id collate "C") where deleted_ms is null;

-- statistics for the new expressions, so the planner sees how selective a status or a person is
analyze public.ws_records;

notify pgrst, 'reload schema';
