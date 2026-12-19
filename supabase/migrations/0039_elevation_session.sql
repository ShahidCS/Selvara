-- Platform elevation bound to the session that started it (phase 4a; ROLE_JOURNEYS_REVIEW.md section 1.1 item 4, gaps P1 and P2; schema
-- version 39).
--
--   * elevations.session_hash: a keyed hash of the session that started a platform elevation (never the session id itself). The server
--     answers an elevated request only from that session: the same person signed in elsewhere is not elevated there. A support session
--     (tenant_id set) is not changed by this migration.
--   * An elevation started before this migration has no session_hash and is not accepted by the server: it runs out within its 60 minutes,
--     and the person elevates again (deny by default).
--   * The database functions keep checking that the caller holds a live elevation (0006); the session is checked by the server.
--
-- Safe to run twice.

insert into public.schema_version (version, name, applied_ms) values (39, '0039_elevation_session', (extract(epoch from now()) * 1000)::bigint)
on conflict (version) do nothing;

alter table public.elevations add column if not exists session_hash text;
do $$ begin
  alter table public.elevations add constraint elevations_session_hash_len check (session_hash is null or length(session_hash) = 64);
exception when duplicate_object then null; end $$;
