# Setting up single sign-on with Microsoft Entra ID, Okta or Google Workspace

For company admins. SSO phase S6 (docs/architecture/SSO_SCIM_PLAN.md). This guide connects your identity provider to Selvara so that people in your company sign in through it, with OpenID Connect or SAML 2.0. To add and remove people automatically as well, set up provisioning too (docs/guides/SCIM_SETUP.md). The tenant ids, hosts and people below are examples.

## 1. Before you start

| Need | Where |
|---|---|
| The Professional or Enterprise plan | Billing |
| At least one **verified domain**: only addresses in your verified domains sign in through single sign-on | Team & Rules › Single sign-on |
| You are the Company Owner, or an admin the owner asked to manage settings | Team & Rules › Governance (delegates) |
| Everyone who will sign in this way is already an active member with their work address, or you turn on joining at the first sign-in (section 6) | Team & Rules › Team |
| Admin rights in your identity provider to add an application | Your identity provider |

Choose one protocol. OpenID Connect is simpler to set up; SAML suits companies that use it everywhere else. Selvara behaves the same with both: the same linking, second step, enforcement and break-glass rules.

## 2. Microsoft Entra ID

### 2a. OpenID Connect

1. In the Microsoft Entra admin center: **App registrations › New registration**. Name: Selvara. Supported account types: **Accounts in this organizational directory only (single tenant)**. Redirect URI: **Web**, the address Selvara shows as "Redirect address (OpenID Connect)" (for example `https://app.selvara.example/sso/callback`).
2. **Certificates & secrets › New client secret.** Copy the value at once: Entra shows it once. Note its expiry; renew it before then.
3. **Token configuration › Add optional claim › ID › email.** Without it Entra sends no email address and Selvara refuses the sign-in ("The identity provider sent no email address"). Selvara never uses `preferred_username` (the UPN): Entra does not verify it.
4. **Overview:** copy the Directory (tenant) id and the Application (client) id.
5. In Selvara, Team & Rules › Single sign-on › **Set up connection › OpenID Connect**:
   - Issuer: `https://login.microsoftonline.com/<tenant id>/v2.0`. Selvara refuses `common`, `organizations` and `consumers`: they accept accounts of every Microsoft tenant.
   - Client id: the Application (client) id. Client secret: the value from step 2.
6. Entra's v2.0 ID tokens do not say whether a second factor was used. With OpenID Connect, keep "Second step after single sign-on" on Selvara's own (the default). To trust Entra's MFA, use SAML (2b) with the MFA claim.

### 2b. SAML

1. **Enterprise applications › New application › Create your own application** (non-gallery). Name: Selvara.
2. **Single sign-on › SAML.** Entra asks for the Identifier and Reply URL before you have Selvara's: enter placeholders (for example `https://placeholder.example/selvara`), save, and come back in step 5.
3. **SAML Certificates:** copy the **App Federation Metadata Url**.
4. In Selvara, **Set up connection › SAML 2.0**, Metadata URL: the URL from step 3. Save. Selvara shows its **ACS URL (reply URL)** and **Entity id (audience)**.
5. Back in Entra, **Basic SAML Configuration**: Identifier (Entity ID) = Selvara's entity id; Reply URL (Assertion Consumer Service URL) = Selvara's ACS URL. Leave Sign on URL and Relay State empty.
6. **Attributes & Claims:** the defaults are enough (email address, given name, surname, display name). To trust Entra's MFA (section 5), add a claim named `http://schemas.microsoft.com/claims/authnmethodsreferences`, source attribute **user.authenticationmethodsreferences**.
7. **Users and groups:** assign the people (or groups) who use Selvara.

## 3. Okta

### 3a. OpenID Connect

1. **Applications › Create App Integration › OIDC - OpenID Connect › Web Application.** Grant type: Authorization Code. Sign-in redirect URI: Selvara's redirect address. Assignments: the people or groups who use Selvara.
2. Copy the Client ID and Client secret.
3. Issuer: your authorization server, for example `https://<your org>.okta.com/oauth2/default` (Security › API › Authorization Servers). The org authorization server, `https://<your org>.okta.com`, works too.
4. Okta reports the second factor in `amr` (`mfa`, `otp`, …), so "Trust the identity provider's second factor" works with Okta when your sign-on policy asks for one.

### 3b. SAML

1. **Applications › Create App Integration › SAML 2.0.** Okta asks for the Single sign-on URL and Audience URI first: enter placeholders, finish, then copy the **Metadata URL** (Sign On tab).
2. In Selvara, **Set up connection › SAML 2.0** with that Metadata URL. Save.
3. Back in Okta, General › SAML Settings: Single sign-on URL = Selvara's ACS URL (tick "Use this for Recipient URL and Destination URL"); Audience URI (SP Entity ID) = Selvara's entity id. Name ID format: **EmailAddress** or **Persistent**; never Transient (Selvara refuses it).
4. Attribute statements: `email` = user.email, `firstName` = user.firstName, `lastName` = user.lastName.

## 4. Google Workspace

### 4a. SAML (recommended for Google)

1. Admin console: **Apps › Web and mobile apps › Add app › Add custom SAML app.** Name: Selvara. On the next page copy the **IdP metadata** (download it).
2. In Selvara, **Set up connection › SAML 2.0**, paste the metadata XML. Save, then copy Selvara's ACS URL and entity id.
3. Back in Google: ACS URL and Entity ID = Selvara's. Name ID format: **EMAIL**, Name ID: Basic Information › Primary email. Attributes are optional.
4. **User access:** turn the app **ON** for the organizational units that use Selvara.

### 4b. OpenID Connect

Google's issuer, `https://accounts.google.com`, signs in every Google account in the world. Selvara accepts a Google sign-in only when Google says the account belongs to a Google Workspace in one of your verified domains (the `hd` claim). A personal Google account made with a work address is refused. Create the OAuth client in Google Cloud (APIs & Services › Credentials › OAuth client ID › Web application, with Selvara's redirect address); set the consent screen to **Internal**.

## 5. Test, turn on, and the second step

1. **Test connection.** You sign in at the identity provider; Selvara shows what it sent (email, name, whether a second factor was used) and changes nobody's access. A test that failed says why (section 8).
2. **Turn on single sign-on** (needs a test that passed in the last 30 days). The other admins are told.
3. **Second step after single sign-on** (Team & Rules › Governance, Identity): Selvara's authenticator app or passkey by default. "Trust the identity provider" skips it only when your test showed the provider reports a second factor and that sign-in used one; never for company admins on the Regulated plan. Loosening it needs a second admin.
4. Sign in yourself through single sign-on once: requiring single sign-on needs an admin's sign-in through it.
5. **People who approve privileged requests** need an authenticator app or a passkey in Selvara, even when your identity provider checks a second factor (BP-029). When you trust the provider's second factor, ask them to sign out, sign in again with single sign-on, and within 5 minutes open Your account › Security, add an authenticator app and then a passkey.

## 6. Requiring single sign-on, break-glass admins and joining at the first sign-in

- **Break-glass admins** (Team & Rules › Single sign-on): name one or two company admins who keep their password and second step for an outage of your identity provider. Give them passkeys. Every use is audited and every admin is told.
- **Require single sign-on** (Governance, Identity): for people in your verified domains, or for everyone. Every change needs a second admin; a company with one admin asks Selvara support, whose platform staff decide it. Outside auditors and vendor contacts are not affected by "people in your verified domains". When it comes into force, the people it covers who are signed in with their password are signed out at once (break-glass admins and single sign-on sessions stay); tell them before it is approved.
- **Requiring it for everyone** is refused while an active member has an address outside your verified domains, because that person could not sign in. The refusal names them, when it is asked for and again when it is approved: verify their domain, give them an account at a verified domain, end their membership, or choose "People in the verified domains" (the usual choice with outside auditors). While it is in force, nobody at an outside address can be invited, approved, resumed or provisioned; an invitation sent before waits until you change one or the other. A verified domain cannot be removed meanwhile if active members are in no other one.
- **When a break-glass admin leaves the role**: an admin who is suspended, given another role, offboarded or removed by the identity provider comes off the break-glass list at once. The change is never held up by it. If nobody is left on the list while single sign-on is required, the admin who made the change sees a warning and the other company admins get a notice: name another one at once.
- **If your plan stops including single sign-on** (draft for compliance review): the requirement pauses and your setting is kept. Governance and Team & Rules › Single sign-on show **Paused** and why, and people sign in with their password and second step. The rules about addresses outside your verified domains still apply, and you can still change the break-glass admins. When your plan includes single sign-on again, Selvara first checks whom the requirement would lock out. If nobody, it applies again and people signed in with their password are signed out. If somebody, it stays paused and your company admins get one notice with the names: verify their domain, give them an account at a verified domain, end their membership or name a break-glass admin, and it applies as soon as the last one is solved. "People in the verified domains" waits only for a break-glass admin.
- **Join at the first single sign-on** (Governance, Identity; off by default): someone in your verified domains with no membership joins as Member. Someone an admin removed or suspended never rejoins this way. With provisioning (SCIM) on, leave it off: provisioning adds people.

## 7. Changing or removing the connection, and the certificate

- Turn single sign-on off before changing the connection; any company admin can turn it off at once, and every session that came through it ends. A changed connection needs a new test. While single sign-on is set as required, turning it on again also needs a named break-glass admin and, for everyone, every active member in a verified domain.
- A different identity provider (another issuer or SAML entity id), or another protocol, is a new connection: people are linked again at their next single sign-on.
- **Remove connection** (when it is off) removes the connection and the links; for SAML it also removes your identity provider's registration, so the entity id can be used again.
- SAML: Selvara tells every company admin 30 and 7 days before your identity provider's signing certificate expires. With a metadata URL, the new certificate is picked up when the provider publishes it; with pasted XML, save the new metadata. Test again after a renewal.
- OpenID Connect: renew the client secret before it expires at the provider, then save it in Selvara (Change connection).

## 8. Troubleshooting

| Message | What to do |
|---|---|
| The identity provider sent no email address | Entra ID: add the optional `email` claim (2a step 3). SAML: release the email attribute, or use the EmailAddress Name ID format |
| This email address is not in one of the company's verified domains | Verify that domain in Selvara, or sign in with an address in a verified one |
| The identity provider says this email address is not verified | Verify the address at the identity provider |
| Google did not say this account belongs to your company's Google Workspace | Sign in with the Workspace account, not a personal Google account; verify the Workspace's primary domain in Selvara |
| There is no Selvara account for … in … | Add the person in Team & Rules › Team (or provision them, or turn on joining at the first sign-in) |
| Your Selvara account is already linked to another account at this identity provider | The person's account at the provider was re-created. Remove and set up the connection again, or contact Selvara support |
| Use your own Microsoft Entra tenant's issuer | Use `https://login.microsoftonline.com/<tenant id>/v2.0` |
| The sign-in service refused the metadata: … | Check the metadata URL opens without signing in, or paste the XML; the message names the problem |
| SAML: "already exists" | That identity provider is registered with Selvara for another company. Contact Selvara support |
| This sign-in has expired. Start again | Start again from Selvara's sign-in page in the same browser within 10 minutes. Starting from the identity provider's app tile is not supported: add a bookmark app that opens Selvara's sign-in page instead |

## 9. Conformance status

The token and attribute shapes of Entra ID (OpenID Connect v2.0 and SAML), Okta (OpenID Connect and SAML) and Google (OpenID Connect and Workspace SAML) are covered by `front-end/tests/unit/sso-conformance.test.ts`. The runs against real tenants wait for test tenants the owner creates, with synthetic users only. For each provider and protocol, check and record:

- [ ] The connection saves (metadata or discovery read) and the ACS URL, entity id or redirect address are accepted by the provider.
- [ ] Test passes, showing the email and name; the second-factor indication matches the sign-on policy.
- [ ] An existing member signs in and is linked (they get the email); a second sign-in uses the link.
- [ ] An address outside the verified domains, and an unassigned user, are refused.
- [ ] Starting from the provider's app tile (IdP-initiated) does not sign anyone in.
- [ ] Turning single sign-on off ends the sessions that came through it.
- [ ] SAML: an unsigned or modified assertion is refused (Supabase; plan section 10).
- [ ] SAML: the certificate notice appears for a certificate expiring within 30 days (a test application with a short-lived certificate).
