-- Outside access expiry, phase 3a (DECISIONS.md "Role journeys review" item 5; ROLE_JOURNEYS_REVIEW.md sections 13.4 and 13.5; schema version 38).
--
--   * memberships.last_active_ms: when the member last signed in or opened the app (GET auth/session, at most once an hour). The scheduler
--     (job 17) flags a member inactive for the company's member.dormantDays to its admins. Existing active members start counting from this
--     migration, so nobody is flagged for the time before it was recorded.
--   * Everything else in phase 3a lives in workspace records (ws_records, 0008) and the governance settings (0035): the end of a Trust Center
--     grant, of a privileged access grant and of a vendor link, and the stamps that make each warning go once.
--   * An External Auditor's membership that runs out (job 18) is ended by the system with decided_by null, through the application role
--     (row level security: the job's company); the server never ends an admin's membership this way.
--
-- Safe to run twice.

insert into public.schema_version (version, name, applied_ms) values (38, '0038_outside_access', (extract(epoch from now()) * 1000)::bigint)
on conflict (version) do nothing;

alter table public.memberships add column if not exists last_active_ms bigint;
update public.memberships set last_active_ms = (extract(epoch from now()) * 1000)::bigint where status = 'Active' and last_active_ms is null;
