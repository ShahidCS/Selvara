-- Account erasure: the database checks the four-eyes approval itself (GAP-088, docs/rbac-gap-report.md). Run after 0017, in each project
-- (staging first). Safe to run more than once.
--
-- Until now erase_person checked only that the caller is an elevated platform super admin and that the person may be erased; the approval
-- by a second super admin and the 14 days that follow it were enforced by the server alone (src/server/erasure.ts). As the retention purge
-- already does (0017 retention_deletion_block), the database now refuses unless:
--   - an erasure is scheduled for the person (platform record 'account-erasure', status Scheduled, not cancelled);
--   - the request it names (kind 'platform-account-erase', platform domain) is Approved, is about this person, and carries a vote by a
--     super admin other than the one who asked;
--   - that vote is at least 14 days old.
-- The checks live in erase_person_block (returns why not, or null); erase_person calls it first. The erasure itself is unchanged: the
-- body of 0015 is kept as erase_person_unchecked, which the application role can no longer call.

insert into public.schema_version (version, name, applied_ms) values (18, '0018_erasure_four_eyes', (extract(epoch from now()) * 1000)::bigint)
on conflict (version) do nothing;

-- Why this person cannot be erased now under the four-eyes rule, or null.
create or replace function public.erase_person_block(subject_id uuid, now_ms bigint) returns text
language plpgsql stable security definer set search_path = public, pg_temp as $$
declare rec jsonb; a record; approved_ms bigint;
begin
  select data into rec from public.platform_records where kind = 'account-erasure' and id = subject_id::text and deleted_ms is null;
  if rec is null or rec ->> 'status' is distinct from 'Scheduled' then return 'no erasure is scheduled for this person'; end if;
  select * into a from public.approvals
    where id::text = rec ->> 'approvalId' and kind = 'platform-account-erase' and domain = 'admin' and tenant_id is null and status = 'Approved';
  if not found then return 'the scheduled erasure has no approved request'; end if;
  if a.payload ->> 'userId' is distinct from subject_id::text then return 'the approved request is about someone else'; end if;
  select min(v.at_ms) into approved_ms from public.approval_votes v where v.approval_id = a.id and v.by_user <> a.requested_by;
  if approved_ms is null then return 'the request was not approved by a second super admin'; end if;
  if approved_ms > now_ms - 14::bigint * 86400000 then return 'the 14 days after the approval have not passed'; end if;
  return null;
end $$;

-- Keep the erasure of 0015 under another name (once), and put the checked entry point in its place.
do $$
begin
  if to_regprocedure('public.erase_person_unchecked(uuid, text)') is null then
    alter function public.erase_person(uuid, text) rename to erase_person_unchecked;
  end if;
end $$;

create or replace function public.erase_person(subject_id uuid, pseudonym text) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare blocked text;
begin
  if not public.app_elevated_super() then raise exception 'an elevated platform super admin is required' using errcode = '42501'; end if;
  blocked := public.erase_person_block(subject_id, public.app_now_ms());
  if blocked is not null then raise exception 'erasure refused: %', blocked using errcode = '42501'; end if;
  return public.erase_person_unchecked(subject_id, pseudonym);
end $$;

revoke all on function public.erase_person_unchecked(uuid, text), public.erase_person_block(uuid, bigint), public.erase_person(uuid, text)
  from public, anon, authenticated, service_role;
revoke all on function public.erase_person_unchecked(uuid, text) from selvara_app; -- the rename kept 0015's grant: only the checked entry point
grant execute on function public.erase_person(uuid, text) to selvara_app;

notify pgrst, 'reload schema';
