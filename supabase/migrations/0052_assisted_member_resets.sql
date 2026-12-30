-- The MFA reset or password recovery of an ordinary member, decided by Selvara platform staff while nobody else in the company could approve
-- it (owner decision 2026-12-30; SOD_MATRIX sections 4 and 23; schema version 52). Run after 0051, in each project (staging first), BEFORE
-- deploying the code that needs schema 52 (the server refuses an older database: SCHEMA_OUTDATED). Safe to run more than once, and while the
-- previous release is live: it adds two functions, changes no table, no row and no function that release uses, and that release neither files
-- nor lists such a request.
--
-- Why the database is needed: a company's requests are readable and decided by its own members only (row level security), and the functions
-- that let platform staff decide one for a company (0034, 0043, 0050) take people decisions of Team & Rules only.
--
--   * platform_reset_requests(): the waiting requests of these two kinds that were sent to Selvara, for platform super admins. The request
--     only: company, requester, the person, the reason, the identity checks, the notes and the ticket; never another workspace record. `own`:
--     the reader asked for it, is the person, or belongs to that company, so they cannot decide it.
--   * platform_reset_decide(): an elevated super admin decides one, with a reason, in one transaction with both entries of the company's log
--     (by "Platform", "Selvara platform staff"). The server applies the reset in the same transaction and writes the platform's entry.
--     Refused while the company has an active admin or owner other than the requester and the person (`has-approver`), for somebody who belongs
--     to the company (`own`), and, when approving, unless the person is still an active member with neither role, in no other company, and the
--     requester still an active admin of the company (`conflict`).

insert into public.schema_version (version, name, applied_ms) values (52, '0052_assisted_member_resets', (extract(epoch from now()) * 1000)::bigint)
on conflict (version) do nothing;

create or replace function public.platform_reset_requests()
returns table (id uuid, tenant_id uuid, ref text, company text, kind text, title text, requested_by uuid, requester text, created_ms bigint, expires_ms bigint, payload jsonb, own boolean)
language plpgsql stable security definer set search_path = public, pg_temp as $$
begin
  if public.app_platform_role() is distinct from 'super' then raise exception 'platform super admins only' using errcode = '42501'; end if;
  return query
    select a.id, a.tenant_id, t.ref, t.name, a.kind, a.title, a.requested_by, coalesce(p.person, ''), a.created_ms, a.expires_ms,
      jsonb_strip_nulls(jsonb_build_object('person', a.payload -> 'person', 'personId', a.payload -> 'personId', 'reason', a.payload -> 'reason',
        'reasonText', a.payload -> 'reasonText', 'ticket', a.payload -> 'ticket', 'checks', a.payload -> 'checks')),
      a.requested_by = public.app_user() or public.app_user() = any (a.forbid) or exists (select 1 from public.memberships m
        where m.tenant_id = a.tenant_id and m.user_id = public.app_user() and m.status in ('Active', 'Suspended'))
    from public.approvals a join public.tenants t on t.id = a.tenant_id left join public.profiles p on p.id = a.requested_by
    where a.domain = 'ws' and a.status = 'Pending' and a.expires_ms > public.app_now_ms() and a.approver_roles = array['platform']::text[]
      and a.kind in ('mfa-reset-member', 'password-recovery-member')
    order by a.created_ms, a.id limit 200;
end $$;

create or replace function public.platform_reset_decide(approval uuid, approve boolean, reason text)
returns text language plpgsql security definer set search_path = public, pg_temp as $$
declare a record; ms bigint := public.app_now_ms(); eligible integer; uid uuid; verb text; done text;
begin
  if not public.app_elevated_super() then raise exception 'an elevated platform super admin is required' using errcode = '42501'; end if;
  if length(btrim(coalesce(reason, ''))) < 10 then raise exception 'a reason of at least 10 characters is required' using errcode = '22023'; end if;
  select x.* into a from public.approvals x where x.id = approval and x.domain = 'ws' and x.approver_roles = array['platform']::text[]
    and x.kind in ('mfa-reset-member', 'password-recovery-member') for update;
  if not found or a.status <> 'Pending' then return 'not-found'; end if;
  verb := case a.kind when 'mfa-reset-member' then 'person.mfa.reset' else 'person.password.recovery' end; uid := (a.payload ->> 'personId')::uuid;
  if a.expires_ms <= ms then
    update public.approvals set status = 'Expired' where id = a.id;
    insert into public.audit_log (at_ms, actor, action, target, cat, space, ip, tenant_id)
    values (ms, 'System', 'approval.' || a.kind || '.expired', a.title || ' (' || a.id || ')', 'Approval', 'ws', 'database', a.tenant_id),
           (ms, 'System', verb || '.expired', coalesce(a.payload ->> 'person', ''), 'Access', 'ws', 'database', a.tenant_id);
    return 'expired';
  end if;
  if a.requested_by = public.app_user() or uid = public.app_user() or public.app_user() = any (a.forbid) or exists (select 1 from public.memberships m
      where m.tenant_id = a.tenant_id and m.user_id = public.app_user() and m.status in ('Active', 'Suspended')) then return 'own'; end if;
  -- everyone in the company who may approve one, the requester and the person, locked, so a change of their role or access waits for this
  -- decision (no key update: the server writes the person's notice on another connection meanwhile)
  perform 1 from public.memberships m where m.tenant_id = a.tenant_id and m.status = 'Active' and (m.role in ('admin', 'owner') or m.user_id in (uid, a.requested_by))
    order by m.user_id for no key update;
  select count(*) into eligible from public.memberships m where m.tenant_id = a.tenant_id and m.role in ('admin', 'owner') and m.status = 'Active'
    and m.user_id <> a.requested_by and m.user_id <> uid and not (m.user_id = any (a.forbid));
  if eligible > 0 then return 'has-approver'; end if;
  if not approve then
    update public.approvals set status = 'Rejected', decided_reason = btrim(reason) where id = a.id;
    insert into public.audit_log (at_ms, actor, action, target, cat, space, ip, tenant_id)
    values (ms, 'Platform', 'approval.' || a.kind || '.rejected', a.title || ' (' || a.id || '); by Selvara platform staff (platform-assisted); reason: ' || btrim(reason), 'Approval', 'ws', 'database', a.tenant_id),
           (ms, 'Platform', verb || '.rejected', coalesce(a.payload ->> 'person', '') || '; reason: ' || btrim(reason), 'Access', 'ws', 'database', a.tenant_id);
    return 'ok';
  end if;
  if not exists (select 1 from public.memberships m where m.tenant_id = a.tenant_id and m.user_id = uid and m.status = 'Active' and m.role not in ('admin', 'owner'))
    or not exists (select 1 from public.memberships m where m.tenant_id = a.tenant_id and m.user_id = a.requested_by and m.status = 'Active' and m.role = 'admin')
    or exists (select 1 from public.memberships m join public.tenants t on t.id = m.tenant_id
      where m.user_id = uid and m.tenant_id <> a.tenant_id and m.status in ('Active', 'Suspended') and t.status <> 'Closed') then return 'conflict'; end if;
  insert into public.approval_votes (approval_id, by_user, at_ms, reason) values (a.id, public.app_user(), ms, btrim(reason));
  update public.approvals set status = 'Approved', decided_reason = btrim(reason) where id = a.id;
  done := case a.kind when 'mfa-reset-member' then 'effects applied: sessions revoked, factors removed, user notified, re-enrolment forced, recovery codes invalidated'
    else 'a single-use link goes to the person''s own email address' end;
  insert into public.audit_log (at_ms, actor, action, target, cat, space, ip, tenant_id)
  values (ms, 'Platform', 'approval.' || a.kind || '.approved', a.title || ' (' || a.id || '); by Selvara platform staff (platform-assisted); reason: ' || btrim(reason), 'Approval', 'ws', 'database', a.tenant_id),
         (ms, 'Platform', verb, coalesce(a.payload ->> 'person', '') || '; approved by Selvara platform staff (platform-assisted); reason: ' || coalesce(a.payload ->> 'reason', '')
           || '; ticket ' || coalesce(a.payload ->> 'ticket', '') || '; ' || done, 'Access', 'ws', 'database', a.tenant_id);
  return 'ok';
end $$;

revoke all on function public.platform_reset_requests(), public.platform_reset_decide(uuid, boolean, text) from public, anon, authenticated, service_role;
grant execute on function public.platform_reset_requests(), public.platform_reset_decide(uuid, boolean, text) to selvara_app;

notify pgrst, 'reload schema';
