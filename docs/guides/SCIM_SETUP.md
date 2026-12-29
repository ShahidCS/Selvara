# Setting up provisioning (SCIM 2.0) with Microsoft Entra ID or Okta

For company admins. SSO phase S6 (docs/architecture/SSO_SCIM_PLAN.md). This guide connects your identity provider to Selvara so that it adds people, keeps their names up to date, removes their access when they leave, and, if you map groups, sets their role. Draft for review: the screens of your identity provider change; check them against its own documentation.

## 1. Before you start

| Need | Where |
|---|---|
| The Professional or Enterprise plan | Billing |
| At least one **verified domain**: everyone you provision must have an address in one | Team & Rules › Single sign-on |
| Provisioning switched on (`scim.enabled`; turning it on needs a second admin) | Team & Rules › Governance |
| Two company admins: the one who asks for the token, and another who approves it | Team & Rules › Team |
| You are the Company Owner, or an admin the owner delegated settings to | Team & Rules › Governance (delegates) |

## 2. Get a SCIM token

1. Team & Rules › Provisioning › **Request a token**. Give it a label (the identity provider's name), a lifetime (90, 180 or 365 days) and, optionally, the addresses it may be used from (see section 6).
2. Another company admin approves it in the same screen, under **Requests**.
3. Within 60 minutes of the approval, you (the requester) open it once with **Open token**. Copy it straight into your identity provider. Selvara keeps only a fingerprint of it; nobody can show it again. If you lose it, revoke it and request another.

You may have two active tokens, so a new token can replace the old one without a gap. Revoking a token stops it at once.

The screen shows the **SCIM base URL**: `https://<your Selvara address>/api/scim/v2`.

## 3. Microsoft Entra ID

1. Microsoft Entra admin center › Enterprise applications › **New application** › Create your own application › *Integrate any other application you don't find in the gallery (Non-gallery)*. If you already created an application for single sign-on, use that one.
2. In the application: **Provisioning** › Provisioning Mode **Automatic**.
   - Tenant URL: the SCIM base URL.
   - Secret Token: the SCIM token.
   - **Test Connection**. It should succeed. If it fails, see section 7.
3. **Mappings** › *Provision Microsoft Entra ID Users*:
   - `userName` must be the person's work email in a verified domain. Entra maps it from `userPrincipalName` by default. If your UPNs are not email addresses in a verified domain, map it from `mail` instead.
   - Selvara never changes a person's userName. If someone's address changes, Entra's update is refused (`mutability`) and Selvara support moves the address. Choose an attribute that does not change.
   - Selvara keeps `userName`, `externalId`, `name.givenName`, `name.familyName`, `displayName` and `active`. Others (title, department, manager, phone numbers) are accepted and ignored. You can remove their mappings.
   - Keep `active` mapped (Entra's default: `Switch([IsSoftDeleted], ...)`).
4. **Mappings** › *Provision Microsoft Entra ID Groups*: only if you will map groups to roles (section 5). Keep `displayName`, `externalId` (from `objectId`) and `members`.
5. **Settings** › Scope: *Sync only assigned users and groups*. Assign the people and groups under **Users and groups**.
6. Start with **Provision on demand** for one test person. Then set Provisioning Status **On**. Entra syncs about every 40 minutes.

Disabling someone in Entra, or unassigning them, deactivates them in Selvara: their sessions end and their open items go to the Company Owner. Entra deletes them later (after its soft-delete period), which removes their membership.

## 4. Okta

1. Okta Admin Console › Applications › **Create App Integration**. Use the application you made for single sign-on if there is one. Otherwise choose SAML 2.0 or SWA.
2. General › App Settings › **Edit** › Provisioning: **SCIM** › Save.
3. Provisioning › Integration › **Edit**:
   - SCIM connector base URL: the SCIM base URL.
   - Unique identifier field for users: `userName`.
   - Supported provisioning actions: *Push New Users*, *Push Profile Updates*, *Push Groups* (if you will map groups). *Import New Users and Profile Updates* also works.
   - Authentication Mode: **HTTP Header**. Authorization: the SCIM token.
   - **Test Connector Configuration**, then Save.
4. Provisioning › To App › **Edit**: enable *Create Users*, *Update User Attributes* and *Deactivate Users*. *Sync Password* is not used: people sign in with single sign-on or their own Selvara password.
5. In the application's profile, make sure `userName` is the person's work email in a verified domain (Okta's default is the Okta username).
6. Assignments: assign the people or groups. For groups whose members should get a role, add them under **Push Groups**.

Deactivating or unassigning someone in Okta deactivates them in Selvara. Reactivating them restores their membership as Member, and their mapped groups' role is given back at once.

## 5. Groups and roles (optional)

A pushed group is only a name until you map it, in Team & Rules › Provisioning › **Groups**. The Company Owner or a delegated admin asks for the mapping, and a second admin approves it.

| A group can map to | Effect |
|---|---|
| Member, Risk Analyst, Process Owner | Applied directly. A person in several mapped groups gets the highest. |
| Company Admin, Billing admin | Never given by a group. Each person waits under **Held changes**, where an admin's Apply files the usual team request for a second admin. |
| External Auditor, Vendor Contact, Trust Center Visitor | Cannot be mapped |

- Groups set the role only of people in **at least one group mapped to Member, Risk Analyst or Process Owner**. Someone who leaves every such group goes back to Member, once. A role an admin set for anyone else stays.
- Groups never change admins, Billing admins, the Company Owner or the deputy. Taking admin away is done in Team & Rules with a second admin.
- Role changes count toward the burst limit below.

A mapping can also give up to 5 **duties** (Team & Rules › Duties explains each), with or without a role:

| Duty | Effect |
|---|---|
| Control Owner, Control Tester, Policy Owner, Risk Owner, Risk Manager, Access Approver, Privacy Officer | Added to each member at once |
| Compliance Lead, Risk Committee member, Internal Auditor | Never given by a group alone: each person waits under **Held changes**, and an admin's Apply files a duty request a second admin approves |
| Workspace Admin | Cannot be mapped: it comes with the Company Admin role |

- On the Regulated plan, a mapping that holds a toxic combination (for example Process Owner with Control Tester) is refused. A duty that would make one for a particular person is not given to them, and the audit log says why.
- Leaving every group that gives a duty takes it away. A duty an admin gave in Team & Rules is never taken away by groups.
- Duty changes do not count toward the burst limit: one that applies at once is low risk, and Compliance Lead, Risk Committee member and Internal Auditor always wait for a person. The mapping dialog marks a duty that opens and decides nothing yet as "recorded only".

## 6. Limits and safeguards

| What | Limit |
|---|---|
| Calls per token | 2,000 an hour (then `429` with `Retry-After: 60`) |
| Users per list page | 200 |
| Groups per company | 500, each with up to 5,000 members (a group change up to 512 KB) |
| Operations per PATCH | 20 for a user, 50 for a group |
| Deactivations, removals and role changes in 10 minutes | `scim.bulkHold`: 20 by default, 10 on Regulated. More are held for an admin. |
| Admins | The last two active admins cannot be deactivated (`409`). Deactivating any admin or other privileged person is held for another admin. |
| Applying a held change | The admin confirms who they are for each one, removals included: a passkey, or the password and an unused authenticator code (BP-029). Discarding asks for nothing. |
| Deleted, then created again | A person the identity provider deleted can be created again (deletions made on v0.7.0 or earlier excepted): same user id, joining as Member (someone a Company Admin already let back in keeps their role). Their old groups are not restored; the identity provider sends the memberships again. Held changes and open role or duty requests from before are closed. The link record kept in between holds no name, address or external id; the person's Selvara account and the audit log stay. |
| Inactive in the identity provider, but a member in Selvara | `active: false` for someone who is a member ends their access, also when a Company Admin let them back in after an earlier deactivation (the holds above apply). A change that does not say `active: false`, such as a new name, ends nothing. Creating an existing member as inactive links them and answers `active: true`: their membership stands (a suspended one stays suspended) until the identity provider deactivates them. |
| Suspended members | A person suspended in Selvara (BP-028) is not reactivated by the identity provider: a Company Admin resumes them, and group changes made meanwhile apply then. Deactivating them at the provider still offboards them. Someone who left the company while suspended, whichever way they left, is not made a member again by the identity provider: activating or creating them answers `409` until a Company Admin lets them back in (they accept an invitation, or their request to join is approved; sending the invitation is not enough). Then assign them again at the provider. |
| Token source addresses | Up to 10 addresses or networks: IPv4 up to `/16`, IPv6 up to `/32`; a network's host bits must be zero |

About source addresses: Microsoft Entra's and Okta's provisioning services call from wide, changing address ranges published by the vendor. If those ranges fit in ten entries of at most `/16` (IPv4) or `/32` (IPv6), list them and keep the list up to date when the vendor changes them (a call from an address not listed is refused with `403`); otherwise leave the list empty and rely on the token's secrecy, expiry and revocation. The list suits an on-premises agent or a proxy with fixed addresses best.

## 7. Troubleshooting

Selvara answers errors in SCIM's own format (`urn:ietf:params:scim:api:messages:2.0:Error`), with a `detail` that says what to do.

| Status and detail | Cause and fix |
|---|---|
| 401 *This SCIM token is not valid.* | Wrong, revoked or expired token. Request a new one. |
| 403 *Provisioning is turned off for this company.* | Turn on `scim.enabled` in Team & Rules › Governance. |
| 403 *This SCIM token is not accepted from this address.* | The token's address list does not include the caller. Empty it or add the address. |
| 403 (plan) | The company is not on Professional or Enterprise. |
| 400 *userName must be an address in one of the company's verified domains* | Verify the domain, or map `userName` from an attribute in a verified domain. |
| 400 `mutability` *userName cannot change.* | The person's address changed. Contact Selvara support. |
| 400 `invalidFilter` | Selvara filters users by `userName eq` or `externalId eq`, and groups by `displayName eq` or `externalId eq`. |
| 409 `uniqueness` | The user or group already exists. The identity provider matches it and carries on. |
| 409 *Held: ...* | The change waits for a company admin in Team & Rules › Provisioning › Held changes. |
| 409 *Refused: this person is one of the company's last two admins.* | Add another admin in Selvara first. |
| 415 | Send `application/scim+json` or `application/json`. |

Every change is in the audit log (Access), with the token's label as the actor's channel.

## 8. Conformance status

The calls Entra ID and Okta send are reproduced in the unit tests (`front-end/tests/unit/scim.test.ts`, "conformance"). Before general availability, run the following against real test tenants with synthetic users only, and record the results in the plan (section 10):

- [ ] Entra ID: Test Connection, Provision on demand (create, update, disable, delete), a group with members, the full sync cycle; Microsoft's SCIM validator against a staging company
- [ ] Okta: Test Connector Configuration, push new user, profile update (PUT), deactivate and reactivate, Push Groups (create, rename, members, delete), import
- [ ] Both: a burst over `scim.bulkHold`, an admin deactivation (held), token rotation with two active tokens, revocation during a sync
