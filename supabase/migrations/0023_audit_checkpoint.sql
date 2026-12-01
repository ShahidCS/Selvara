-- Signed audit checkpoint (CONTROLS LOG-05; owner-approved). Run after 0022, in each project (staging first). Safe to run more than once.
--
-- 0020 made verification compare the newest entry with the head in audit_chain and let a person check a head kept from an earlier export.
-- A database owner can still rewrite a chain and its head together; only heads kept outside the database detect that. The daily purge job
-- (Vercel Cron, app.system = 'retention-purge', src/server/checkpoint.ts) now reads every scope's head here, signs the list with an Ed25519
-- key the database never sees (AUDIT_CHECKPOINT_SIGNING_KEY, hosting environment only), and stores the signed checkpoint outside the
-- database (the private storage bucket, platform/audit-checkpoints/, and an email). Checking one later:
--   - audit_checkpoint_heads(): every scope that has a chain (the platform and each company): {scope, companyRef, n, hash}. The purge job
--     only (as close_company_delete in 0022): no person, platform flag, app.system = 'retention-purge'.
--   - platform_audit_checkpoint_check(heads): for each line of a checkpoint whose signature the server has verified, whether the chain still
--     contains that head (0020's audit_anchor_status) and whether the chain verifies up to it (audit_chain_status). Platform staff, every
--     scope. A company checks its own line with company_audit_check (0020); it never sees other companies' lines.
-- Reasons per line: ok, beyond-head, missing, hash-differs (as 0020), broken-before (the head is there, but the chain fails at or before
-- it: an entry up to the head was changed or removed), no-chain (the scope has no chain any more: a company deleted at the end of its
-- contract, 0022, or a scope that is not from this database).

insert into public.schema_version (version, name, applied_ms) values (23, '0023_audit_checkpoint', (extract(epoch from now()) * 1000)::bigint)
on conflict (version) do nothing;

-- Every scope's head, platform first, then the companies by their code. The purge job only.
create or replace function public.audit_checkpoint_heads() returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp as $$
begin
  if not (public.app_platform() and public.app_system() = 'retention-purge') then
    raise exception 'only the purge job' using errcode = '42501'; end if;
  return coalesce((
    select jsonb_agg(jsonb_build_object('scope', c.scope, 'companyRef', case when c.scope = 'platform' then 'platform' else coalesce(t.ref, c.scope) end,
        'n', c.n, 'hash', c.last_hash) order by (c.scope <> 'platform'), t.ref nulls last, c.scope)
      from public.audit_chain c left join public.tenants t on c.scope <> 'platform' and t.id::text = c.scope
     where c.n > 0), '[]'::jsonb);
end $$;

-- A signed checkpoint's lines against the chains as they are now. Platform staff. At most 10,000 lines.
create or replace function public.platform_audit_checkpoint_check(heads jsonb) returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp as $$
declare h jsonb; s text; n bigint; hs text; a jsonb; st jsonb; bad bigint; why text; cstat text; out jsonb := '[]'::jsonb;
begin
  if public.app_platform_role() is null then raise exception 'platform staff only' using errcode = '42501'; end if;
  if heads is null or jsonb_typeof(heads) <> 'array' or jsonb_array_length(heads) > 10000 then
    raise exception 'a checkpoint''s heads are a list of at most 10000 lines' using errcode = '22023'; end if;
  for h in select value from jsonb_array_elements(heads) loop
    if jsonb_typeof(h) <> 'object' or jsonb_typeof(h -> 'scope') <> 'string' or jsonb_typeof(h -> 'n') <> 'number' or jsonb_typeof(h -> 'hash') <> 'string'
      or length(h ->> 'scope') not between 1 and 64 or (h ->> 'n') !~ '^[0-9]{1,15}$' then
      raise exception 'each line is a scope, an entry number and a hash' using errcode = '22023'; end if;
    s := h ->> 'scope'; n := (h ->> 'n')::bigint; hs := h ->> 'hash';
    select status into cstat from public.tenants where s <> 'platform' and id::text = s;
    if not exists (select 1 from public.audit_chain where scope = s) then
      if n < 1 or hs !~ '^[0-9a-f]{64}$' then raise exception 'an exported head is an entry number and a 64-character SHA-256 hash' using errcode = '22023'; end if;
      out := out || jsonb_build_array(jsonb_build_object('scope', s, 'n', n, 'hash', hs, 'contained', false, 'reason', 'no-chain', 'companyStatus', cstat));
      continue;
    end if;
    a := public.audit_anchor_status(s, n, hs); -- refuses a malformed number or hash (22023)
    st := public.audit_chain_status(s);
    bad := (st ->> 'firstBad')::bigint; why := a ->> 'reason';
    if why = 'ok' and bad is not null and bad <= n then why := 'broken-before'; end if;
    out := out || jsonb_build_array(jsonb_build_object('scope', s, 'n', n, 'hash', hs, 'contained', why = 'ok', 'reason', why,
      'chain', jsonb_build_object('firstBad', bad, 'reason', st ->> 'reason'), 'companyStatus', cstat));
  end loop;
  return out;
end $$;

revoke all on function public.audit_checkpoint_heads(), public.platform_audit_checkpoint_check(jsonb) from public, anon, authenticated, service_role;
grant execute on function public.audit_checkpoint_heads(), public.platform_audit_checkpoint_check(jsonb) to selvara_app;

notify pgrst, 'reload schema';
