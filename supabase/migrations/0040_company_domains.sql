-- Verified email domains per company, SSO phase S1 (docs/architecture/SSO_SCIM_PLAN.md section 4.1, DECISIONS.md "Single sign-on and SCIM";
-- schema version 40). Run after 0039, in each project (staging first), BEFORE deploying the code that needs schema 40 (the server refuses an
-- older database: SCHEMA_OUTDATED). Safe to run more than once, and while the previous release is live: it adds one table the previous
-- release never reads.
--
--   * A company admin adds a domain; the server makes a random challenge and the admin publishes it as a TXT record at
--     _selvara-challenge.<domain>. Verify looks the record up (the server, Node's resolver) and marks the domain Verified.
--   * One domain is verified by one company at most: the partial unique index below refuses a second Verified row for the same domain, whatever
--     company it belongs to (row level security hides the other company's row from the server, so only the database can enforce this). The
--     server answers that refusal with "verified by another company; contact Selvara support". Pending claims by several companies may coexist.
--   * The scheduler (job 22) checks each Verified domain again every 7 days; 3 failures in a row mark it Unverified and the admins are told.
--   * Single sign-on (S2) and SCIM (S4) accept only addresses in the company's Verified domains.
--
-- Who may do what: the company's members may read its domains (the sign-in and the screens); its active admins write them through the server,
-- and the scheduler (no person: app.user_id empty) records re-checks. Nobody else reads or writes them.

insert into public.schema_version (version, name, applied_ms) values (40, '0040_company_domains', (extract(epoch from now()) * 1000)::bigint)
on conflict (version) do nothing;

create table if not exists public.company_domains (
  tenant_id uuid not null references public.tenants (id),
  id text not null check (id ~ '^DOM-[A-Za-z0-9_-]{6,16}$'),
  domain text not null check (length(domain) between 4 and 253 and domain ~ '^([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$'),
  challenge text not null check (challenge ~ '^[A-Za-z0-9_-]{20,64}$'),
  status text not null default 'Pending' check (status in ('Pending', 'Verified', 'Unverified')),
  created_by uuid,
  created_by_name text not null check (length(created_by_name) between 1 and 200),
  created_ms bigint not null,
  verified_ms bigint,
  last_check_ms bigint,
  failures integer not null default 0 check (failures between 0 and 10),
  updated_ms bigint not null,
  primary key (tenant_id, id),
  unique (tenant_id, domain),
  check (status <> 'Verified' or verified_ms is not null)
);
-- First verified wins: a domain is Verified in one company at most.
create unique index if not exists company_domains_verified_once on public.company_domains (domain) where status = 'Verified';
-- The scheduler's re-check reads the verified domains of each company.
create index if not exists company_domains_tenant_status on public.company_domains (tenant_id, status);

alter table public.company_domains enable row level security;
drop policy if exists app_company_domains_read on public.company_domains;
create policy app_company_domains_read on public.company_domains for select to selvara_app using (
  tenant_id = public.app_tenant() and (public.app_user() is null or exists (
    select 1 from public.memberships m where m.tenant_id = company_domains.tenant_id and m.user_id = public.app_user() and m.status = 'Active')));
drop policy if exists app_company_domains_write on public.company_domains;
create policy app_company_domains_write on public.company_domains for all to selvara_app using (
  tenant_id = public.app_tenant() and (public.app_user() is null or exists (
    select 1 from public.memberships m where m.tenant_id = company_domains.tenant_id and m.user_id = public.app_user() and m.status = 'Active' and m.role = 'admin')))
  with check (
  tenant_id = public.app_tenant() and (public.app_user() is null or exists (
    select 1 from public.memberships m where m.tenant_id = company_domains.tenant_id and m.user_id = public.app_user() and m.status = 'Active' and m.role = 'admin')));
revoke all on public.company_domains from public, anon, authenticated;
grant select, insert, update, delete on public.company_domains to selvara_app;
grant select on public.company_domains to service_role;

notify pgrst, 'reload schema';
