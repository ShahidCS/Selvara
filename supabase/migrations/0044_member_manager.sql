-- A member's manager (gap G4: escalation of overdue work, ROLE_JOURNEYS_REVIEW section 13.4 job 1; schema version 44). Run after 0043, in
-- each project (staging first), BEFORE deploying the code that needs schema 44 (the server refuses an older database: SCHEMA_OUTDATED). Safe
-- to run more than once, and while the previous release is live: it adds one nullable column that release never reads.
--
--   * memberships.manager: the user id of another member of the same company, set by a company admin (Team & Rules › Members; audited
--     member.manager.set or member.manager.cleared). Never the member themselves (the check below). The server refuses a manager who is not an
--     active member, an External Auditor or vendor contact, and a chain that comes back to the member.
--   * No foreign key: a manager who leaves keeps the column until an admin changes it, and every reader treats a manager who is not an active
--     member as none (the escalation then goes to the company admins, as before this migration).
--
-- Who may do what (unchanged): memberships are written by the server's role under row level security (0003).

insert into public.schema_version (version, name, applied_ms) values (44, '0044_member_manager', (extract(epoch from now()) * 1000)::bigint)
on conflict (version) do nothing;

alter table public.memberships add column if not exists manager uuid;
alter table public.memberships drop constraint if exists memberships_manager_check;
alter table public.memberships add constraint memberships_manager_check check (manager is null or manager <> user_id);

notify pgrst, 'reload schema';
