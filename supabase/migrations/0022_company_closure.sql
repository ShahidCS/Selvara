-- Closing a company at the end of its contract (GAP-077, docs/rbac-gap-report.md; docs/security/DATA_RETENTION.md section 4). Run after
-- 0021, in each project (staging first). Safe to run more than once.
--
-- The workflow (server, src/server/closure.ts):
--   1. An elevated platform super admin asks to close a company (reason, ticket): a platform request of kind 'platform-company-close'.
--   2. A different elevated super admin approves it (four eyes; the approvals guard of 0003 refuses the requester's own vote). In that
--      decision platform_close_company suspends the company (members lose access) and the server records the closure (platform record
--      'company-closure', id = the company's id, status 'Window'). For 30 days the company's active admins and owners can still sign in to
--      read and export its data (closing_company_access); nothing else.
--   3. During those 30 days the closure can be cancelled, again by two elevated super admins ('platform-company-close-cancel'):
--      platform_cancel_company_close gives the company back the status it had.
--   4. After them, the daily purge job (Vercel Cron, app.system = 'retention-purge') calls close_company_delete for each closure that is due.
--      It checks everything again here, writes a platform audit entry first, then deletes the company's workspace records and counters,
--      requests and delegations, invitations, memberships, settings, and its audit log chain, marks the company Closed and the closure
--      Deleted, and returns the storage paths named in the deleted records (the server removes those files). Kept, as the law requires or
--      as Selvara's own records: the company row (code and name, which the kept records point at), billing (platform records: accounts,
--      invoices, ledger entries), the platform's audit log, support questions, support grants and elevations, sign-in sessions (they expire
--      under the retention purge).
-- A second run for a company already deleted changes nothing (idempotent). The deletion functions are callable by selvara_app only.

insert into public.schema_version (version, name, applied_ms) values (22, '0022_company_closure', (extract(epoch from now()) * 1000)::bigint)
on conflict (version) do nothing;

-- ---------------------------------------------------------------------------------------------------------------------------------------
-- Append-only, with two narrow exceptions: 0014's redaction (unchanged), and deleting one company's whole chain inside close_company_delete,
-- which sets app.company_delete to that company's id for its own transaction. The application role has no delete grant on audit_log, so
-- the setting alone opens nothing to it; the function runs as the table owner.
create or replace function public.audit_log_append_only() returns trigger language plpgsql as $$
begin
  if tg_op = 'UPDATE' and coalesce(current_setting('app.audit_redact', true), '') = 'on'
    and old.hash_v = 2 and old.pii_salt is not null and new.pii_salt is null and new.redacted_ms is not null
    and (new.seq, new.at_ms, new.action, new.cat, new.space, new.tenant_id, new.actor_id, new.request_id, new.basis, new.chain_n, new.prev_hash, new.hash, new.hash_v, new.pii_hash)
      is not distinct from (old.seq, old.at_ms, old.action, old.cat, old.space, old.tenant_id, old.actor_id, old.request_id, old.basis, old.chain_n, old.prev_hash, old.hash, old.hash_v, old.pii_hash)
  then return new; end if;
  if tg_op = 'DELETE' and old.tenant_id is not null and old.tenant_id::text = coalesce(current_setting('app.company_delete', true), '') then return old; end if;
  raise exception 'audit_log is append-only';
end $$;

-- ---------------------------------------------------------------------------------------------------------------------------------------
-- When the closure request was approved by a super admin other than the one who asked (the first such vote), or null.
create or replace function public.company_close_approved_ms(p_tenant uuid, p_approval text) returns bigint
language sql stable security definer set search_path = public, pg_temp as $$
  select min(v.at_ms) from public.approvals a join public.approval_votes v on v.approval_id = a.id
   where a.id::text = p_approval and a.kind = 'platform-company-close' and a.domain = 'admin' and a.tenant_id is null and a.status = 'Approved'
     and a.payload ->> 'companyId' = p_tenant::text and v.by_user <> a.requested_by
$$;

-- Why the company cannot be deleted now under the closure rules, or null.
create or replace function public.company_close_block(p_tenant uuid, now_ms bigint) returns text
language plpgsql stable security definer set search_path = public, pg_temp as $$
declare rec jsonb; a record; approved bigint; st text;
begin
  select data into rec from public.platform_records where kind = 'company-closure' and id = p_tenant::text and deleted_ms is null;
  if rec is null or rec ->> 'status' is distinct from 'Window' then return 'no approved closure is open for this company'; end if;
  select * into a from public.approvals
    where id::text = rec ->> 'approvalId' and kind = 'platform-company-close' and domain = 'admin' and tenant_id is null and status = 'Approved';
  if not found then return 'the closure has no approved request'; end if;
  if a.payload ->> 'companyId' is distinct from p_tenant::text then return 'the approved request is about another company'; end if;
  approved := public.company_close_approved_ms(p_tenant, a.id::text);
  if approved is null then return 'the request was not approved by a second super admin'; end if;
  select status into st from public.tenants where id = p_tenant;
  if st is distinct from 'Suspended' then return 'the company is not suspended for its closure'; end if;
  if approved > now_ms - 30::bigint * 86400000 then return 'the 30-day export window has not ended'; end if;
  return null;
end $$;

-- In the approval of a closure request (four eyes, already voted in this transaction): the company is suspended. Returns the status it had.
create or replace function public.platform_close_company(p_tenant uuid, p_approval uuid) returns text
language plpgsql security definer set search_path = public, pg_temp as $$
declare prev text; r text; ms bigint := public.app_now_ms();
begin
  if not public.app_elevated_super() then raise exception 'an elevated platform super admin is required' using errcode = '42501'; end if;
  if public.company_close_approved_ms(p_tenant, p_approval::text) is null then
    raise exception 'closure refused: no request approved by a second super admin' using errcode = '42501'; end if;
  select status, ref into prev, r from public.tenants where id = p_tenant for update;
  if prev is null then raise exception 'no such company' using errcode = 'P0002'; end if;
  if prev = 'Closed' then raise exception 'the company is already closed' using errcode = '55000'; end if;
  if exists (select 1 from public.platform_records where kind = 'company-closure' and id = p_tenant::text and data ->> 'status' = 'Window') then
    raise exception 'a closure is already open for this company' using errcode = '55000'; end if;
  update public.tenants set status = 'Suspended' where id = p_tenant;
  insert into public.audit_log (at_ms, actor, action, target, cat, space, ip, tenant_id)
  values (ms, 'Platform', 'tenant.closing', r || ': closure approved; access suspended; admins and owners may export the data for 30 days, then it is deleted',
    'Access', 'ws', 'database', p_tenant);
  return prev;
end $$;

-- In the approval of a cancellation (four eyes): the company gets back the status it had before the closure.
create or replace function public.platform_cancel_company_close(p_tenant uuid, p_approval uuid) returns text
language plpgsql security definer set search_path = public, pg_temp as $$
declare rec jsonb; back text; r text; ms bigint := public.app_now_ms();
begin
  if not public.app_elevated_super() then raise exception 'an elevated platform super admin is required' using errcode = '42501'; end if;
  if not exists (select 1 from public.approvals a join public.approval_votes v on v.approval_id = a.id
      where a.id = p_approval and a.kind = 'platform-company-close-cancel' and a.domain = 'admin' and a.tenant_id is null and a.status = 'Approved'
        and a.payload ->> 'companyId' = p_tenant::text and v.by_user <> a.requested_by) then
    raise exception 'cancellation refused: no request approved by a second super admin' using errcode = '42501'; end if;
  select data into rec from public.platform_records where kind = 'company-closure' and id = p_tenant::text and deleted_ms is null for update;
  if rec is null or rec ->> 'status' is distinct from 'Window' then raise exception 'no closure is open for this company' using errcode = '55000'; end if;
  back := case when rec ->> 'previousStatus' = 'Suspended' then 'Suspended' else 'Active' end;
  select ref into r from public.tenants where id = p_tenant for update;
  update public.tenants set status = back where id = p_tenant and status = 'Suspended';
  insert into public.audit_log (at_ms, actor, action, target, cat, space, ip, tenant_id)
  values (ms, 'Platform', 'tenant.closure_cancelled', r || ': closure cancelled; status ' || back, 'Access', 'ws', 'database', p_tenant);
  return back;
end $$;

-- A suspension or reactivation never runs over an open closure (only its cancellation gives access back).
create or replace function public.platform_set_company_status(company uuid, new_status text, why text)
returns boolean language plpgsql security definer set search_path = public, pg_temp as $$
declare prev text; r text; ms bigint := public.app_now_ms();
begin
  if not public.app_elevated_super() then raise exception 'an elevated platform super admin is required' using errcode = '42501'; end if;
  if new_status not in ('Active', 'Suspended') then raise exception 'status must be Active or Suspended' using errcode = '22023'; end if;
  select status, ref into prev, r from public.tenants where id = company for update;
  if prev is null or prev = 'Closed' or prev = new_status then return false; end if;
  if exists (select 1 from public.platform_records where kind = 'company-closure' and id = company::text and data ->> 'status' = 'Window') then return false; end if;
  update public.tenants set status = new_status where id = company;
  insert into public.audit_log (at_ms, actor, action, target, cat, space, ip, tenant_id)
  values (ms, 'Platform', case when new_status = 'Suspended' then 'tenant.suspended' else 'tenant.reactivated' end, r || '; reason: ' || left(why, 300), 'Access', 'ws', 'database', company);
  return true;
end $$;

-- The export window: the companies whose closure is open, where the person asking (and only they) is an active admin or owner, until the
-- window ends. The server lets such a session read and export, nothing else.
create or replace function public.closing_company_access(p_user uuid)
returns table (tenant_id uuid, ref text, name text, role text, export_until bigint)
language sql stable security definer set search_path = public, pg_temp as $$
  select t.id, t.ref, t.name, m.role, public.company_close_approved_ms(t.id, pr.data ->> 'approvalId') + 30::bigint * 86400000
    from public.platform_records pr
    join public.tenants t on t.id::text = pr.id and t.status = 'Suspended'
    join public.memberships m on m.tenant_id = t.id and m.user_id = p_user and m.status = 'Active' and m.role in ('admin', 'owner')
   where p_user is not null and p_user = public.app_user() and pr.kind = 'company-closure' and pr.deleted_ms is null and pr.data ->> 'status' = 'Window'
     and public.company_close_approved_ms(t.id, pr.data ->> 'approvalId') + 30::bigint * 86400000 > public.app_now_ms()
   order by t.name, t.ref
$$;

-- ---------------------------------------------------------------------------------------------------------------------------------------
-- The deletion, by the purge job only, re-checking the approved request and the 30 days here.
create or replace function public.close_company_delete(p_tenant uuid) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare now_ms bigint := public.app_now_ms(); blocked text; rec jsonb; t record; files text[];
  n_records integer; n_counters integer; n_approvals integer; n_delegations integer; n_invites integer; n_members integer; n_settings integer; n_audit integer;
  result jsonb;
begin
  if not (public.app_platform() and public.app_system() = 'retention-purge') then
    raise exception 'only the purge job' using errcode = '42501'; end if;
  perform pg_advisory_xact_lock(hashtext('selvara.close_company_delete'));
  select data into rec from public.platform_records where kind = 'company-closure' and id = p_tenant::text and deleted_ms is null for update;
  if rec is not null and rec ->> 'status' = 'Deleted' then
    return jsonb_build_object('tenantId', p_tenant, 'deleted', false, 'already', true, 'paths', '[]'::jsonb);
  end if;
  blocked := public.company_close_block(p_tenant, now_ms);
  if blocked is not null then raise exception 'company deletion refused: %', blocked using errcode = '42501'; end if;
  select id, ref, name into t from public.tenants where id = p_tenant for update;

  -- the platform's own record first, so the deletion is accounted for even before anything is gone
  insert into public.audit_log (at_ms, actor, action, target, cat, space, ip, tenant_id, actor_id)
    values (now_ms, 'System', 'platform.company.deleting', t.ref || ' (' || t.name || '): closure ' || (rec ->> 'approvalId') || ' approved and 30-day export window ended; '
      || 'deleting the workspace, files, settings, memberships and audit log; billing records are kept', 'Data', 'admin', 'system', null, null);

  select coalesce(array_agg(distinct p #>> '{}'), '{}') into files from public.ws_records w, jsonb_path_query(w.data, 'lax $.**.path') p
    where w.tenant_id = p_tenant and jsonb_typeof(p) = 'string' and (p #>> '{}') like p_tenant::text || '/%';

  delete from public.ws_records where tenant_id = p_tenant; get diagnostics n_records = row_count;
  delete from public.ws_counters where tenant_id = p_tenant; get diagnostics n_counters = row_count;
  delete from public.invitations where tenant_id = p_tenant; get diagnostics n_invites = row_count; -- before the requests they may name
  delete from public.approvals where tenant_id = p_tenant; get diagnostics n_approvals = row_count; -- their votes go with them
  delete from public.delegations where tenant_id = p_tenant; get diagnostics n_delegations = row_count;
  delete from public.memberships where tenant_id = p_tenant; get diagnostics n_members = row_count;
  delete from public.tenant_settings where tenant_id = p_tenant; get diagnostics n_settings = row_count;
  perform set_config('app.company_delete', p_tenant::text, true);
  delete from public.audit_log where tenant_id = p_tenant; get diagnostics n_audit = row_count;
  perform set_config('app.company_delete', '', true);
  delete from public.audit_chain where scope = p_tenant::text;
  update public.tenants set status = 'Closed' where id = p_tenant;

  result := jsonb_build_object('records', n_records, 'counters', n_counters, 'requests', n_approvals, 'delegations', n_delegations, 'invitations', n_invites,
    'memberships', n_members, 'settings', n_settings, 'auditEntries', n_audit, 'files', cardinality(files));
  update public.platform_records set data = data || jsonb_build_object('status', 'Deleted', 'deletedAt', now_ms, 'result', result),
    version = version + 1, updated_ms = now_ms, updated_by = null
    where kind = 'company-closure' and id = p_tenant::text;
  insert into public.audit_log (at_ms, actor, action, target, cat, space, ip, tenant_id, actor_id)
    values (now_ms, 'System', 'platform.company.deleted', t.ref || ' (' || t.name || '): ' || n_records || ' workspace record(s), ' || n_members || ' membership(s), '
      || n_invites || ' invitation(s), ' || n_approvals || ' request(s), ' || n_settings || ' settings row(s) and ' || n_audit || ' audit entr' || case when n_audit = 1 then 'y' else 'ies' end
      || ' deleted; ' || cardinality(files) || ' file(s) to remove from storage; billing kept', 'Data', 'admin', 'system', null, null);
  return jsonb_build_object('tenantId', p_tenant, 'ref', t.ref, 'deleted', true, 'already', false, 'result', result, 'paths', to_jsonb(files));
end $$;

revoke all on function public.company_close_approved_ms(uuid, text), public.company_close_block(uuid, bigint), public.platform_close_company(uuid, uuid),
  public.platform_cancel_company_close(uuid, uuid), public.closing_company_access(uuid), public.close_company_delete(uuid)
  from public, anon, authenticated, service_role;
grant execute on function public.company_close_block(uuid, bigint), public.platform_close_company(uuid, uuid), public.platform_cancel_company_close(uuid, uuid),
  public.closing_company_access(uuid), public.close_company_delete(uuid) to selvara_app;

notify pgrst, 'reload schema';
