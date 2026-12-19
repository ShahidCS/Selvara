-- Company Owner, its deputy, and platform-assisted approval of people decisions (docs/architecture/DECISIONS.md, "Role journeys review",
-- owner decisions 3 to 5 of 2026-12-18). Run after 0033, in each project (staging first), BEFORE deploying the code that needs schema 34 (the
-- server refuses an older database: SCHEMA_OUTDATED). Safe to run more than once, and while the previous release is live: that release never
-- reads the new column, and the triggers only keep it consistent.
--
--   - memberships.designation: 'owner' (the Company Owner, exactly one per company that has an active admin) or 'deputy' (at most one). Only
--     an active company admin holds one. Every Company Admin right still applies to both: the designation adds, it never replaces.
--   - Succession, in the database so every path keeps it (role change, offboarding, erasure, platform functions): a designated member who stops
--     being an active admin loses the designation; a company left with an active admin but no owner gets one at once, the deputy first, else the
--     longest-serving active admin. Each is written to the company's audit log ('company.owner.designated' or 'company.owner.succeeded').
--   - A deliberate change of designation (appointing the deputy, an approved transfer) runs with app.designating set for its transaction, so
--     the succession trigger does not step in between its two updates.
--   - Platform-assisted approval: while a company has no eligible second approver, its privileged people decisions (team-invite, team-role,
--     team-owner) are filed with approver_roles {platform}. No company member can vote on them (the server's rule and the vote guard: no
--     membership holds the role 'platform'). An elevated platform super admin decides them through platform_assist_decide, which checks again,
--     under a lock, that the company still has no eligible approver, and applies the change in the same transaction. The platform reads the
--     request only (company, kind, title, requester, the payload's email, role and name): never workspace data.

insert into public.schema_version (version, name, applied_ms) values (34, '0034_company_owner', (extract(epoch from now()) * 1000)::bigint)
on conflict (version) do nothing;

-- ---------------------------------------------------------------------------------------------------------------------------------------
-- The designation.
-- ---------------------------------------------------------------------------------------------------------------------------------------
alter table public.memberships add column if not exists designation text;
alter table public.memberships drop constraint if exists memberships_designation_check;
alter table public.memberships add constraint memberships_designation_check
  check (designation is null or (designation in ('owner', 'deputy') and role = 'admin' and status = 'Active'));
create unique index if not exists memberships_one_owner on public.memberships (tenant_id) where designation = 'owner';
create unique index if not exists memberships_one_deputy on public.memberships (tenant_id) where designation = 'deputy';

-- Before a row changes: a member who stops being an active admin loses their designation (the check above would refuse the change otherwise).
create or replace function public.membership_designation_clear() returns trigger language plpgsql as $$
begin
  if new.designation is not null and (new.role <> 'admin' or new.status <> 'Active') then new.designation := null; end if;
  return new;
end $$;
drop trigger if exists membership_designation_clear on public.memberships;
create trigger membership_designation_clear before insert or update on public.memberships for each row execute function public.membership_designation_clear();

-- After a row changes: a company with an active admin and no owner gets one (deputy first, then the longest-serving active admin).
create or replace function public.membership_owner_ensure() returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
declare s uuid; was_deputy boolean; who text; prev text; lost boolean;
begin
  if pg_trigger_depth() > 1 or coalesce(current_setting('app.designating', true), '') = 'on' then return null; end if;
  if exists (select 1 from public.memberships m where m.tenant_id = new.tenant_id and m.designation = 'owner') then return null; end if;
  select m.user_id, coalesce(m.designation = 'deputy', false) into s, was_deputy from public.memberships m
    where m.tenant_id = new.tenant_id and m.role = 'admin' and m.status = 'Active'
    order by coalesce(m.designation = 'deputy', false) desc, m.created_ms, m.user_id limit 1;
  if s is null then return null; end if;
  update public.memberships set designation = 'owner' where tenant_id = new.tenant_id and user_id = s;
  -- Succession is audited; a company's first owner (its first admin, or the backfill below) is not: that is how the company began.
  lost := tg_op = 'UPDATE' and old.designation = 'owner';
  if not lost then return null; end if;
  select person into who from public.profiles where id = s;
  select person into prev from public.profiles where id = old.user_id;
  insert into public.audit_log (at_ms, actor, action, target, cat, space, ip, tenant_id)
  values (public.app_now_ms(), 'System', 'company.owner.succeeded',
    coalesce(who, 'A company admin') || ' became Company Owner (' || coalesce(prev, 'the previous owner') || ' left the role; '
      || case when was_deputy then 'the deputy succeeded)' else 'no deputy: the longest-serving admin succeeded)' end,
    'Access', 'ws', 'database', new.tenant_id);
  return null;
end $$;
revoke all on function public.membership_owner_ensure() from public, anon, authenticated, service_role;
drop trigger if exists membership_owner_ensure on public.memberships;
create trigger membership_owner_ensure after insert or update on public.memberships for each row execute function public.membership_owner_ensure();

-- Every company that has an active admin gets its Company Owner now: the longest-serving active admin (not audited: the first owner).
do $$
declare t record;
begin
  for t in select distinct m.tenant_id from public.memberships m where m.role = 'admin' and m.status = 'Active'
    and not exists (select 1 from public.memberships o where o.tenant_id = m.tenant_id and o.designation = 'owner')
  loop
    update public.memberships set decided_ms = decided_ms
      where tenant_id = t.tenant_id and user_id = (select user_id from public.memberships where tenant_id = t.tenant_id and role = 'admin' and status = 'Active' order by created_ms, user_id limit 1);
  end loop;
end $$;

-- ---------------------------------------------------------------------------------------------------------------------------------------
-- Platform-assisted approval.
-- ---------------------------------------------------------------------------------------------------------------------------------------
-- The pending, unexpired requests filed for the platform to decide, oldest first: platform super admins only.
create or replace function public.platform_assist_requests()
returns table (id uuid, tenant_id uuid, ref text, company text, kind text, title text, requested_by uuid, requester text, created_ms bigint, expires_ms bigint, payload jsonb)
language plpgsql stable security definer set search_path = public, pg_temp as $$
begin
  if public.app_platform_role() is distinct from 'super' then raise exception 'platform super admins only' using errcode = '42501'; end if;
  return query
    select a.id, a.tenant_id, t.ref, t.name, a.kind, a.title, a.requested_by, coalesce(p.person, ''), a.created_ms, a.expires_ms,
      jsonb_strip_nulls(jsonb_build_object('email', a.payload ->> 'email', 'role', a.payload ->> 'role', 'name', a.payload ->> 'name',
        'from', a.payload ->> 'from', 'to', a.payload ->> 'to', 'toName', a.payload ->> 'toName'))
    from public.approvals a join public.tenants t on t.id = a.tenant_id left join public.profiles p on p.id = a.requested_by
    where a.domain = 'ws' and a.status = 'Pending' and a.expires_ms > public.app_now_ms() and a.approver_roles = array['platform']::text[]
      and a.kind in ('team-invite', 'team-role', 'team-owner')
    order by a.created_ms, a.id limit 200;
end $$;

-- Decides one. Answers 'ok' (decided and applied), or why nothing changed: 'not-found', 'expired', 'has-approver' (the company can decide it
-- now: it should be withdrawn and asked again), 'conflict' (the change can no longer be made; reject it). A rejection also answers 'ok'.
create or replace function public.platform_assist_decide(approval uuid, approve boolean, reason text)
returns text language plpgsql security definer set search_path = public, pg_temp as $$
declare a record; ms bigint := public.app_now_ms(); eligible integer; e text; r text; uid uuid; f text; t text; cur text; tgt text;
begin
  if not public.app_elevated_super() then raise exception 'an elevated platform super admin is required' using errcode = '42501'; end if;
  if length(btrim(coalesce(reason, ''))) < 10 then raise exception 'a reason of at least 10 characters is required' using errcode = '22023'; end if;
  select x.* into a from public.approvals x where x.id = approval and x.domain = 'ws' and x.approver_roles = array['platform']::text[]
    and x.kind in ('team-invite', 'team-role', 'team-owner') for update;
  if not found or a.status <> 'Pending' then return 'not-found'; end if;
  if a.expires_ms <= ms then
    update public.approvals set status = 'Expired' where id = a.id;
    insert into public.audit_log (at_ms, actor, action, target, cat, space, ip, tenant_id)
    values (ms, 'System', 'approval.' || a.kind || '.expired', a.title || ' (' || a.id || ')', 'Access', 'ws', 'database', a.tenant_id);
    return 'expired';
  end if;
  -- the company's admins, locked, so a second admin joining now cannot race the platform's decision
  perform 1 from public.memberships m where m.tenant_id = a.tenant_id and m.role = 'admin' and m.status = 'Active' order by m.user_id for update;
  select count(*) into eligible from public.memberships m where m.tenant_id = a.tenant_id and m.role = 'admin' and m.status = 'Active'
    and m.user_id <> a.requested_by and not (m.user_id = any (a.forbid));
  if eligible > 0 then return 'has-approver'; end if;
  if not approve then
    update public.approvals set status = 'Rejected', decided_reason = btrim(reason) where id = a.id;
    insert into public.audit_log (at_ms, actor, action, target, cat, space, ip, tenant_id)
    values (ms, 'Platform', 'approval.' || a.kind || '.rejected', a.title || ' (' || a.id || '); platform-assisted; reason: ' || btrim(reason), 'Access', 'ws', 'database', a.tenant_id);
    return 'ok';
  end if;
  if a.kind = 'team-invite' then
    e := lower(btrim(a.payload ->> 'email')); r := a.payload ->> 'role';
    if e is null or r is null then return 'conflict'; end if;
    if exists (select 1 from public.memberships m join public.profiles p on p.id = m.user_id where m.tenant_id = a.tenant_id and p.email = e and m.status = 'Active') then return 'conflict'; end if;
    if exists (select 1 from public.platform_staff s join public.profiles p on p.id = s.user_id where p.email = e) then return 'conflict'; end if;
    update public.invitations set status = 'Expired' where tenant_id = a.tenant_id and email = e and status = 'Pending' and expires_ms <= ms;
    if exists (select 1 from public.invitations i where i.tenant_id = a.tenant_id and i.email = e and i.status = 'Pending') then return 'conflict'; end if;
    insert into public.invitations (tenant_id, email, role, invited_by, approval_id, created_ms, expires_ms) values (a.tenant_id, e, r, a.requested_by, a.id, ms, ms + 72 * 3600000);
    tgt := 'member.invited'; t := e || ' (' || r || ')';
  elsif a.kind = 'team-role' then
    uid := (a.payload ->> 'userId')::uuid; f := a.payload ->> 'from'; t := a.payload ->> 'to';
    select role into cur from public.memberships where tenant_id = a.tenant_id and user_id = uid and status = 'Active';
    if cur is distinct from f then return 'conflict'; end if;
    if f = 'admin' and t <> 'admin' and (select count(*) from public.memberships where tenant_id = a.tenant_id and role = 'admin' and status = 'Active') <= 1 then return 'conflict'; end if;
    update public.memberships set role = t where tenant_id = a.tenant_id and user_id = uid and status = 'Active' and role = f;
    tgt := 'member.role.changed'; t := coalesce(a.payload ->> 'name', '') || ': ' || f || ' → ' || t;
  else -- team-owner: the Company Owner role moves to another active admin
    uid := (a.payload ->> 'to')::uuid;
    if not exists (select 1 from public.memberships where tenant_id = a.tenant_id and user_id = a.requested_by and designation = 'owner') then return 'conflict'; end if;
    if not exists (select 1 from public.memberships where tenant_id = a.tenant_id and user_id = uid and role = 'admin' and status = 'Active') then return 'conflict'; end if;
    perform set_config('app.designating', 'on', true);
    update public.memberships set designation = null where tenant_id = a.tenant_id and user_id = a.requested_by;
    update public.memberships set designation = 'owner' where tenant_id = a.tenant_id and user_id = uid;
    perform set_config('app.designating', '', true);
    tgt := 'company.owner.transferred'; t := coalesce(a.payload ->> 'fromName', '') || ' → ' || coalesce(a.payload ->> 'toName', '');
  end if;
  insert into public.approval_votes (approval_id, by_user, at_ms, reason) values (a.id, public.app_user(), ms, btrim(reason));
  update public.approvals set status = 'Approved', decided_reason = btrim(reason) where id = a.id;
  insert into public.audit_log (at_ms, actor, action, target, cat, space, ip, tenant_id)
  values (ms, 'Platform', 'approval.' || a.kind || '.approved', a.title || ' (' || a.id || '); platform-assisted; reason: ' || btrim(reason), 'Access', 'ws', 'database', a.tenant_id),
         (ms, 'Platform', tgt, t || '; requested by the company, approved by Selvara platform staff (platform-assisted)', 'Access', 'ws', 'database', a.tenant_id);
  return 'ok';
end $$;

revoke all on function public.platform_assist_requests(), public.platform_assist_decide(uuid, boolean, text) from public, anon, authenticated, service_role;
grant execute on function public.platform_assist_requests(), public.platform_assist_decide(uuid, boolean, text) to selvara_app;

notify pgrst, 'reload schema';
