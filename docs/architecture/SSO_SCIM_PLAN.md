# Single sign-on (SAML, OIDC) and SCIM provisioning: delivery plan

| | |
|---|---|
| Status | **Owner decisions taken 2026-12-18** (section 9, `DECISIONS.md`). **S1 built** (verified domains, migration 0040, 2026-12-18). **S4 built** (SCIM Users, migration 0041, 2026-12-18). **S5 built** (SCIM Groups with role mapping, 2026-12-18; no migration). **S2b built first, OIDC** (owner's choice 2026-12-19: the shared S2 core with OpenID Connect as its first protocol; migration 0042: connections, Test, linking by email, the Selvara second factor after SSO, `sso.mfa`, the session's sign-in method). **S2 built** (SAML, 2026-12-19; no migration): through Supabase Auth's admin API with the server's service key, not the Management API, so no new secret is needed (D7 amended); the items of section 10 that only a real Supabase project shows wait for the S0 spike, before go-live. **S6 SSO hardening built** (2026-12-19; no migration): provider conformance tests, Entra and Google issuer rules, removing a connection, the customer guide. **S3 built** (2026-12-19; no migration): `sso.enforce` (four-eyes either way), break-glass admins, the company switch rule, `sso.jit` (Member only); certificate expiry notices wait for SAML (S2). The S0 spike needs the owner's Supabase access token (section 8); S2 follows. |
| Date | 2026-12-18 |
| Builds on | [ADR-006](backend-v2/adr/ADR-006-identity.md) (accepted, Option B; amendment P5c awaiting re-acceptance, RA3-02), [ADR-020](backend-v2/adr/ADR-020-service-levels-and-plan-tiers.md) (SSO and SCIM Enterprise-only; **changed by D1**: Professional and Enterprise), [2E-iam.md](backend-v2/phase2/2E-iam.md) section 4 (rules E-50 to E-58), [ROLE_JOURNEYS_REVIEW.md](ROLE_JOURNEYS_REVIEW.md) section 1.1 item 14 |
| Scope | The production server as it runs today (`front-end/src/server`, one Supabase Postgres database with row level security), not the backend-v2 control-plane target |

The rules below are drafts. Security, compliance and legal reviewers decide what ships; nothing here is a compliance determination.

## 1. Why

Selvara's buyers are regulated companies. Their security teams expect three things before rollout: people sign in with the company's identity provider (Entra ID, Okta, Google Workspace, Ping), leavers lose access the moment HR disables them, and administrators cannot bypass that. Today Selvara has none of it. Everyone signs in with an email, a password and an authenticator app (`README.md`: "SSO (SAML, OIDC), SCIM: Not implemented"). Offboarding is a manual step in People. The role journeys review lists this as item 14 of the top 15.

## 2. What already exists and is reused

| Piece | Where | Reused for |
|---|---|---|
| Selvara's own server session (`__Host-sv`), bound to one company, revocable at once | `core.ts`, `SessionRow`, `store.insertSession/updateSession` | Every SSO sign-in still ends in a Selvara session; Supabase tokens never reach the browser (ADR-006 decision 1) |
| Supabase Auth as the credential checker (password, authenticator app) | `AuthProvider` in `types.ts`, `supabase.ts` | Extended with SSO start and code exchange |
| Authenticator apps through Supabase MFA; passkeys and recovery codes on Selvara's side | `core.ts`, `PasskeyRow`, `RecoveryRow` | The Selvara second factor after SSO (default, section 4.4) |
| Complete offboarding: membership ends, sessions end, grants revoked, requests denied, owned records reassigned | `ws/people.ts` (`offboardIn`, session revocation at line ~152) | SCIM deactivate and delete |
| Hashed, expiring, shown-once secrets with four-eyes issuance | `ws/apikeys.ts` (API keys) | SCIM bearer tokens (same pattern) |
| Four-eyes approvals, platform-assisted approval | `ws/foureyes.ts`, `lib/approvals.ts`, phase 1 | Enabling enforcement, switching it off, SCIM tokens, privileged role mappings |
| Governance settings registry with plan-tier limits and platform locks | `lib/governance.ts`, migration 0035 | The company's SSO policy settings (section 4.6) |
| Scheduler | `server/scheduler.ts` | Domain re-verification, certificate expiry, SCIM token expiry |

## 3. What Supabase gives, and what it does not

Read on the vendor's pages on 2026-12-18 (the guide, the `signInWithSSO` reference, the Management API reference and the pricing page). Items marked "verify" need the spike in phase S0.

| Fact | Consequence for the plan |
|---|---|
| SAML 2.0 on Pro and above; 50 SSO monthly active users included, then USD 0.015 each | Cost is per SSO user; feeds the plan-gating decision (D1) |
| SAML connections can be created, read, updated and deleted through the Management API (`/v1/projects/{ref}/config/auth/sso/providers`), with a Supabase access token holding `auth_config_write` | Selvara can register each company's connection itself. It needs a **new secret** (a Supabase access token) set in the deployment, never in the repository (D7) |
| Number of SAML connections per project: not stated | Still assumption A-41; ask Supabase support before launch |
| `signInWithSSO` takes a domain or a connection id and returns the identity provider's URL; the browser comes back to our callback with a code that is exchanged for a session | Fits the existing pattern: exchange, read the user, check the rules, issue a Selvara session, sign the Supabase session out |
| IdP-initiated sign-in is not compatible with the code flow | Selvara uses the code flow only, so an unsolicited response fails at the callback. A "Selvara" tile in the company's IdP starts an SP-initiated sign-in instead |
| **No identity linking**: an SSO sign-in by `jo@acme.example` creates a separate Supabase user from her existing password account | **Selvara must link the SSO identity to the existing person itself** (section 4.3). Without it, the first SSO sign-in would look like a stranger and records would split across two ids |
| Email taken from `mail`, `email` or the claim URIs, else an emailAddress NameID; assertions without an email are refused; other attributes (names, groups) by an attribute mapping | The connection stores a mapping; role mapping comes from SCIM Groups (D3), not from sign-in assertions, so a role changes only through provisioning or an admin |
| Signed assertions: verified against the metadata certificate; whether unsigned assertions are refused is not stated | Verify in S0 (ADR-006 test V-006-3) |
| Single logout: not supported | Selvara ends its own session on sign-out; the IdP session is the company's |
| Custom OIDC providers are project-wide, not per company | Per-company OIDC: Selvara is the relying party with a vetted library (D2); after the token checks Selvara creates or finds the Supabase user through the admin API so every person keeps one id |

## 4. Design, mapped to today's server

### 4.1 Verified domains (E-50)

- A company adds a domain; Selvara shows a TXT record `_selvara-challenge.<domain>` with a random value; **Verify** looks it up (Node `dns.resolveTxt`). A weekly job re-checks; three failures unverify it and tell the admins.
- One domain belongs to one company; a second claim goes to platform staff with evidence. Free-mail and disposable domains are refused (`lib/emailDomains.ts` lists webmail domains and `server/disposable.ts` the disposable ones).
- A connection may sign in only emails in the company's verified domains (E-53). This stops a company's IdP from asserting a consultant's or another company's address.

### 4.2 Connections

- One connection per company in the first release, **SAML or OIDC** (D2).
- SAML: the admin pastes the IdP metadata URL or uploads its XML; Selvara registers it through the Management API with the company's verified domains and the attribute mapping, and shows the ACS URL and entity id to put in the IdP.
- OIDC: the admin gives the issuer URL (discovery document), client id and client secret; Selvara shows the redirect URL to register. The secret is sealed at rest with the existing secret-sealing helper (`ws/webhooks.ts` `seal`) and never shown again. Code flow with PKCE, `state` and `nonce`; ID token checked by signature (JWKS, cached at most an hour), `iss`, `aud`, `exp`, `iat` skew at most 5 minutes, `nonce`, and an email in a verified domain (E-52). MFA indication from `amr` or `acr`.
- States: Draft → Tested → Active → Disabled. **Test** signs the admin in through the connection without changing anyone's access, and shows what the IdP sent (email, names, whether it indicated MFA, groups) without storing the assertion.
- Certificate expiry from the metadata: notices at 30 and 7 days (scheduler job).

### 4.3 Sign-in and identity linking

1. The sign-in page asks for the email first. If its domain has an active connection, it offers **Continue with single sign-on** (required when enforced, section 4.5).
2. SAML: Selvara starts `signInWithSSO` for that connection with the code flow and a callback on Selvara's own origin, plus a `state` bound to the browser. OIDC: Selvara redirects to the IdP's authorisation endpoint itself.
3. On return: SAML, exchange the code, read the Supabase user and its SSO identity (issuer, subject), sign that Supabase session out; OIDC, exchange the code with the IdP and validate the ID token. Then apply the same rules:
   - the email's domain is a verified domain of the connection's company, otherwise refuse;
   - **linking**: Selvara keeps a link table `sso_identities (provider_id, subject) → profile id`. Found: that person. Not found: link to the Active profile with the same email **only if** the email is in the company's verified domain and that person is a member of that company; the link is audited and the person is told by email. Otherwise, JIT (section 4.5) or refuse;
   - the person's membership in that company is Active;
   - the MFA rule (section 4.4).
4. Issue the Selvara session with its auth method recorded (`password`, `passkey`, `sso`) and the connection id. Sessions created through a connection end when the connection is disabled or the membership is suspended.

Assertions and tokens are never stored or logged: only issuer, subject, time and a hash of the assertion id for replay checks (ADR-006).

### 4.4 Second factor with SSO (E-53b)

Company setting `sso.mfa`:
- `selvara` (recommended default): after SSO, the person still confirms with their authenticator app (or passkey). New SSO users enrol one at first sign-in, as every member does today.
- `idp`: trust the IdP's MFA, only when the connection test showed the IdP sends an MFA indication (SAML AuthnContext). A sign-in whose assertion lacks it falls back to the Selvara factor.
- Regulated tier: recommend locking to `selvara` for admins (D4).

### 4.5 Enforcement, break-glass and JIT (E-54, E-54a)

- `sso.enforce`: `off` (default), `domain` (anyone with a verified-domain email must use SSO), `all` (everyone, guests included). Turning it on or off is four-eyes. Turning it on is refused until the connection is Active and at least one admin has signed in through it. `all` is also refused while an active member is outside the verified domains, and while it is set nobody outside them is invited, added or let back in (owner decision 2026-12-29).
- While the plan does not include single sign-on the requirement pauses and the setting is kept; when the plan is back it applies again only once nobody would be locked out (owner decision 2026-12-29; draft for compliance review; SOD_MATRIX section 38).
- Break-glass: up to two named admins keep password + authenticator (passkey recommended). Each use alerts every admin and is audited.
- External Auditors and Vendor contacts are not affected by `domain` enforcement (their addresses are outside the verified domains).
- JIT (`sso.jit`, off by default): a first SSO sign-in by a verified-domain email with no membership creates one with the connection's default role, which must not be privileged (`admin`, `owner`). Privileged mappings create a pending role approval; the person starts as Member.
- Switching company (`POST auth/company`) into a company that enforces SSO, from a session that did not come through that company's connection, asks for SSO first (V-006-6).
- The other way round: a session that came through a company's connection enters another company only after the person confirms with their Selvara password and their own second step (owner decision of 2026-12-29), and is a password session from then on. Chosen while building, not part of that decision: the second step is one the account had before that sign-in (DECISIONS.md, P8), and new recovery codes and passkeys need the same for a person in several companies (SOD_MATRIX section 38, CONTROLS AUTH-24).

### 4.6 Settings, plan gating and who may change them

- New governance settings in `lib/governance.ts`: `sso.enforce`, `sso.mfa`, `sso.jit`, `sso.breakGlass`, `scim.enabled`, `scim.bulkHold` (default 20 changes in 10 minutes). Regulated defaults are stricter (for example `sso.mfa` = `selvara` locked for admins).
- Plan gating (D1, decided): SSO and SCIM on **Professional and Enterprise**. The server needs a real entitlement check on the company's plan (today plans live in `data/plans.json` and the demonstration only); Starter is refused with a clear message. ADR-020 is amended; Professional pricing absorbs Supabase's per-SSO-user charge above 50 a month.
- Who: the Company Owner, or an admin they delegate settings to (decision of 2026-12-18, D3 of the role review), with four-eyes as above.

### 4.7 SCIM 2.0 (E-55 to E-58)

- Endpoints under `/api/scim/v2`: `ServiceProviderConfig`, `Schemas`, `ResourceTypes`, `Users` (list with `filter=userName eq`, get, create, replace, patch, delete) and `Groups` (list, get, create, patch members, delete) (D3, decided).
- Group mapping: in Settings › Provisioning an admin maps an IdP group to a Selvara role and, optionally, duties. Mapping to a non-privileged role applies directly; to Admin or Company Owner it creates a pending role approval per person (the person stays Member until approved); External Auditor and Vendor contact cannot be mapped. A person in several mapped groups gets the highest non-privileged role. Groups set the role only of people in at least one group mapped to a non-privileged role; leaving every such group returns them to Member once (never removes them: deactivation is `active=false`), and a role an admin set for anyone else stays (owner decision, 2026-12-19). Unmapped groups are stored only as names, for mapping later. Changing a mapping is four-eyes, and its effect counts toward `scim.bulkHold`.
- Tokens: `scim_<id>_<secret>`, an HMAC stored, shown once, expiry at most 365 days, at most two active (rotation), optional source IP allow-list, issued with a second admin's approval (the API key pattern).
- Effects, all through existing code paths and audited with "SCIM" as the actor's channel:
  - create: link or create the person (verified-domain email only), membership as Member or the mapped non-privileged role, source `scim`;
  - `active=false`: the offboarding path (sessions end, grants revoked, requests denied, ownership reassigned);
  - `active=true`: membership restored as Member; a privileged role comes back only through approval;
  - delete: membership removed; the identity is erased only if it has no other membership (existing erasure path).
- Guards: SCIM never assigns Admin, Company Owner, External Auditor or Vendor contact; it cannot suspend or remove the last two active admins (`409`); deactivating an admin, or more than `scim.bulkHold` changes in 10 minutes, is held for an admin to review and notifies them (protects against a misconfigured IdP wiping the company).
- Identity ownership (E-56): a profile created by a company's SCIM or JIT in its verified domain belongs to that company; actions on the global identity (MFA reset, erasure) stay with platform staff when the person also belongs to other companies.

### 4.8 Screens

- Settings › **Single sign-on**: domains with their TXT record and status; the connection wizard (metadata, ACS URL and entity id to copy, attribute mapping, Test); enforcement, MFA rule, JIT and break-glass admins; certificate expiry.
- Settings › **Provisioning (SCIM)**: base URL, tokens (request, approve, open once, revoke), last sync, held changes to review.
- Sign-in: email first, then **Continue with single sign-on** or password, with clear errors ("Your company requires single sign-on").
- Team: each member shows how they joined (invited, SCIM, JIT) and their last sign-in method.
- Admin Console: which companies have SSO and SCIM on, for support.

## 5. Data changes (migrations 0040 to 0042, planned)

| Table or column | Purpose |
|---|---|
| `company_domains` (tenant, domain, challenge, verified_at, last_check, failures) | Verified domains; unique domain across companies |
| `sso_connections` (tenant, protocol, supabase_provider_id, status, mapping, cert_expires, default_role, created/approved by) | One per company at first |
| `sso_identities` (provider_id, subject, profile_id, linked_at, linked_how) | The link Supabase does not keep (section 4.3) |
| `scim_tokens` (tenant, token_id, hmac, label, expires, last_used, ip_allow, approval) | SCIM credentials |
| `scim_held_changes` | Changes held for review |
| `scim_groups` (tenant, external id, display name), `scim_group_members` | Groups pushed by the IdP |
| `scim_group_roles` (tenant, group id, role, duties, approved by) | Group to role mapping |
| `sso_connections` OIDC columns (issuer, client id, sealed secret, scopes) | OIDC connections |
| `memberships.source` (`invite`, `scim`, `jit`, `join`) | Where a membership came from |
| `sessions.auth_method`, `sessions.sso_connection_id` | Enforcement, revocation and display |
| `profiles.home_tenant_id` | Identity ownership (E-56) |

Row level security follows the existing pattern: every company table carries `tenant_id` and is reached only through the server's role. Writes happen inside the existing transactional unit of work with audit entries.

## 6. Security analysis (draft for the security review)

| Threat | Mitigation |
|---|---|
| A company's IdP asserts someone else's email (a consultant, another customer) | Email must be in that company's verified domains (E-53); linking only within the company |
| A domain claimed by the wrong company | DNS proof, one owner per domain, disputes through platform staff, weekly re-check |
| Account takeover by linking an SSO identity to an existing password account | Linking only for verified-domain emails of a current member of that company; audited; the person is emailed; existing sessions unaffected |
| Replay or forged assertion; IdP-initiated injection | Signature checked against metadata (Supabase); code flow with `state` bound to the browser; assertion id hash kept 24 hours; unsigned-assertion refusal verified in S0 |
| Open redirect after sign-in | The callback goes only to a fixed Selvara path, then to the person's start page (`landingPath`); no return address is taken from the request |
| Lockout after enforcement or an IdP outage | Break-glass admins; enforcement needs a successful SSO sign-in by an admin first; switching off is four-eyes, or platform-assisted when the company has one admin (**built** 2026-12-19, migration 0043: either direction, an elevated platform super admin decides) |
| Leaked SCIM token | Hashed at rest, shown once, expiry, IP allow-list, two-token rotation, revocation at once, never logged |
| A misconfigured IdP deactivates everyone | Last-two-admins guard, admin deactivations and bulk changes held for review |
| Privilege escalation through group mapping or JIT | Privileged roles never assigned directly; approval required |
| The SSO session outlives the IdP's decision | SCIM deactivation ends sessions at once; without SCIM, the idle and absolute session limits apply (state this to customers) |
| Logs or errors leak secrets | `Authorization` header and assertions redacted; SAML errors shown generically, detail only in the security log |

Penetration testing scope adds: the callback, linking, SCIM endpoints and the token lifecycle.

## 7. Delivery phases

| Phase | Content | Size | Depends on |
|---|---|---|---|
| S0 | Owner decisions (section 9). Spike on a Supabase Pro project with a test IdP (synthetic accounts only): Management API registration, code flow, attribute mapping, unsigned and replayed assertion handling, provider limit question to Supabase | S | Supabase access token for a test project |
| S1 | Verified domains: table, TXT check, weekly job, screens, audit (**done**: migration 0040, `lib/ssoDomains.ts`, `server/domains.ts`, Team & Rules › Single sign-on, job 22; the plan check reads the billing account, `server/entitlement.ts`) | S | none (built before S0: it does not use Supabase SSO) |
| S2 | SAML connection wizard and Test; SSO sign-in with linking and the Selvara second factor; auth method on sessions; no enforcement yet (**done** 2026-12-19 on the S2b core: `server/sso/saml.ts`, `protocol: "saml"` in `POST ws/sso/connection`, certificate expiry job 23; verified against a stand-in of Supabase Auth, the S0 spike confirms Supabase's side) | L | S1 |
| S2b | OIDC connections: relying party with the approved library, the same linking, MFA and session rules | (**done first**, 2026-12-19: `server/sso/oidc.ts`, `server/sso/connection.ts`, routes `auth/sso/start`, `auth/sso/callback`, `ws/sso/connection*`, `/sso/callback`, Team & Rules › Single sign-on; migration 0042; the shared core S2 needs for SAML is built with it) M | S2 |
| S3 | Enforcement, break-glass, company switch rule, JIT, `sso.mfa = idp`, certificate expiry notices, plan gating (**done** 2026-12-19 except the certificate notices, which are SAML only and come with S2: `server/sso/enforce.ts`, settings `sso.enforce` and `sso.jit`; `sso.mfa` and plan gating were built in S1 and S2b) | M | S2 |
| S4 | SCIM Users: tokens, endpoints, offboarding effects, guards, held changes (**done**: migration 0041, `lib/scim.ts`, `server/scim.ts`, Team & Rules › Provisioning, governance settings `scim.enabled` and `scim.bulkHold`) | L | S1 (independent of S2) |
| S5 | SCIM Groups with role mapping (D3) (**done**: `server/scimGroups.ts`, Team & Rules › Provisioning › Groups; groups and mappings are workspace records rather than the `scim_groups` tables of section 6; duties in a mapping added 2026-12-19: those that decide nothing apply directly, Compliance Lead, Risk Committee member and Internal Auditor are held per person for a duty request a second admin approves, toxic combinations are refused on Regulated) | M | S4 |
| S6 | Hardening: SCIM conformance with Entra ID and Okta test tenants, penetration test scope, customer setup guides, RBAC documents, SOD_MATRIX and CONTROLS entries (**SCIM part done** 2026-12-19: the Entra ID and Okta request sequences as conformance tests, which found and fixed an `emails` list in PATCH, errors outside SCIM's shape and the response type; reactivation restores the groups' role; customer guide `docs/guides/SCIM_SETUP.md` with the checklist for the real test-tenant runs; `docs/security/PENTEST_SCOPE_SSO_SCIM.md`. **SSO part done** 2026-12-19: conformance tests with the token and attribute shapes of Entra ID, Okta and Google (`tests/unit/sso-conformance.test.ts`), which led to refusing Entra's shared issuers (`common`, `organizations`, `consumers`) and requiring Google's Workspace domain claim (`hd`) in a verified domain; removing a connection that is off (`POST ws/sso/connection/remove`); a closed company's SAML provider removed from Supabase Auth; customer guide `docs/guides/SSO_SETUP.md` with the checklist for real tenants; pentest cases T24 and T25. The runs against real Entra ID, Okta and Google tenants wait for test tenants) | M | S2 to S4 |

S2 and S4 can run in parallel once S1 is done. Each phase ships behind the plan entitlement and the settings defaults (off), with unit tests through the in-memory stand-ins (a fake SSO adapter beside `MemoryAuth`), database tests for row level security and the unique-domain rule, and end-to-end tests through the API test server.

## 8. Approvals and configuration needed outside the code

- **No new secret** (S2): SAML providers are registered through Supabase Auth's admin API with the existing `SUPABASE_SERVICE_ROLE_KEY`. The owner turns SAML 2.0 on in each Supabase project and adds `<site>/sso/callback` to its redirect URLs (docs/guides/SUPABASE.md section 3).
- **Supabase plan**: Pro or above; SAML SSO users above 50 a month are billed (USD 0.015 each). OIDC sign-ins through Selvara's own relying party are not Supabase SSO users.
- **ADR-020 amendment** for D1, and a pricing check for Professional.
- **New dependency** for OIDC (D2, decided): `openid-client` (MIT, maintained, no native code), **approved by the owner on 2026-12-18**; added in S2b, not before. Licence and advisory check when it is added; Dependabot manages its version.
- **Protected files**: none expected. If the IdP redirect needs a Content-Security-Policy change (`next.config.js`, `vercel.json`), that comes back to the owner for approval first.
- **Sub-processors**: none new for SAML through Supabase. Customer IdPs are the customer's own processors.
- **ADR-006 re-acceptance** (RA3-02), plus an amendment for the identity-linking finding of section 3.

## 9. Decisions (owner, 2026-12-18)

| ID | Question | Decision |
|---|---|---|
| D1 | Which plans get SSO and SCIM? | **Professional and Enterprise** (recommendation was Enterprise only; ADR-020 is amended) |
| D2 | Which protocols in the first release? | **SAML and OIDC together** (OIDC adds phase S2b and a new dependency) |
| D3 | SCIM scope | **Users and Groups with role mapping** (adds phase S5 to the first release) |
| D4 | Second factor after SSO | **Selvara's factor by default**; `idp` only when the IdP proves MFA; locked to Selvara for admins on Regulated |
| D5 | JIT provisioning | Off by default; when on, Member only (recommendation; not asked, change if needed) |
| D6 | Enforcement | Off by default; on needs four-eyes and a successful admin SSO sign-in; up to two break-glass admins (recommendation) |
| D7 | How connections are registered in Supabase | Automatically through the Management API with a deployment secret (recommendation). **Amended 2026-12-19 (S2):** Supabase Auth's own admin API (`/auth/v1/admin/sso/providers`) does the same with the service key the server already holds, so no Management API token is created; each provider has a dedicated scope (its own ACS URL and entity id) |
| D8 | Who configures | The Company Owner or a delegated admin; four-eyes for enforcement, SCIM tokens, group mappings and switching off (recommendation) |

## 10. Open items to verify

- A-41: SAML connections per Supabase project (ask Supabase support).
- Whether Supabase refuses unsigned assertions and replays (S0 spike, V-006-3).
- NameID formats accepted (the guide and the API reference differ).
- How the Supabase SSO user's identity data exposes the issuer and subject to the server (S0). Built from Supabase Auth's source (identity `sso:<provider id>`, `identity_data.iss` and `sub`); the spike confirms it.
- The ACS URL and entity id of a provider with a dedicated scope (`<auth URL>/auth/v1/sso/<id>/saml/acs` and `/saml/metadata`, derived as Supabase's code derives them; S0 confirms them on a project with a custom domain too).
- SSO conformance against real Microsoft Entra ID, Okta and Google tenants (checklist in docs/guides/SSO_SETUP.md section 9), with the same test tenants.
- SCIM conformance against real Microsoft Entra ID and Okta test tenants (checklist in docs/guides/SCIM_SETUP.md section 8); needs tenants the owner creates, with synthetic users.
- Token source addresses wider than `/24`, and IPv6 (docs/security/PENTEST_SCOPE_SSO_SCIM.md section 5).
- VC-31 and VC-32 from ADR-006 (password hashing cost, protection of authenticator secrets) are unaffected by this plan. Since gap G5 they are measured on each project (migration 0045, ADR-006 V-006-9); the results are recorded per project.
