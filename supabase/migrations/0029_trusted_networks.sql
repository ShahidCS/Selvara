-- Trusted office networks per company (GAP-064, owner decision 13; CONTROLS AUTH-07, SOD_MATRIX section 12). Run after 0028, in each project
-- (staging first), BEFORE deploying the code that needs schema 29 (the server refuses an older database: SCHEMA_OUTDATED). Safe to run more
-- than once, and while the previous release is live: it adds one column with a default and its check, which the previous release never reads.
--
-- tenant_settings.trusted_nets holds the company's trusted networks, each approved by a second company admin:
--   [ { "id": "TN-…", "net": "203.0.113.0/24", "label": "Head office", "requestedBy": "<name>", "approvedBy": "<names>", "at": <ms> } ]
-- A request waits in the company approvals engine (kind team-network) until a different company admin approves it; the approval writes the entry
-- here in the same transaction. Removing one is immediate. The server checks the rules (src/lib/trustedNets.ts); the database keeps the value
-- an array of at most 20 entries, each an exact IPv4 address or one /24 network written without leading zeros, with an id and an office name.
--
-- Who may do what (unchanged): the company's admins change it through the server (tenant_settings policies of 0004). At sign-in the server reads
-- the networks of the companies the person is an active member of (the member policy of 0004), and a network exempts only that company's
-- members from the network block and the challenge step. Before this there was one platform-wide key that nothing wrote.

insert into public.schema_version (version, name, applied_ms) values (29, '0029_trusted_networks', (extract(epoch from now()) * 1000)::bigint)
on conflict (version) do nothing;

alter table public.tenant_settings add column if not exists trusted_nets jsonb not null default '[]'::jsonb;

create or replace function public.valid_trusted_nets(n jsonb) returns boolean language sql immutable set search_path = pg_catalog as $$
  select jsonb_typeof(n) = 'array' and jsonb_array_length(n) <= 20 and not exists (
    select 1 from jsonb_array_elements(n) as e(v)
    where jsonb_typeof(v) <> 'object'
      or jsonb_typeof(v -> 'id') is distinct from 'string' or length(v ->> 'id') not between 1 and 40
      or jsonb_typeof(v -> 'label') is distinct from 'string' or length(v ->> 'label') not between 1 and 60
      or jsonb_typeof(v -> 'net') is distinct from 'string'
      or not ((v ->> 'net') ~ '^((25[0-5]|2[0-4][0-9]|1[0-9][0-9]|[1-9]?[0-9])\.){3}(25[0-5]|2[0-4][0-9]|1[0-9][0-9]|[1-9]?[0-9])$'
           or (v ->> 'net') ~ '^((25[0-5]|2[0-4][0-9]|1[0-9][0-9]|[1-9]?[0-9])\.){3}0/24$')
  ) and (select count(distinct e ->> 'net') from jsonb_array_elements(n) as e) = jsonb_array_length(n)
$$;
alter table public.tenant_settings drop constraint if exists tenant_settings_trusted_nets_check;
alter table public.tenant_settings add constraint tenant_settings_trusted_nets_check check (public.valid_trusted_nets(trusted_nets));
