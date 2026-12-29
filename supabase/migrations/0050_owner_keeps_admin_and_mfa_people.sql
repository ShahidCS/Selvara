-- The Company Owner keeps admin in platform-assisted decisions, and who platform staff may reset the MFA of (SOD_MATRIX sections 4 and 23;
-- schema version 50). Run after 0049, in each project (staging first), BEFORE deploying the code that needs schema 50 (the server refuses an
-- older database: SCHEMA_OUTDATED). Safe to run more than once, and while the previous release is live: it replaces one function with a
-- version that gives the same answers, and adds one; platform_company_admins() (0010) stays for the previous release.
--
--   * platform_assist_decide refuses a role change that would take the admin role from the current Company Owner, whenever it was asked for,
--     and closes the request (Withdrawn, audited); it answers 'conflict'. When it applies a transfer of the Company Owner role it closes the
--     open role and offboarding requests about the new owner. The company's own decisions do the same (server/directory.ts).
--   * platform_mfa_reset_people() lists who platform staff may reset: the active admins and owners, as before, and every active member who
--     belongs to more than one company, once for each company they are active in. An authenticator belongs to the account, so for these people
--     no single company's admins reset it. A membership that can come back counts: active or suspended, in a company that is not closed
--     (a suspended company may be opened again). Names, emails and roles only, for platform staff only.

insert into public.schema_version (version, name, applied_ms) values (50, '0050_owner_keeps_admin_and_mfa_people', (extract(epoch from now()) * 1000)::bigint)
on conflict (version) do nothing;

-- Decides one. Answers 'ok' (decided and applied), or why nothing changed: 'not-found', 'expired', 'has-approver' (the company can decide it
-- now: it should be withdrawn and asked again), 'conflict' (the change can no longer be made; reject it, unless this function closed the
-- request itself: a role change that would take admin from the Company Owner). A rejection also answers 'ok'.
create or replace function public.platform_assist_decide(approval uuid, approve boolean, reason text)
returns text language plpgsql security definer set search_path = public, pg_temp as $$
declare a record; ms bigint := public.app_now_ms(); eligible integer; e text; r text; uid uuid; f text; t text; cur text; tgt text;
  closed constant text := 'closed: the person is now the Company Owner'; gov jsonb; st jsonb; lbl jsonb := '{"all": "Everyone", "domain": "People in the verified domains", "off": "Off"}'::jsonb;
begin
  if not public.app_elevated_super() then raise exception 'an elevated platform super admin is required' using errcode = '42501'; end if;
  if length(btrim(coalesce(reason, ''))) < 10 then raise exception 'a reason of at least 10 characters is required' using errcode = '22023'; end if;
  select x.* into a from public.approvals x where x.id = approval and x.domain = 'ws' and x.approver_roles = array['platform']::text[]
    and (x.kind in ('team-invite', 'team-role', 'team-owner') or (x.kind = 'team-setting' and x.payload ->> 'key' = 'sso.enforce')) for update;
  if not found or a.status <> 'Pending' then return 'not-found'; end if;
  if a.expires_ms <= ms then
    update public.approvals set status = 'Expired' where id = a.id;
    insert into public.audit_log (at_ms, actor, action, target, cat, space, ip, tenant_id)
    values (ms, 'System', 'approval.' || a.kind || '.expired', a.title || ' (' || a.id || ')', 'Access', 'ws', 'database', a.tenant_id);
    return 'expired';
  end if;
  if approve and a.kind = 'team-owner' then -- 0050: the requests closed below, locked before the memberships, as a decision on one of them locks them
    perform 1 from public.approvals x where x.tenant_id = a.tenant_id and x.domain = 'ws' and x.status = 'Pending'
      and ((x.kind = 'team-role' and x.subject_ref = a.payload ->> 'to') or (x.kind = 'offboard' and x.payload ->> 'personId' = a.payload ->> 'to')) order by x.id for update;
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
    -- 0050: the Company Owner keeps the admin role, whenever the request was made: refused, and the request closed (SOD_MATRIX section 23)
    if t <> 'admin' and exists (select 1 from public.memberships where tenant_id = a.tenant_id and user_id = uid and designation = 'owner') then
      update public.approvals set status = 'Withdrawn', decided_reason = closed where id = a.id;
      insert into public.audit_log (at_ms, actor, action, target, cat, space, ip, tenant_id)
      values (ms, 'Platform', 'approval.team-role.withdrawn', a.title || ' (' || a.id || '); ' || closed, 'Access', 'ws', 'database', a.tenant_id);
      return 'conflict';
    end if;
    select role into cur from public.memberships where tenant_id = a.tenant_id and user_id = uid and status = 'Active';
    if cur is distinct from f then return 'conflict'; end if;
    if f = 'admin' and t <> 'admin' and (select count(*) from public.memberships where tenant_id = a.tenant_id and role = 'admin' and status = 'Active') <= 1 then return 'conflict'; end if;
    update public.memberships set role = t where tenant_id = a.tenant_id and user_id = uid and status = 'Active' and role = f;
    tgt := 'member.role.changed'; t := coalesce(a.payload ->> 'name', '') || ': ' || f || ' → ' || t;
  elsif a.kind = 'team-setting' then -- 0043: single sign-on required (sso.enforce) only, as applySettingApproval (server/directory.ts) does
    f := a.payload ->> 'from'; t := a.payload ->> 'to';
    if t is null or not (lbl ? t) or f is null then return 'conflict'; end if;
    if exists (select 1 from public.governance_platform g where g.tenant_id = a.tenant_id and g.locks ? 'sso.enforce') then return 'conflict'; end if;
    insert into public.tenant_settings (tenant_id, updated_by, updated_ms) values (a.tenant_id, a.requested_by, ms) on conflict (tenant_id) do nothing;
    select s.governance into gov from public.tenant_settings s where s.tenant_id = a.tenant_id for update;
    st := gov -> 'values' -> 'sso.enforce';
    -- the value in force: the plan's default (Off on both plans) when never set, the strictest (Everyone) when the stored value is not valid
    cur := case when st is null then 'off' when lbl ? (st ->> 'v') then st ->> 'v' else 'all' end;
    if cur is distinct from f then return 'conflict'; end if;
    gov := jsonb_set(gov, '{values}', coalesce(gov -> 'values', '{}'::jsonb) || jsonb_build_object('sso.enforce', jsonb_strip_nulls(jsonb_build_object(
      'v', t, 'version', coalesce((st ->> 'version')::int, 0) + 1, 'by', (select coalesce(p.person, '') from public.profiles p where p.id = a.requested_by),
      'byId', a.requested_by, 'at', ms, 'reason', nullif(btrim(coalesce(a.payload ->> 'reason', '')), '')))));
    update public.tenant_settings set governance = gov, updated_by = a.requested_by, updated_ms = ms, version = version + 1 where tenant_id = a.tenant_id;
    tgt := 'governance.setting.changed'; t := 'Single sign-on required: ' || (lbl ->> f) || ' → ' || (lbl ->> t) || '; reason: ' || coalesce(a.payload ->> 'reason', '');
  else -- team-owner: the Company Owner role moves to another active admin
    uid := (a.payload ->> 'to')::uuid;
    if not exists (select 1 from public.memberships where tenant_id = a.tenant_id and user_id = a.requested_by and designation = 'owner') then return 'conflict'; end if;
    if not exists (select 1 from public.memberships where tenant_id = a.tenant_id and user_id = uid and role = 'admin' and status = 'Active') then return 'conflict'; end if;
    -- 0050: requests about the new owner were asked about an admin, not about the owner: closed with the transfer
    with w as (update public.approvals x set status = 'Withdrawn', decided_reason = closed where x.tenant_id = a.tenant_id and x.domain = 'ws' and x.status = 'Pending'
        and ((x.kind = 'team-role' and x.subject_ref = uid::text) or (x.kind = 'offboard' and x.payload ->> 'personId' = uid::text)) returning x.id, x.kind, x.title)
      insert into public.audit_log (at_ms, actor, action, target, cat, space, ip, tenant_id)
      select ms, 'Platform', 'approval.' || w.kind || '.withdrawn', w.title || ' (' || w.id || '); ' || closed, 'Access', 'ws', 'database', a.tenant_id from w order by w.id;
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

-- Who platform staff may reset the MFA of, as they see them: no other member is listed.
create or replace function public.platform_mfa_reset_people()
returns table (tenant_id uuid, ref text, company text, user_id uuid, person text, email text, role text)
language plpgsql stable security definer set search_path = public, pg_temp as $$
begin
  if public.app_platform_role() is null then raise exception 'platform staff only' using errcode = '42501'; end if;
  return query
    with several as (select m.user_id as uid from public.memberships m join public.tenants t on t.id = m.tenant_id
      where m.status in ('Active', 'Suspended') and t.status <> 'Closed' group by m.user_id having count(*) > 1)
    select t.id, t.ref, t.name, p.id, p.person, p.email, m.role from public.memberships m
    join public.tenants t on t.id = m.tenant_id join public.profiles p on p.id = m.user_id
    where m.status = 'Active' and t.status <> 'Closed' and (m.role in ('admin', 'owner') or m.user_id in (select s.uid from several s)) order by t.name, p.person, p.id;
end $$;

revoke all on function public.platform_assist_decide(uuid, boolean, text), public.platform_mfa_reset_people() from public, anon, authenticated, service_role;
grant execute on function public.platform_assist_decide(uuid, boolean, text), public.platform_mfa_reset_people() to selvara_app;

notify pgrst, 'reload schema';
