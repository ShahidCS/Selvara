-- How Supabase Auth stores passwords and authenticator secrets, measured on this project (gap G5: VC-31 and VC-32 of ADR-006; schema
-- version 45). Run after 0044, in each project (staging first), BEFORE deploying the code that needs schema 45 (the server refuses an older
-- database: SCHEMA_OUTDATED). Safe to run more than once, and while the previous release is live: it adds one read-only function.
--
--   * VC-31: the vendor's pages confirm bcrypt but not its cost factor. A bcrypt hash carries its own cost in its prefix ($2a$10$...), so the
--     cost actually used can be counted without reading anything secret.
--   * VC-32: the vendor's pages do not say whether hosted TOTP secrets are encrypted at rest. Supabase Auth writes an encrypted secret as a
--     JSON envelope ({"key_id":...,"alg":...,"data":...}) and a plain one as base32 (A-Z, 2-7). The shape of each verified TOTP secret is counted.
--   * Counts only: the function never returns a hash, a secret, a user id or an email. Platform super admins only (it reads auth tables that
--     no company role can). If the auth tables cannot be read by this function's owner, it says so instead of failing.

insert into public.schema_version (version, name, applied_ms) values (45, '0045_credential_storage_check', (extract(epoch from now()) * 1000)::bigint)
on conflict (version) do nothing;

create or replace function public.platform_credential_storage()
returns table (kind text, shape text, n bigint)
language plpgsql stable security definer set search_path = public, pg_temp as $$
begin
  if public.app_platform_role() is distinct from 'super' then raise exception 'platform super admins only' using errcode = '42501'; end if;
  begin
    return query
      select 'password'::text,
        case when u.encrypted_password ~ '^\$2[abxy]\$[0-9]{2}\$' then 'bcrypt-' || substr(u.encrypted_password, 5, 2)
             when u.encrypted_password like '$argon2id$%' then 'argon2id' else 'other' end,
        count(*)::bigint
      from auth.users u where coalesce(u.encrypted_password, '') <> '' group by 2;
  exception when insufficient_privilege or undefined_table or undefined_column then
    return query select 'password'::text, 'unreadable'::text, 0::bigint;
  end;
  begin
    return query
      select 'totp'::text,
        case when coalesce(f.secret, '') = '' then 'none'
             when f.secret ~ '^\s*\{' and f.secret ~ '"alg"' and f.secret ~ '"data"' then 'encrypted'
             when upper(f.secret) ~ '^[A-Z2-7]+=*$' then 'plain' else 'unrecognised' end,
        count(*)::bigint
      from auth.mfa_factors f where f.factor_type::text = 'totp' and f.status::text = 'verified' group by 2;
  exception when insufficient_privilege or undefined_table or undefined_column then
    return query select 'totp'::text, 'unreadable'::text, 0::bigint;
  end;
end $$;

revoke all on function public.platform_credential_storage() from public, anon, authenticated, service_role;
grant execute on function public.platform_credential_storage() to selvara_app;
