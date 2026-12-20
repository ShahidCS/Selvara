# ADR-006: Identity: Supabase Auth, per-tenant SAML/OIDC, SCIM 2.0 built in Selvara

| | |
|---|---|
| Status | **Accepted** (owner, 2026-11-24, OD-19). Amended (rev P5c); owner re-acceptance pending (RA3-02). |
| Date | 2026-11-23; amended 2026-12-09 (rev P5c: Supabase Auth facts read on the vendor pages, VC-06) |
| Workstream | 2E (detail in `2E-iam.md` E-10..E-28, E-50..E-58) |
| Related | ADR-001 (schema per tenant), ADR-002 (router), ADR-010 (control plane), ADR-014 (custom roles); spine S2, S3, S5; VC-06, VC-29, VC-31, VC-32, A-40, A-41, ADR-020 (rev P5c) |

## Context

- The owner keeps Supabase Auth (Q-15) and needs customer SSO (SAML and OIDC) and SCIM (Q-14). Today: Supabase Auth for password and TOTP; Selvara-held passkeys (platform staff), recovery codes and server sessions (`__Host-sv`), with one active company per session (D1). No SSO or SCIM.
- Spine S3 requires the tenant to come from a server-side session record verified before routing.
- Supabase facts relevant here. Rev P5c: read on the vendor pages on 2026-12-09 (Confirmed, not tested), replacing the earlier "to verify" list:
  - SAML 2.0 SSO is offered on **Pro and above** (Pro and Team: 50 SSO monthly active users included, then USD 0.015 each); not on Free.
  - Custom OIDC providers are GA: up to 3 on Free, unlimited on Pro and above. They remain project-wide, so per-tenant OIDC stays with Selvara as relying party (decision 2).
  - MFA factors documented: **TOTP and phone only**. Phone MFA is a paid add-on (USD 75 a month for the first project). No WebAuthn MFA factor is documented, and no recovery codes. **A-40 holds.**
  - Passkeys in Supabase Auth are **pre-GA** (the guide says "experimental"; the changelog says Beta).
  - Auth Hooks (including the Custom Access Token Hook) are Beta, outside the Enterprise SLA (ADR-020).
  - Passwords are hashed with bcrypt; the cost factor is not stated on the docs (VC-31). The docs say nothing on how hosted TOTP secrets are protected at rest (VC-32).
  - Revoked sessions' access tokens stay valid until expiry (unchanged; decision 1 keeps Selvara's own session as the control).
- Regulated buyers (banks, health) expect enforced SSO, JIT and SCIM deprovisioning, and phishing-resistant MFA for administrators.

## Options considered

| Option | Description | Pros | Cons |
|---|---|---|---|
| A | Supabase Auth only: Supabase sessions as app sessions; SAML via Supabase; OIDC via Supabase custom providers; no SCIM | Least code | OIDC per tenant does not scale (project-wide providers, small limit); tenant binding not in Supabase session; revocation lag of access tokens; no recovery codes; SCIM missing (requirement unmet) |
| B (recommended) | Supabase Auth as **credential verifier** (password, TOTP, SAML); Selvara **server session** bound to tenant; Selvara-built **OIDC relying party** per tenant; Selvara-built **SCIM 2.0** server; Selvara passkeys and recovery codes | Keeps Supabase Auth (owner); tenant binding and immediate revocation in one server record; unlimited per-tenant OIDC; SCIM semantics fit memberships and four-eyes; continues v0.2.5 design | Selvara owns more security-critical code (OIDC RP, SCIM, WebAuthn): needs careful libraries, tests and pen-testing; two identity stores to keep linked |
| C | External identity broker (managed SSO/SCIM vendor or self-hosted IdP) in front of Supabase Auth | Mature SAML/OIDC/SCIM; less own code | New subprocessor holding identity data; cost per connection; another failure domain; Supabase Auth reduced to a user table; conflicts with "keep Supabase Auth" intent |
| D | Replace Supabase Auth with a self-hosted or managed IdP | One full-featured identity system | Contradicts Q-15; migration of existing auth code; larger operational burden for a team of two |

## Decision

Option **B**.

1. Supabase Auth verifies passwords, TOTP and SAML assertions; Selvara issues an opaque server session recorded in `control.sessions` (tenant, membership, role, auth method, AAL, step-up, elevation) and checks it on every request (E-10, E-20..E-23). Sessions, memberships and tenant status are never cached; only static routing fields are cached, ≤30 s (R2-01). The tenant-facing `app` deployment resolves sessions through `cp_tenant_api` functions and holds no `cp_rw` grant (R2-03). Supabase tokens never reach the browser. (rev P3)
2. SAML per tenant through Supabase SSO providers (SP-initiated only, signed assertions). OIDC per tenant with Selvara as relying party (code + PKCE + nonce), linking to the same Supabase user id.
3. A connection authenticates only emails in that tenant's verified domains (DNS TXT). Enforcement modes off / domain / all, with up to two exempt break-glass admins.
4. JIT provisioning off by default; never to a privileged role without four-eyes. "Privileged role" has one definition (DA-08, E-33d): `admin`, `owner`, and any custom role holding any admin-only permission; `analyst` is not privileged. (rev P3)
5. SCIM 2.0 (`/scim/v2`, RFC 7643/7644) built in Selvara with per-tenant hashed tokens (four-eyes to create); deprovisioning suspends the membership and revokes sessions immediately; deletion removes the membership and, if no other membership exists, the identity. SCIM assigns only non-privileged roles; a privileged assignment needs in-app four-eyes (`team.role`, DA-08). SCIM cannot remove the last two Active admins, and admin or bulk deactivations are held for review (E-55). (rev P3)
6. Identity ownership (`home_tenant_id`) limits what one tenant can do to a person who also belongs to other tenants.
7. Passkeys mandatory for platform staff and required again at elevation start.
8. **Rev P5c (VC-06, A-40).** Passkeys, WebAuthn and recovery codes stay Selvara-side while Supabase passkeys are pre-GA and Supabase documents no WebAuthn MFA factor or recovery codes. Phone MFA is not used. TOTP stays with Supabase Auth only if VC-32 confirms how hosted TOTP secrets are protected; otherwise the AG-14 fallback applies (Selvara verifies TOTP with seeds encrypted under the platform DEK, 2F F-K-31), which changes decision 1 for TOTP.

**Fallback:** (rev P5c: SAML is available on Pro and Team, so the plan condition below does not apply at launch; the provider-limit condition stays to be watched) if Supabase SAML is unavailable on the chosen plan or limits the number of providers below the tenant forecast, Selvara implements the SAML SP itself (same pattern as OIDC), keeping Supabase Auth for passwords and TOTP. If that is judged too risky, Option C is the fallback with a recorded subprocessor review.

## Consequences

- New control-plane tables: `sessions`, `passkeys`, `recovery_codes`, `invitations`, `join_requests`, `sso_connections` (+ domains), `scim_tokens`; column `identities.home_tenant_id` (spine deviation SD-E1/SD-E3).
- Spine S3 step 1 is read as "the Selvara session bound to the Supabase user id" (SD-E2).
- New endpoints: `/api/v1/account/sso/*`, `/api/v1/settings/sso*`, `/scim/v2/*` (2C).
- New jobs: domain re-verification, SSO certificate expiry, SCIM side-effects propagation (D-79, D-80).
- Front end: SSO discovery on the sign-in screen; Single sign-on tab in Team; tenant-switch prompts when a target tenant enforces SSO.

## Security and privacy implications

- Positive: immediate revocation; tenant binding cannot be influenced by the client; enforced SSO and SCIM deprovisioning close leaver gaps; passkeys at elevation.
- Risks: own OIDC RP and SCIM code (mitigated by vetted libraries, conformance tests and pen-test scope); cross-tenant effects of a shared identity (R-36, mitigated by verified-domain binding and identity ownership); IdP MFA trust (default Selvara second factor unless the IdP asserts MFA).
- Personal data: identities (email, name) stay in the control plane (A-05, legal review pending); `control.identities.email` is E1 under the platform KEK with an HMAC blind index for lookup (DA-05, rev P3); SCIM attributes limited to name, email, department, manager; group names stored only as mapping keys; SAML/OIDC raw assertions are never stored (only issuer, subject, timestamp, assertion id hash for replay prevention, 24 h).
- Logging: tokens, assertions and SCIM bearer values are redacted from logs.

## Verification (Phase 4)

| ID | Check |
|---|---|
| V-006-1 | Test: a session for tenant A, with any header or body naming tenant B, only ever reaches `t_<A>` (router assertion E-23). |
| V-006-2 | Test: revoking a session (sign-out, SCIM `active=false`, membership removal, tenant suspension) fails the next request, with the routing cache warm (no session, membership or tenant-status cache, R2-01) (rev P3). |
| V-006-3 | SAML: unsigned assertion, wrong audience, replayed assertion id, IdP-initiated response: all refused. OIDC: wrong `nonce`, `aud`, `iss`, expired token, unverified email outside verified domains: all refused. |
| V-006-4 | A connection asserting an email outside its verified domains is refused. |
| V-006-5 | SCIM conformance suite (RFC 7644 behaviours used) passes; group mapping to a privileged role (E-33d) creates an approval, not a role; mapping to `analyst` applies directly (DA-08) (rev P3). |
| V-006-6 | Tenant switch to an SSO-enforced tenant from a password session returns `sso_required`; session id rotates on switch. |
| V-006-7 | Platform elevation without a fresh passkey assertion is refused. |
| V-006-8 | Documentation check closes A-40/A-41 (Supabase SAML plan and limits, MFA factors, recovery codes). Rev P5c: documentation read on 2026-12-09 (see Context); A-40 holds. Still open: the SAML provider limit per project (A-41), VC-31 cost factor and VC-32 TOTP secret protection, which need Supabase support or a test. |
| V-006-9 | (Gap G5, 2026-12-19) VC-31 and VC-32 are measured on each project instead of asked of the vendor: migration 0045 `platform_credential_storage()` counts password hashes by bcrypt cost and verified TOTP secrets by stored shape (counts only), shown to platform super admins in Admin Console › Platform Security. VC-31 holds at cost 10 or more (ASVS 2.4.4 minimum). VC-32 holds only if every secret is encrypted; if any is plain, decision 8's AG-14 fallback applies, which re-enrols every person and is an owner decision. |

## Revision notes

| Rev | Date | Change | Source |
|---|---|---|---|
| P5c | 2026-12-09 | Context replaces the "to verify" Supabase list with the vendor-page results of 2026-12-09 (SAML on Pro and Team; custom OIDC GA; MFA TOTP and phone only; passkeys pre-GA; Auth Hooks Beta). Decision 8 added: Selvara-side passkeys, WebAuthn and recovery codes stay (A-40 holds); phone MFA not used; TOTP depends on VC-32. Fallback and V-006-8 annotated. Option B is unchanged; the owner re-accepts the amended text (RA3-02). Note: Supabase SAML on Pro means the Team uplift for SAML may be unnecessary (2H H-C recompute); Selvara's own plan rule (SSO Enterprise-only, ADR-020) is unaffected. | VC-06, VC-29, VC-31, VC-32; A-40; assumptions-log second and third passes; P5-crosscheck-2026-12-09 Part 1 |
| G5 | 2026-12-19 | V-006-9 added: VC-31 and VC-32 measured on the project (migration 0045) rather than left to a vendor answer. Decision 8 unchanged: TOTP stays with Supabase Auth while the measurement shows every secret encrypted. | Gap G5 |
