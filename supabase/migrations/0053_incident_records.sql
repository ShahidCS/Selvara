-- The Incidents module: how long its records are kept, and a timeline and decisions that cannot be changed (docs/architecture/DECISIONS.md;
-- docs/security/DATA_RETENTION.md; DRAFT for compliance review; schema version 53). Run after 0052, in each project (staging first), BEFORE
-- deploying the code that needs schema 53 (the server refuses an older database: SCHEMA_OUTDATED). Safe to run more than once, and while the
-- previous release is live: it replaces functions with the same signatures, and adds two functions and one trigger; it changes no table and no
-- row. The previous release still starts and closes its own `incident` rows, and writes none of the kinds the trigger guards; its retention
-- screens show the new kind by its id at most.
--
-- The records are workspace records (ws_records, 0008): `incident`, and its children `incident-event` (the timeline), `incident-decision`
-- (the breach decisions) and `incident-notice`, each with the incident's id in data.incidentId; and `incident-rule`, the company's rules.
--
--   * Written once: a timeline entry and a breach decision are never changed, removed or deleted (trigger ws_records_incident_log). Two
--     exceptions: the erasure of a person by an elevated platform super admin (erase_person, 0015, which replaces the name and address with a
--     pseudonym, and only that), and a deletion by the purge job: a timeline entry by retention_purge below, and both by the deletion of a
--     closed company (0022). It has a function of its own, apart from ws_records_append_only (0049), so running 0049 again leaves it in place.
--   * Kept for good (owner decision O2): a breach decision outlives its incident. The retention purge never takes one, and the trigger refuses it
--     unless the company itself is being closed. Each holds the severity, the type and the time of awareness it was made on, so it can be read
--     alone; the server then shows it to the company's admins only (src/lib/incidents.ts seesDecision).
--   * Retention kind "incidents": 84 months from the end of the incident by default, never less than 60. valid_retention and
--     retention_defaults know the kind, so a company sets its period and places a legal hold as for the other kinds, and company_held_kinds
--     (0047) finds the hold without a change.
--   * incident_ended_ms: when an incident ended, or null while it is open. Closed, Merged or Not an incident: its closing time (closedAt), or
--     else its last change. A row of the earlier incident clock has no status: it ended when it has a closing time.
--   * retention_purge (0049), with every earlier check unchanged, also covers the kind. Timeline entries and notices go with their incident,
--     never before it; breach decisions stay, and notification rules are never purged. The number due counts every record that would go.
--
-- Who may see an incident is checked by the server alone: row level security knows the company, not the people named on a record.
-- Running 0016, 0017, 0026 or 0049 again puts their functions back: run this file again after them.

insert into public.schema_version (version, name, applied_ms) values (53, '0053_incident_records', (extract(epoch from now()) * 1000)::bigint)
on conflict (version) do nothing;

-- ---------------------------------------------------------------------------------------------------------------------------------------
create or replace function public.valid_retention(r jsonb) returns boolean language sql immutable set search_path = pg_catalog as $$
  select jsonb_typeof(r) = 'object' and not exists (
    select 1 from jsonb_each(r) as e(k, v)
    where k not in ('audit', 'evidence', 'risks', 'policies', 'issues', 'access', 'security', 'joins', 'nda', 'incidents')
      or jsonb_typeof(v) <> 'object'
      or (v ? 'months' and (jsonb_typeof(v -> 'months') <> 'number' or (v ->> 'months')::numeric not between 1 and 240))
      or (v ? 'hold' and jsonb_typeof(v -> 'hold') <> 'object')
  )
$$;

-- The draft defaults and minimums, in months (src/lib/retention.ts RETENTION_DEFS).
create or replace function public.retention_defaults() returns table (kind text, months integer, floor integer)
language sql immutable set search_path = pg_catalog as $$
  values ('audit', 84, 60), ('evidence', 84, 60), ('risks', 84, 60), ('policies', 120, 60),
         ('issues', 36, 12), ('access', 36, 12), ('security', 12, 6), ('joins', 3, 1), ('nda', 84, 60),
         ('incidents', 84, 60)
$$;

-- ---------------------------------------------------------------------------------------------------------------------------------------
-- When an incident ended, in milliseconds, or null while it is open. For retention_purge only: no role may call it.
create or replace function public.incident_ended_ms(d jsonb, p_updated bigint) returns numeric language sql immutable set search_path = pg_catalog as $$
  select case
    when d ->> 'status' in ('Closed', 'Merged', 'Not an incident') then
      case when jsonb_typeof(d -> 'closedAt') = 'number' then (d ->> 'closedAt')::numeric else p_updated::numeric end
    when d ->> 'status' is null and jsonb_typeof(d -> 'closedAt') = 'number' then (d ->> 'closedAt')::numeric
  end
$$;
revoke all on function public.incident_ended_ms(jsonb, bigint) from public, anon, authenticated, service_role;

-- ---------------------------------------------------------------------------------------------------------------------------------------
-- A timeline entry or a breach decision is never changed (a removal is an update of deleted_ms, so it is refused too) and never deleted.
-- erase_person may replace what the text says; the purge job (app.platform and app.system, which only the job sets) may delete a timeline entry,
-- and a decision only while the company's closure is open (close_company_delete, 0022, checks the approval and the 30 days itself).
create or replace function public.ws_records_incident_log() returns trigger language plpgsql set search_path = public, pg_temp as $$
begin
  if tg_op = 'DELETE' then
    if public.app_platform() and public.app_system() = 'retention-purge' and (old.kind <> 'incident-decision' or exists (
      select 1 from public.platform_records r where r.kind = 'company-closure' and r.id = old.tenant_id::text and r.deleted_ms is null and r.data ->> 'status' = 'Window'))
    then return old; end if;
  elsif public.app_elevated_super() and (new.tenant_id, new.kind, new.id, new.data ->> 'incidentId', new.created_ms, new.deleted_ms)
      is not distinct from (old.tenant_id, old.kind, old.id, old.data ->> 'incidentId', old.created_ms, old.deleted_ms) then
    return new;
  end if;
  raise exception 'an incident timeline entry or decision is kept as it was written' using errcode = '42501';
end $$;
drop trigger if exists ws_records_incident_log on public.ws_records;
create trigger ws_records_incident_log before update or delete on public.ws_records for each row
  when (old.kind in ('incident-event', 'incident-decision')) execute function public.ws_records_incident_log();
revoke all on function public.ws_records_incident_log() from public, anon, authenticated, service_role;

-- ---------------------------------------------------------------------------------------------------------------------------------------
create or replace function public.retention_purge(p_delete boolean) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare now_ms bigint := public.app_now_ms(); blocked text; t record; k text; r record; cut bigint; n integer; ids text[];
  co jsonb; companies jsonb := '[]'::jsonb; files text[] := '{}'; due_total integer := 0; deleted_total integer := 0; kinds jsonb;
  plat jsonb; run_id text; report jsonb; held_kinds text[]; old_files integer; old_ids text[];
begin
  if not (public.app_platform() and public.app_system() = 'retention-purge') then
    raise exception 'only the retention purge job' using errcode = '42501'; end if;
  if p_delete then
    blocked := public.retention_deletion_block(now_ms);
    if blocked is not null then raise exception 'deletion refused: %', blocked using errcode = '42501'; end if;
  end if;
  -- one run at a time
  perform pg_advisory_xact_lock(hashtext('selvara.retention_purge'));

  for t in select id, ref, name from public.tenants order by ref loop
    kinds := '{}'::jsonb; held_kinds := '{}';
    -- workspace records: closed or removed, older than the period
    foreach k in array array['risks', 'issues', 'access', 'evidence', 'policies', 'nda', 'incidents'] loop
      r := public.retention_of(t.id, k); cut := public.retention_cutoff(now_ms, r.months);
      if r.held then held_kinds := held_kinds || k; end if;
      select coalesce(array_agg(w.kind || ':' || w.id order by w.kind, w.id), '{}') into ids from public.ws_records w
        where w.tenant_id = t.id and (
          (k = 'risks' and w.kind = 'risk' and ((w.deleted_ms is null and w.data ->> 'status' = 'Closed' and w.updated_ms < cut) or w.deleted_ms < cut))
          or (k = 'issues' and w.kind = 'issue' and ((w.deleted_ms is null and w.data ->> 'status' = 'Closed' and w.updated_ms < cut) or w.deleted_ms < cut))
          or (k = 'access' and w.kind = 'access-review' and ((w.deleted_ms is null and w.data ->> 'status' = 'Complete' and w.updated_ms < cut) or w.deleted_ms < cut))
          -- 0049 (BP-017): a contractor who left, counted from that day: the address kept for the leavers check and their removed record
          or (k = 'access' and ((w.kind = 'contractor-left' and w.created_ms < cut) or (w.kind = 'contractor' and w.deleted_ms < cut)))
          or (k = 'evidence' and ((w.kind = 'evidence' and w.deleted_ms < cut) or (w.kind = 'evidence-tombstone' and w.created_ms < cut)))
          or (k = 'policies' and w.kind = 'policy' and w.deleted_ms < cut)
          or (k = 'nda' and w.kind = 'trust-nda-acceptance' and w.created_ms < cut) -- 0049 (BP-037): counted from the acceptance
          -- 0053: an incident that ended, counted from that day, and its timeline and notices: through the incident only, never by their own
          -- age, so an incident that is still open keeps its first entries. A breach decision (incident-decision) is kept for good, and a
          -- notification rule (incident-rule) is never purged.
          or (k = 'incidents' and w.kind = 'incident' and w.created_ms < cut and public.incident_ended_ms(w.data, w.updated_ms) < cut)
          or (k = 'incidents' and w.kind in ('incident-event', 'incident-notice') and exists (
            select 1 from public.ws_records p where p.tenant_id = w.tenant_id and p.kind = 'incident' and p.id = w.data ->> 'incidentId'
              and p.created_ms < cut and public.incident_ended_ms(p.data, p.updated_ms) < cut)));
      n := cardinality(ids);
      -- superseded versions inside policies still in use
      if k = 'policies' then
        n := n + coalesce((select sum((select count(*) from jsonb_array_elements(w.data -> 'versions') v
              where v ->> 'status' = 'Superseded' and v ->> 'supersededAt' < to_char(to_timestamp(cut / 1000.0) at time zone 'UTC', 'YYYY-MM-DD')))
            from public.ws_records w where w.tenant_id = t.id and w.kind = 'policy' and w.deleted_ms is null and jsonb_typeof(w.data -> 'versions') = 'array'), 0);
      end if;
      -- 0026 (WS10, decision D13): files of earlier evidence versions, kept when a person removed them from the evidence (never deleted
      -- then), once their removal is older than the evidence period; the evidence itself stays in use
      old_files := 0;
      if k = 'evidence' then
        old_files := coalesce((select count(*) from public.ws_records w, jsonb_array_elements(w.data -> 'retained') v
          where w.tenant_id = t.id and w.kind = 'evidence' and w.deleted_ms is null and jsonb_typeof(w.data -> 'retained') = 'array'
            and left(v ->> 'removedAt', 10) < to_char(to_timestamp(cut / 1000.0) at time zone 'UTC', 'YYYY-MM-DD')), 0);
        n := n + old_files;
      end if;
      kinds := kinds || jsonb_build_object(k, jsonb_build_object('months', r.months, 'held', r.held, 'due', n, 'deleted', 0));
      if r.held or n = 0 then continue; end if;
      due_total := due_total + n;
      if p_delete then
        files := files || coalesce((select array_agg(distinct p #>> '{}') from public.ws_records w, jsonb_path_query(w.data, 'lax $.**.path') p
          where w.tenant_id = t.id and (w.kind || ':' || w.id) = any (ids) and jsonb_typeof(p) = 'string' and (p #>> '{}') like t.id::text || '/%'), '{}');
        delete from public.ws_records w where w.tenant_id = t.id and (w.kind || ':' || w.id) = any (ids);
        if k = 'policies' then
          with c as (select to_char(to_timestamp(cut / 1000.0) at time zone 'UTC', 'YYYY-MM-DD') as day)
          update public.ws_records w set
            data = jsonb_set(w.data, '{versions}', (select coalesce(jsonb_agg(v order by o), '[]'::jsonb) from jsonb_array_elements(w.data -> 'versions') with ordinality x(v, o), c
              where not (v ->> 'status' = 'Superseded' and v ->> 'supersededAt' < c.day))),
            version = w.version + 1, updated_ms = now_ms
          from c
          where w.tenant_id = t.id and w.kind = 'policy' and w.deleted_ms is null and jsonb_typeof(w.data -> 'versions') = 'array'
            and exists (select 1 from jsonb_array_elements(w.data -> 'versions') v where v ->> 'status' = 'Superseded' and v ->> 'supersededAt' < c.day);
        end if;
        if k = 'evidence' and old_files > 0 then
          files := files || coalesce((select array_agg(distinct v ->> 'path') from public.ws_records w, jsonb_array_elements(w.data -> 'retained') v
            where w.tenant_id = t.id and w.kind = 'evidence' and w.deleted_ms is null and jsonb_typeof(w.data -> 'retained') = 'array'
              and left(v ->> 'removedAt', 10) < to_char(to_timestamp(cut / 1000.0) at time zone 'UTC', 'YYYY-MM-DD')
              and jsonb_typeof(v -> 'path') = 'string' and (v ->> 'path') like t.id::text || '/%'), '{}');
          select coalesce(array_agg(w.id order by w.id), '{}') into old_ids from public.ws_records w
            where w.tenant_id = t.id and w.kind = 'evidence' and w.deleted_ms is null and jsonb_typeof(w.data -> 'retained') = 'array'
              and exists (select 1 from jsonb_array_elements(w.data -> 'retained') v where left(v ->> 'removedAt', 10) < to_char(to_timestamp(cut / 1000.0) at time zone 'UTC', 'YYYY-MM-DD'));
          with c as (select to_char(to_timestamp(cut / 1000.0) at time zone 'UTC', 'YYYY-MM-DD') as day)
          update public.ws_records w set
            data = jsonb_set(w.data, '{retained}', (select coalesce(jsonb_agg(v order by o), '[]'::jsonb) from jsonb_array_elements(w.data -> 'retained') with ordinality x(v, o), c
              where not (left(v ->> 'removedAt', 10) < c.day))),
            version = w.version + 1, updated_ms = now_ms
          from c
          where w.tenant_id = t.id and w.kind = 'evidence' and w.deleted_ms is null and jsonb_typeof(w.data -> 'retained') = 'array'
            and exists (select 1 from jsonb_array_elements(w.data -> 'retained') v where left(v ->> 'removedAt', 10) < c.day);
          insert into public.audit_log (at_ms, actor, action, target, cat, space, ip, tenant_id, actor_id)
            values (now_ms, 'System', 'retention.purged', left('evidence: ' || old_files || ' file(s) of earlier evidence versions deleted, removed from use more than ' || r.months || ' months ago ('
              || array_to_string(old_ids[1:40], ', ') || case when cardinality(old_ids) > 40 then ', …' else '' end || ')', 1000),
              'Data', 'ws', 'system', t.id, null);
        end if;
        kinds := jsonb_set(kinds, array[k, 'deleted'], to_jsonb(n));
        deleted_total := deleted_total + n;
        insert into public.audit_log (at_ms, actor, action, target, cat, space, ip, tenant_id, actor_id)
          values (now_ms, 'System', 'retention.purged', left(k || ': ' || n || ' deleted, older than ' || r.months || ' months'
            || case when cardinality(ids) > 0 then ' (' || array_to_string(ids[1:40], ', ') || case when cardinality(ids) > 40 then ', …' else '' end || ')' else '' end, 1000),
            'Data', 'ws', 'system', t.id, null);
      end if;
    end loop;

    -- joins: rejected requests to join and decided or expired invitations
    r := public.retention_of(t.id, 'joins'); cut := public.retention_cutoff(now_ms, r.months);
    if r.held then held_kinds := held_kinds || 'joins'::text; end if;
    n := (select count(*) from public.memberships m where m.tenant_id = t.id and m.status = 'Removed' and m.rejected and m.decided_ms < cut)
       + (select count(*) from public.invitations i where i.tenant_id = t.id and coalesce(i.decided_ms, case when i.status = 'Pending' then null else i.created_ms end, i.expires_ms) < cut
            and (i.status <> 'Pending' or i.expires_ms < now_ms));
    kinds := kinds || jsonb_build_object('joins', jsonb_build_object('months', r.months, 'held', r.held, 'due', n, 'deleted', 0));
    if not r.held and n > 0 then
      due_total := due_total + n;
      if p_delete then
        delete from public.memberships m where m.tenant_id = t.id and m.status = 'Removed' and m.rejected and m.decided_ms < cut;
        delete from public.invitations i where i.tenant_id = t.id and coalesce(i.decided_ms, case when i.status = 'Pending' then null else i.created_ms end, i.expires_ms) < cut
          and (i.status <> 'Pending' or i.expires_ms < now_ms);
        kinds := jsonb_set(kinds, '{joins,deleted}', to_jsonb(n)); deleted_total := deleted_total + n;
        insert into public.audit_log (at_ms, actor, action, target, cat, space, ip, tenant_id, actor_id)
          values (now_ms, 'System', 'retention.purged', 'joins: ' || n || ' rejected request(s) to join and decided invitation(s) deleted, older than ' || r.months || ' months',
            'Data', 'ws', 'system', t.id, null);
      end if;
    end if;

    -- security: ended sessions for this company
    r := public.retention_of(t.id, 'security'); cut := public.retention_cutoff(now_ms, r.months);
    if r.held then held_kinds := held_kinds || 'security'::text; end if;
    n := (select count(*) from public.sessions s where s.tenant_id = t.id and coalesce(s.revoked_ms, s.expires_ms) < cut);
    kinds := kinds || jsonb_build_object('security', jsonb_build_object('months', r.months, 'held', r.held, 'due', n, 'deleted', 0));
    if not r.held and n > 0 then
      due_total := due_total + n;
      if p_delete then
        delete from public.sessions s where s.tenant_id = t.id and coalesce(s.revoked_ms, s.expires_ms) < cut;
        kinds := jsonb_set(kinds, '{security,deleted}', to_jsonb(n)); deleted_total := deleted_total + n;
        insert into public.audit_log (at_ms, actor, action, target, cat, space, ip, tenant_id, actor_id)
          values (now_ms, 'System', 'retention.purged', 'security: ' || n || ' ended sign-in session(s) deleted, older than ' || r.months || ' months', 'Data', 'ws', 'system', t.id, null);
      end if;
    end if;

    -- audit: counted only
    r := public.retention_of(t.id, 'audit'); cut := public.retention_cutoff(now_ms, r.months);
    if r.held then held_kinds := held_kinds || 'audit'::text; end if;
    kinds := kinds || jsonb_build_object('audit', jsonb_build_object('months', r.months, 'held', r.held, 'deleted', 0, 'kept', true,
      'due', (select count(*) from public.audit_log a where a.tenant_id = t.id and a.at_ms < cut)));

    companies := companies || jsonb_build_object('tenantId', t.id, 'ref', t.ref, 'name', t.name, 'held', to_jsonb(held_kinds), 'kinds', kinds);
  end loop;

  -- platform-wide: sessions with no company, notices and CSP reports (default security period, unless the person's company holds
  -- security records), and expired short-lived entries
  r := public.retention_of(null, 'security'); cut := public.retention_cutoff(now_ms, r.months);
  plat := jsonb_build_object('months', r.months,
    'sessions', (select count(*) from public.sessions s where s.tenant_id is null and coalesce(s.revoked_ms, s.expires_ms) < cut),
    'notices', (select count(*) from public.notices x where x.at_ms < cut and not exists (select 1 from public.memberships m join public.tenant_settings ts on ts.tenant_id = m.tenant_id
                 where m.user_id = x.user_id and jsonb_typeof(ts.retention -> 'security' -> 'hold') = 'object')),
    'cspReports', (select count(*) from public.csp_reports c where c.last_ms < cut),
    'expired', (select count(*) from public.kv where expires_ms is not null and expires_ms < now_ms),
    'deleted', false);
  due_total := due_total + (plat ->> 'sessions')::int + (plat ->> 'notices')::int + (plat ->> 'cspReports')::int + (plat ->> 'expired')::int;
  if p_delete then
    delete from public.sessions s where s.tenant_id is null and coalesce(s.revoked_ms, s.expires_ms) < cut;
    delete from public.notices x where x.at_ms < cut and not exists (select 1 from public.memberships m join public.tenant_settings ts on ts.tenant_id = m.tenant_id
      where m.user_id = x.user_id and jsonb_typeof(ts.retention -> 'security' -> 'hold') = 'object');
    delete from public.csp_reports c where c.last_ms < cut;
    delete from public.kv where expires_ms is not null and expires_ms < now_ms;
    plat := jsonb_set(plat, '{deleted}', 'true'::jsonb);
    deleted_total := deleted_total + (plat ->> 'sessions')::int + (plat ->> 'notices')::int + (plat ->> 'cspReports')::int + (plat ->> 'expired')::int;
  end if;

  run_id := 'PR-' || to_char(to_timestamp(now_ms / 1000.0) at time zone 'UTC', 'YYYYMMDD-HH24MISS') || '-' || substr(md5(random()::text), 1, 6);
  report := jsonb_build_object('id', run_id, 'at', now_ms, 'mode', case when p_delete then 'delete' else 'report' end,
    'due', due_total, 'deleted', deleted_total, 'companies', companies, 'platform', plat, 'files', cardinality(files));
  insert into public.platform_records (kind, id, tenant_id, data, version, created_ms, updated_ms, updated_by)
    values ('purge-run', run_id, null, report, 1, now_ms, now_ms, null);
  insert into public.audit_log (at_ms, actor, action, target, cat, space, ip, tenant_id, actor_id)
    values (now_ms, 'System', 'retention.purge.run', run_id || ': ' || case when p_delete then 'delete' else 'report only' end || '; ' || due_total || ' past their period, '
      || deleted_total || ' deleted, ' || cardinality(files) || ' file(s) to remove', 'Data', 'admin', 'system', null, null);
  return report || jsonb_build_object('paths', to_jsonb(files));
end $$;

revoke all on function public.retention_purge(boolean) from public, anon, authenticated, service_role;
grant execute on function public.retention_purge(boolean) to selvara_app;

notify pgrst, 'reload schema';
