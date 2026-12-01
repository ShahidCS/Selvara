-- Structured audit entries (phase 2, WS7; owner decision D7). Run after 0023, in each environment (staging first, then production). Safe to
-- run more than once. There is one database per environment: row level security keeps each company to its own rows.
--
-- Until now an entry said what happened only in free text (`target`), so a record's history was found by matching its id at the start of
-- the text, and "on behalf of" was only words. Each entry may now also name, in columns:
--   record_kind, record_id   the record it is about (a workspace record kind such as 'evidence' or 'risk', and its id), so the server can
--                            serve one record's Activity from an index instead of searching text;
--   on_behalf_of             the person an approver acted for by delegation (their user id; the actor stays the person who acted);
--   changes                  what changed, field by field: {"status": {"from": "Open", "to": "Closed"}, "ownerId": {...}, ...}. People
--                            are named by their user id, never by name or email address; statuses, dates, severities and control ids by
--                            value. A field may hold free text a person wrote (a not-applicable justification, a review note).
--
-- Chain version 3 (new entries). The hash commits to the new columns too, so changing any of them breaks verification:
--   pii_hash = SHA-256(pii_salt || actor, target, ip, changes)                 (0014's salted hash, now also over `changes`)
--   hash     = SHA-256('v3', scope, n, prev, time, actor id, action, category, space, request id, basis,
--                      record_kind, record_id, on_behalf_of, pii_hash)
-- `changes` sits with the personal fields because it can hold free text that names a person. Erasing a person (audit_redact_person) may
-- therefore rewrite `changes` exactly as it rewrites `target` (their name becomes the pseudonym, their address "[erased address]"), drop
-- the salt, and the entry still verifies through pii_hash. The record, the delegation and the ids stay as they were: ids are pseudonymous
-- (the person's profile is pseudonymised by the erasure, 0015) and are what lets the record's history be followed.
--
-- Version 1 and 2 entries keep their hashes and verify exactly as before. They never carry the new columns: an older entry with any of
-- them set fails verification (nobody can attach a record or a change to an older entry without it being detected), and the insert trigger
-- always writes version 3.

insert into public.schema_version (version, name, applied_ms) values (24, '0024_audit_structured', (extract(epoch from now()) * 1000)::bigint)
on conflict (version) do nothing;

alter table public.audit_log add column if not exists record_kind text;
alter table public.audit_log add column if not exists record_id text;
alter table public.audit_log add column if not exists on_behalf_of uuid;
alter table public.audit_log add column if not exists changes jsonb;

do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'audit_log_record_ref' and conrelid = 'public.audit_log'::regclass) then
    alter table public.audit_log add constraint audit_log_record_ref check (
      (record_kind is null) = (record_id is null)
      and (record_kind is null or record_kind ~ '^[a-z][a-z0-9.-]{1,39}$')
      and (record_id is null or (length(record_id) between 1 and 160 and record_id !~ '[[:cntrl:]]')));
  end if;
  if not exists (select 1 from pg_constraint where conname = 'audit_log_changes' and conrelid = 'public.audit_log'::regclass) then
    alter table public.audit_log add constraint audit_log_changes check (changes is null or (jsonb_typeof(changes) = 'object' and pg_column_size(changes) <= 16384));
  end if;
end $$;

-- One record's entries, newest first, without reading the company's whole log.
create index if not exists audit_log_record on public.audit_log (tenant_id, record_kind, record_id, seq) where record_id is not null;

create or replace function public.audit_pii_hash_v3(salt bytea, actor text, target text, ip text, changes jsonb) returns text
language sql immutable set search_path = pg_catalog as $$
  select encode(sha256(salt || convert_to(concat_ws(chr(31), actor, target, ip, coalesce(changes::text, '')), 'UTF8')), 'hex')
$$;
create or replace function public.audit_hash_v3(scope_name text, n bigint, prev text, at_ms bigint, actor_id uuid, action text, cat text, space text,
  request_id text, basis text, record_kind text, record_id text, on_behalf_of uuid, pii_hash text) returns text
language sql immutable set search_path = pg_catalog as $$
  select encode(sha256(convert_to(concat_ws(chr(31), 'v3', scope_name, n::text, prev, at_ms::text, coalesce(actor_id::text, ''), action, cat, space,
    coalesce(request_id, ''), coalesce(basis, ''), coalesce(record_kind, ''), coalesce(record_id, ''), coalesce(on_behalf_of::text, ''), pii_hash), 'UTF8')), 'hex')
$$;

-- New entries: chain version 3 (as 0014's version 2, plus the structured columns).
create or replace function public.audit_log_chain() returns trigger language plpgsql security definer set search_path = public, pg_temp as $$
declare s text := coalesce(new.tenant_id::text, 'platform'); cur bigint; prev text;
begin
  insert into public.audit_chain (scope, n, last_hash) values (s, 0, repeat('0', 64)) on conflict (scope) do nothing;
  select n, last_hash into cur, prev from public.audit_chain where scope = s for update;
  new.chain_n := cur + 1;
  new.prev_hash := prev;
  new.hash_v := 3;
  new.redacted_ms := null;
  new.pii_salt := uuid_send(gen_random_uuid());
  new.pii_hash := public.audit_pii_hash_v3(new.pii_salt, new.actor, new.target, new.ip, new.changes);
  new.hash := public.audit_hash_v3(s, new.chain_n, new.prev_hash, new.at_ms, new.actor_id, new.action, new.cat, new.space, new.request_id, new.basis,
    new.record_kind, new.record_id, new.on_behalf_of, new.pii_hash);
  update public.audit_chain set n = new.chain_n, last_hash = new.hash where scope = s;
  return new;
end $$;
revoke all on function public.audit_log_chain() from public;

-- 0020's chain status, with version 3. The head checks, the reasons and the result are unchanged; audit_verify, the company and platform
-- checks and the signed checkpoint (0023) all call this function, so they verify version 3 entries too.
create or replace function public.audit_chain_status(scope_name text) returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp as $$
declare r record; prev text := repeat('0', 64); h text; cnt bigint := 0; last_n bigint := 0; last_h text := repeat('0', 64); hn bigint; hh text;
  bad bigint; why text;
begin
  for r in select * from public.audit_log where chain_n is not null and coalesce(tenant_id::text, 'platform') = scope_name order by chain_n loop
    if r.hash_v = 3 then
      if r.pii_hash is null or (r.pii_salt is not null and r.pii_hash is distinct from public.audit_pii_hash_v3(r.pii_salt, r.actor, r.target, r.ip, r.changes))
        or (r.pii_salt is null and r.redacted_ms is null) then bad := r.chain_n; why := 'entry'; exit; end if;
      h := public.audit_hash_v3(scope_name, r.chain_n, prev, r.at_ms, r.actor_id, r.action, r.cat, r.space, r.request_id, r.basis,
        r.record_kind, r.record_id, r.on_behalf_of, r.pii_hash);
    else
      -- versions 1 and 2 never carry the structured columns
      if r.record_kind is not null or r.record_id is not null or r.on_behalf_of is not null or r.changes is not null then bad := r.chain_n; why := 'entry'; exit; end if;
      if r.hash_v = 2 then
        if r.pii_hash is null or (r.pii_salt is not null and r.pii_hash is distinct from public.audit_pii_hash(r.pii_salt, r.actor, r.target, r.ip))
          or (r.pii_salt is null and r.redacted_ms is null) then bad := r.chain_n; why := 'entry'; exit; end if;
        h := public.audit_hash_v2(scope_name, r.chain_n, prev, r.at_ms, r.actor_id, r.action, r.cat, r.space, r.request_id, r.basis, r.pii_hash);
      else
        h := encode(sha256(convert_to(concat_ws(chr(31), scope_name, r.chain_n::text, prev, r.at_ms::text, coalesce(r.actor_id::text, ''),
          r.actor, r.action, r.target, r.cat, r.space, r.ip, coalesce(r.request_id, ''), coalesce(r.basis, '')), 'UTF8')), 'hex');
      end if;
    end if;
    if r.chain_n <> last_n + 1 then bad := last_n + 1; why := 'gap'; exit; end if;
    if r.prev_hash is distinct from prev or r.hash is distinct from h then bad := r.chain_n; why := 'entry'; exit; end if;
    prev := r.hash; last_n := r.chain_n; last_h := r.hash; cnt := cnt + 1;
  end loop;
  select n, last_hash into hn, hh from public.audit_chain where scope = scope_name;
  if bad is null then
    if hn is null then
      if last_n > 0 then bad := 1; why := 'no-head'; end if;
    elsif hn > last_n then bad := last_n + 1; why := 'head-ahead';
    elsif hn < last_n then bad := hn + 1; why := 'head-behind';
    elsif hh is distinct from last_h then bad := last_n; why := 'head-hash';
    end if;
  end if;
  return jsonb_build_object('firstBad', bad, 'reason', why, 'entries', cnt,
    'last', jsonb_build_object('n', last_n, 'hash', last_h), 'head', jsonb_build_object('n', coalesce(hn, 0), 'hash', coalesce(hh, repeat('0', 64))));
end $$;

-- Append-only, with 0022's two narrow exceptions. The redaction may now also rewrite `changes` of a version 3 entry (never of an older one,
-- which has none); the record, the delegation and every other column stay as they were.
create or replace function public.audit_log_append_only() returns trigger language plpgsql as $$
begin
  if tg_op = 'UPDATE' and coalesce(current_setting('app.audit_redact', true), '') = 'on'
    and old.hash_v in (2, 3) and old.pii_salt is not null and new.pii_salt is null and new.redacted_ms is not null
    and (old.hash_v = 3 or new.changes is not distinct from old.changes)
    and (new.seq, new.at_ms, new.action, new.cat, new.space, new.tenant_id, new.actor_id, new.request_id, new.basis, new.chain_n, new.prev_hash, new.hash, new.hash_v, new.pii_hash,
         new.record_kind, new.record_id, new.on_behalf_of)
      is not distinct from (old.seq, old.at_ms, old.action, old.cat, old.space, old.tenant_id, old.actor_id, old.request_id, old.basis, old.chain_n, old.prev_hash, old.hash, old.hash_v, old.pii_hash,
         old.record_kind, old.record_id, old.on_behalf_of)
  then return new; end if;
  if tg_op = 'DELETE' and old.tenant_id is not null and old.tenant_id::text = coalesce(current_setting('app.company_delete', true), '') then return old; end if;
  raise exception 'audit_log is append-only';
end $$;

-- 0014's erasure, over version 2 and 3 entries: where the person acted, their name becomes the pseudonym and their client address is
-- removed; any name or email address of theirs in the target, or in a version 3 entry's changes, is replaced (names by the pseudonym,
-- addresses by "[erased address]"). In `changes` the JSON-escaped forms are replaced, so the result stays valid JSON.
create or replace function public.audit_redact_person(person uuid, names text[], emails text[], pseudonym text) returns integer
language plpgsql security definer set search_path = public, pg_temp as $$
declare r record; t text; c text; x text; xe text; n integer := 0; terms text[];
begin
  if not public.app_elevated_super() then raise exception 'an elevated platform super admin is required' using errcode = '42501'; end if;
  if pseudonym !~ '^Former member · M-[0-9a-f]{6,16}$' then raise exception 'invalid pseudonym' using errcode = '22023'; end if;
  select coalesce(array_agg(v order by length(v) desc), '{}') into terms
    from unnest(coalesce(names, '{}') || coalesce(emails, '{}')) as v where length(trim(v)) >= 3;
  perform set_config('app.audit_redact', 'on', true);
  for r in select seq, hash_v, actor_id, actor, target, ip, changes from public.audit_log
    where hash_v in (2, 3) and pii_salt is not null
      and (actor_id = person or exists (select 1 from unnest(terms) as v
        where position(lower(v) in lower(target)) > 0 or (changes is not null and position(lower(v) in lower(changes::text)) > 0)))
    for update
  loop
    t := r.target; c := r.changes::text;
    foreach x in array terms loop
      t := regexp_replace(t, regexp_replace(x, '([.^$*+?()\[\]{}|\\-])', '\\\1', 'g'), case when position('@' in x) > 0 then '[erased address]' else pseudonym end, 'gi');
      if c is not null then
        xe := substr(to_json(x)::text, 2, length(to_json(x)::text) - 2);
        c := regexp_replace(c, regexp_replace(xe, '([.^$*+?()\[\]{}|\\-])', '\\\1', 'g'), case when position('@' in x) > 0 then '[erased address]' else pseudonym end, 'gi');
      end if;
    end loop;
    update public.audit_log set
      actor = case when r.actor_id = person then pseudonym else r.actor end,
      target = t,
      ip = case when r.actor_id = person then '' else r.ip end,
      changes = case when r.hash_v = 3 then c::jsonb else r.changes end,
      pii_salt = null,
      redacted_ms = public.app_now_ms()
    where seq = r.seq;
    n := n + 1;
  end loop;
  perform set_config('app.audit_redact', '', true);
  return n;
end $$;

revoke all on function public.audit_pii_hash_v3(bytea, text, text, text, jsonb),
  public.audit_hash_v3(text, bigint, text, bigint, uuid, text, text, text, text, text, text, text, uuid, text),
  public.audit_redact_person(uuid, text[], text[], text) from public, anon, authenticated, service_role;
revoke all on function public.audit_chain_status(text) from public, anon, authenticated, service_role, selvara_app;
grant execute on function public.audit_redact_person(uuid, text[], text[], text) to selvara_app;

notify pgrst, 'reload schema';
