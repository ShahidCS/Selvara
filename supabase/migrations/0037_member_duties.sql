-- Duties: the split role model (DECISIONS.md "Role journeys review" item 2; ROLE_JOURNEYS_REVIEW.md sections 9 and 13.3; schema version 37).
--
--   * memberships.duties: the extra duties a company admin added to a member (Compliance Lead, Control Tester, Risk Committee member,
--     Internal Auditor, ...). The stored role stays and is now a preset: the duties it gives are computed in src/lib/duties.ts from the role
--     and the company's plan tier (0035 governance_platform.tier), which also refuses a toxic combination on the Regulated tier. Written by
--     the server through the application role (row level security: the session's company); adding Compliance Lead, Risk Committee member or
--     Internal Auditor waits for a second company admin (the approvals engine, kind team-duty).
--   * A member who leaves, or whose role can hold no duties (External Auditor, Vendor Contact, Trust Center visitor, Billing admin), loses
--     their extra duties in the same change (trigger membership_duties_clear): a later change back never brings them back unasked.
--
-- Safe to run twice.

insert into public.schema_version (version, name, applied_ms) values (37, '0037_member_duties', (extract(epoch from now()) * 1000)::bigint)
on conflict (version) do nothing;

alter table public.memberships add column if not exists duties text[] not null default '{}';
alter table public.memberships drop constraint if exists memberships_duties_check;
alter table public.memberships add constraint memberships_duties_check check (
  cardinality(duties) <= 11 and duties <@ array['compliance_lead', 'control_owner', 'control_tester', 'policy_owner', 'risk_owner', 'risk_manager',
    'risk_committee', 'access_approver', 'internal_auditor', 'privacy_officer']::text[]);

create or replace function public.membership_duties_clear() returns trigger
language plpgsql set search_path = public, pg_temp as $$
begin
  if new.status <> 'Active' or new.role not in ('admin', 'owner', 'analyst', 'employee') then new.duties := '{}'; end if;
  return new;
end $$;
drop trigger if exists membership_duties_clear on public.memberships;
create trigger membership_duties_clear before insert or update on public.memberships for each row execute function public.membership_duties_clear();
