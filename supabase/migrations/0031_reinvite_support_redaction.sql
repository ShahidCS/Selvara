-- Low batch 8 (docs/rbac/GAP_REPORT.md: GAP-078, GAP-015, GAP-070). Run after 0030, in each project (staging first), BEFORE deploying the
-- code that needs schema 31 (the server refuses an older database: SCHEMA_OUTDATED). Safe to run more than once, and while the previous
-- release is live: that release never calls the new function, never reads workspace records with the platform flag, and calls the two
-- replaced functions with the same arguments.
--
-- GAP-078, a new first admin: a company whose first admin did not accept the platform's invitation within its 72 hours was left with no admin,
--   recoverable only by SQL. An elevated platform super admin now asks to invite a new first admin (a platform request, kind
--   platform-company-admin-invite, that another elevated super admin approves). platform_reinvite_first_admin applies it in the approving
--   transaction and reads the company, the address and the requester from the approved request alone: an approved request of that kind, with a
--   vote from someone other than its requester. It answers, without changing anything, when the company is not active ('not-active'), has an
--   active admin ('has-admin'), or still has a live pending admin invitation or one for that address ('pending-invite'). Otherwise it marks the
--   company's invitations that ran out Expired (one pending invitation per address, 0005), creates the admin invitation (72 hours, no link yet),
--   writes tenant.admin_invited to the company's own log, and answers 'ok'. The server writes platform.company.admin_invited to the platform's log.
--   platform_admin_invite_link (0006) now emails the link of an invitation from either kind of request.
--
-- GAP-015, workspace records: platform staff never read them, not even in a support session. A support session reads the members, the sign-in
--   setting and the audit log (server/support.ts); the database now says the same: the policies on ws_records and ws_counters (0008) match
--   app_ws_tenant(), which is null with the platform flag (0008's restrictive policies already refused their writes). The scheduled jobs and
--   the erasure read and change these tables through security-definer functions, which run as the table owner, so they are not affected.
--
-- GAP-070, erasure in the audit log: audit_redact_person (0024) rewrote any entry in any log whose target or changes contained a name or address
--   of the person anywhere, even inside a longer word, so unrelated entries lost their salt for good. Now:
--     - an entry the person made is redacted in any log, as before (their name becomes the pseudonym, their client address is removed);
--     - a target or a version 3 entry's changes is rewritten only where a name or address appears as a whole word (no letter, digit or
--       underscore just before or after it, nor a ".", "+" or "-" joining it to one; in changes, a JSON escape such as \n before it counts as
--       a boundary), and only in the logs of the
--       companies the person belonged to (a membership of any status, including a request to join) or was invited to (an invitation to one of
--       their addresses), and in the platform's own log, where their account was handled;
--     - each log with redacted entries gets a privacy.audit.redacted entry, attributed to "Platform", that lists the entry numbers (chain_n)
--       redacted in it, at most 200 numbers and then how many more.
--   It still answers the number of entries redacted (erase_person, 0015 and 0018, is unchanged).

insert into public.schema_version (version, name, applied_ms) values (31, '0031_reinvite_support_redaction', (extract(epoch from now()) * 1000)::bigint)
on conflict (version) do nothing;

-- ---------------------------------------------------------------------------------------------------------------------------------------
-- GAP-015. The company a workspace policy matches: the session's company for its members, none with the platform flag (0007's app_tenant()
-- also returns the company during a live support session; this one never does). The policies keep their single `tenant_id = ...` condition,
-- a plain expression Postgres inlines, so the paging indexes (0028) are used exactly as before: a second, restrictive policy would add a
-- condition that, under row level security, stops a filtered first page from reading the paging index.
create or replace function public.app_ws_tenant() returns uuid language sql stable as $$
  select case when not public.app_platform() then nullif(current_setting('app.tenant_id', true), '')::uuid end
$$;
revoke all on function public.app_ws_tenant() from public, anon, authenticated, service_role;
grant execute on function public.app_ws_tenant() to selvara_app;
drop policy if exists app_ws_records on public.ws_records;
create policy app_ws_records on public.ws_records to selvara_app using (tenant_id = public.app_ws_tenant()) with check (tenant_id = public.app_ws_tenant());
drop policy if exists app_ws_counters on public.ws_counters;
create policy app_ws_counters on public.ws_counters to selvara_app using (tenant_id = public.app_ws_tenant()) with check (tenant_id = public.app_ws_tenant());

-- ---------------------------------------------------------------------------------------------------------------------------------------
-- GAP-078
create or replace function public.platform_reinvite_first_admin(approval uuid) returns text
language plpgsql security definer set search_path = public, pg_temp as $$
declare company uuid; e text; requester uuid; st text; r text; ms bigint := public.app_now_ms();
begin
  if not public.app_elevated_super() then raise exception 'an elevated platform super admin is required' using errcode = '42501'; end if;
  select case when x.subject_ref ~ '^[0-9a-f-]{36}$' then x.subject_ref::uuid end, lower(btrim(x.payload ->> 'adminEmail')), x.requested_by
    into company, e, requester
    from public.approvals x
    where x.id = approval and x.tenant_id is null and x.domain = 'admin' and x.kind = 'platform-company-admin-invite' and x.status = 'Approved'
      and exists (select 1 from public.approval_votes v where v.approval_id = x.id and v.by_user <> x.requested_by);
  if not found then raise exception 'no approved request to invite a first admin' using errcode = '42501'; end if;
  if company is null then raise exception 'the request names no company' using errcode = '22023'; end if;
  if e is null or e !~ '^[^@\s]+@[^@\s]+\.[^@\s]+$' or length(e) > 254 then raise exception 'admin email is not valid' using errcode = '22023'; end if;
  if exists (select 1 from public.platform_staff s join public.profiles p on p.id = s.user_id where p.email = e) then
    raise exception 'platform staff cannot be a company admin' using errcode = '22023'; end if;
  select t.status, t.ref into st, r from public.tenants t where t.id = company for update;
  if st is distinct from 'Active' then return 'not-active'; end if;
  if exists (select 1 from public.memberships m where m.tenant_id = company and m.role = 'admin' and m.status = 'Active') then return 'has-admin'; end if;
  if exists (select 1 from public.invitations i where i.tenant_id = company and i.status = 'Pending' and i.expires_ms > ms and (i.role = 'admin' or i.email = e)) then
    return 'pending-invite'; end if;
  update public.invitations set status = 'Expired' where tenant_id = company and status = 'Pending' and expires_ms <= ms;
  insert into public.invitations (tenant_id, email, role, invited_by, approval_id, created_ms, expires_ms) values (company, e, 'admin', requester, approval, ms, ms + 72 * 3600000);
  insert into public.audit_log (at_ms, actor, action, target, cat, space, ip, tenant_id)
    values (ms, 'Platform', 'tenant.admin_invited', r || ': no active admin; new first admin invited: ' || e, 'Access', 'ws', 'database', company);
  return 'ok';
end $$;

-- 0006's link, for an invitation from either request: the company's creation or a new first admin.
create or replace function public.platform_admin_invite_link(company uuid, token_sha256 text)
returns table (email text, expires_ms bigint) language plpgsql security definer set search_path = public, pg_temp as $$
declare ms bigint := public.app_now_ms();
begin
  if not public.app_elevated_super() then raise exception 'an elevated platform super admin is required' using errcode = '42501'; end if;
  if token_sha256 !~ '^[0-9a-f]{64}$' then raise exception 'bad token hash' using errcode = '22023'; end if;
  return query
    update public.invitations i set token_hash = token_sha256, link_ms = ms
    where i.tenant_id = company and i.role = 'admin' and i.status = 'Pending' and i.expires_ms > ms and i.approval_id is not null
      and i.approval_id in (select a.id from public.approvals a where a.domain = 'admin' and a.kind in ('platform-company-create', 'platform-company-admin-invite'))
    returning i.email, i.expires_ms;
end $$;

-- ---------------------------------------------------------------------------------------------------------------------------------------
-- GAP-070
-- A term as a whole word, case ignored: no letter, digit or underscore just before or after it, and no ".", "+" or "-" that joins it to one
-- (so "ivo.bell@a.example.test" is not found inside "ivo.bell@a.example.test.uk" or "x.ivo.bell@a.example.test", nor "Ivo Bell" inside
-- "Ivo Bell-Smith"). `escaped`: the JSON-escaped form, for `changes`, where an escape such as \n just before the term also counts as a boundary.
-- Dropped first: an earlier draft named the second parameter `json`, which Postgres 17 refuses (JSON is a keyword there), and
-- create or replace cannot rename a parameter. Nothing depends on it but audit_redact_person, which calls it by position.
drop function if exists public.audit_term_re(text, boolean);
create or replace function public.audit_term_re(term text, escaped boolean) returns text language sql immutable set search_path = public, pg_temp as $$
  select case when escaped then '(?:(?<=\\[nrtbf])|(?<![[:alnum:]_])(?<![[:alnum:]_][.+-]))' else '(?<![[:alnum:]_])(?<![[:alnum:]_][.+-])' end
    || regexp_replace(case when escaped then substr(to_json(term)::text, 2, length(to_json(term)::text) - 2) else term end, '([.^$*+?()\[\]{}|\\-])', '\\\1', 'g')
    || '(?![[:alnum:]_])(?![.+-][[:alnum:]_])'
$$;

create or replace function public.audit_redact_person(person uuid, names text[], emails text[], pseudonym text) returns integer
language plpgsql security definer set search_path = public, pg_temp as $$
declare r record; t text; c text; i integer; n integer := 0; terms text[]; pats text[]; jpats text[]; scopes uuid[];
  done jsonb := '{}'::jsonb; k text; nums text; more integer; ms bigint := public.app_now_ms();
begin
  if not public.app_elevated_super() then raise exception 'an elevated platform super admin is required' using errcode = '42501'; end if;
  if pseudonym !~ '^Former member · M-[0-9a-f]{6,16}$' then raise exception 'invalid pseudonym' using errcode = '22023'; end if;
  select coalesce(array_agg(btrim(v) order by length(btrim(v)) desc), '{}') into terms
    from unnest(coalesce(names, '{}') || coalesce(emails, '{}')) as v where length(btrim(v)) >= 3;
  select coalesce(array_agg(public.audit_term_re(v, false) order by o), '{}'), coalesce(array_agg(public.audit_term_re(v, true) order by o), '{}')
    into pats, jpats from unnest(terms) with ordinality as u(v, o);
  -- the companies the person belonged to (any membership, a request to join included) or was invited to
  select coalesce(array_agg(distinct s.tid), '{}') into scopes from (
    select m.tenant_id as tid from public.memberships m where m.user_id = person
    union select iv.tenant_id from public.invitations iv where lower(iv.email) in (select lower(btrim(x)) from unnest(coalesce(emails, '{}')) as x)
  ) s;
  perform set_config('app.audit_redact', 'on', true);
  for r in select l.seq, l.hash_v, l.actor_id, l.actor, l.target, l.ip, l.changes, l.tenant_id, l.chain_n from public.audit_log l
    where l.hash_v in (2, 3) and l.pii_salt is not null
      and (l.actor_id = person or ((l.tenant_id is null or l.tenant_id = any (scopes)) and exists (
        select 1 from unnest(pats, jpats) as u(p, j) where l.target ~* u.p or (l.changes is not null and l.changes::text ~* u.j))))
    order by l.seq
    for update
  loop
    t := r.target; c := r.changes::text;
    for i in 1 .. coalesce(array_length(terms, 1), 0) loop
      t := regexp_replace(t, pats[i], case when position('@' in terms[i]) > 0 then '[erased address]' else pseudonym end, 'gi');
      if c is not null then c := regexp_replace(c, jpats[i], case when position('@' in terms[i]) > 0 then '[erased address]' else pseudonym end, 'gi'); end if;
    end loop;
    update public.audit_log set
      actor = case when r.actor_id = person then pseudonym else r.actor end,
      target = t,
      ip = case when r.actor_id = person then '' else r.ip end,
      changes = case when r.hash_v = 3 then c::jsonb else r.changes end,
      pii_salt = null,
      redacted_ms = ms
    where seq = r.seq;
    n := n + 1;
    if r.chain_n is not null then
      k := coalesce(r.tenant_id::text, 'platform');
      done := jsonb_set(done, array[k], coalesce(done -> k, '[]'::jsonb) || to_jsonb(r.chain_n));
    end if;
  end loop;
  perform set_config('app.audit_redact', '', true);
  -- each log records which of its entries were redacted (the numbers only: the entries no longer hold the person)
  for k in select jsonb_object_keys(done) order by 1 loop
    select string_agg(x::text, ', ' order by x) into nums from (select e.x::bigint as x from jsonb_array_elements_text(done -> k) as e(x) order by 1 limit 200) s;
    more := greatest(jsonb_array_length(done -> k) - 200, 0);
    insert into public.audit_log (at_ms, actor, action, target, cat, space, ip, tenant_id, actor_id)
      values (ms, 'Platform', 'privacy.audit.redacted',
        pseudonym || ': entries ' || nums || case when more > 0 then ' and ' || more || ' more' else '' end || ' redacted (names and addresses replaced, salts removed)',
        'Access', case when k = 'platform' then 'admin' else 'ws' end, 'system', case when k = 'platform' then null else k::uuid end, null);
  end loop;
  return n;
end $$;

-- ---------------------------------------------------------------------------------------------------------------------------------------
-- Grants. Only the application role runs these; the Data API roles and the service role never do.
revoke all on function public.platform_reinvite_first_admin(uuid), public.platform_admin_invite_link(uuid, text), public.audit_term_re(text, boolean),
  public.audit_redact_person(uuid, text[], text[], text) from public, anon, authenticated, service_role;
grant execute on function public.platform_reinvite_first_admin(uuid), public.platform_admin_invite_link(uuid, text),
  public.audit_redact_person(uuid, text[], text[], text) to selvara_app;

notify pgrst, 'reload schema';
