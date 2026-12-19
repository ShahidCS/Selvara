-- Platform-assisted approval for a company with one admin: single sign-on required (owner decision D8 of the SSO and SCIM plan,
-- docs/architecture/SSO_SCIM_PLAN.md; SOD_MATRIX sections 23 and 38; schema version 43). Run after 0042, in each project (staging first),
-- BEFORE deploying the code that needs schema 43 (the server refuses an older database: SCHEMA_OUTDATED). Safe to run more than once, and
-- while the previous release is live: it replaces two functions with versions that do everything the 0034 versions did, and one more kind.
--
--   * Every change of the setting "Single sign-on required" (sso.enforce) waits for a second company admin (0035; SSO phase S3). A company
--     with one admin could therefore never switch it on or off. Its request (kind team-setting, payload key sso.enforce) is now filed for
--     the platform, as the people decisions of 0034 are, and an elevated platform super admin decides it through platform_assist_decide.
--   * The function checks again, under a lock, that the company still has no eligible approver; that Selvara has not locked the setting; and
--     that the value in force is still the one the request started from. It then writes the setting as the server's own path does
--     (governance.values."sso.enforce": v, version, by, byId, at, reason) in the same transaction, with the company's audit entry.
--   * No other setting is platform-assisted: every other team-setting request is neither listed nor decided by the platform.
--   * Requiring single sign-on also needs an active connection that an admin signed in through and a break-glass admin. The server checks
--     that before it calls this function (server/sso/enforce.ts), as it does when a company admin approves.
--   * The platform reads the request only (company, kind, title, requester, the setting's key and its from and to values): never workspace data.

insert into public.schema_version (version, name, applied_ms) values (43, '0043_assisted_sso_setting', (extract(epoch from now()) * 1000)::bigint)
on conflict (version) do nothing;

-- The pending, unexpired requests filed for the platform to decide, oldest first: platform super admins only.
create or replace function public.platform_assist_requests()
returns table (id uuid, tenant_id uuid, ref text, company text, kind text, title text, requested_by uuid, requester text, created_ms bigint, expires_ms bigint, payload jsonb)
language plpgsql stable security definer set search_path = public, pg_temp as $$
begin
  if public.app_platform_role() is distinct from 'super' then raise exception 'platform super admins only' using errcode = '42501'; end if;
  return query
    select a.id, a.tenant_id, t.ref, t.name, a.kind, a.title, a.requested_by, coalesce(p.person, ''), a.created_ms, a.expires_ms,
      jsonb_strip_nulls(jsonb_build_object('email', a.payload ->> 'email', 'role', a.payload ->> 'role', 'name', a.payload ->> 'name',
        'from', a.payload ->> 'from', 'to', a.payload ->> 'to', 'toName', a.payload ->> 'toName', 'key', a.payload ->> 'key'))
    from public.approvals a join public.tenants t on t.id = a.tenant_id left join public.profiles p on p.id = a.requested_by
    where a.domain = 'ws' and a.status = 'Pending' and a.expires_ms > public.app_now_ms() and a.approver_roles = array['platform']::text[]
      and (a.kind in ('team-invite', 'team-role', 'team-owner') or (a.kind = 'team-setting' and a.payload ->> 'key' = 'sso.enforce'))
    order by a.created_ms, a.id limit 200;
end $$;

-- Decides one. Answers 'ok' (decided and applied), or why nothing changed: 'not-found', 'expired', 'has-approver' (the company can decide it
-- now: it should be withdrawn and asked again), 'conflict' (the change can no longer be made; reject it). A rejection also answers 'ok'.
create or replace function public.platform_assist_decide(approval uuid, approve boolean, reason text)
returns text language plpgsql security definer set search_path = public, pg_temp as $$
declare a record; ms bigint := public.app_now_ms(); eligible integer; e text; r text; uid uuid; f text; t text; cur text; tgt text;
  gov jsonb; st jsonb; lbl jsonb := '{"all": "Everyone", "domain": "People in the verified domains", "off": "Off"}'::jsonb;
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
