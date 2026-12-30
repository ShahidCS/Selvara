# Integrations (Phase 3)

> **Wave E update.** The register is a data table with a KPI strip; a connector is a page (`/ws/integrations/:name`). Wherever this checklist says "drawer", read "the connector page". Sync, Connect and Disconnect work from the row and from the page.

| Source feature | Source lines | React file | Status | Notes |
|---|---|---|---|---|
| Seed (7 connectors) | 3528-3536 | `src/features/integrations/data/integrationsSeed.json`, `features/integrations/services/integrations.ts` | Done | Extracted with `scripts/extract-source.js` |
| `intCanManage` role gate (super, admin, owner, analyst) | 3537 | `features/integrations/services/integrations.ts` | Done | Exact list; non-managers get no buttons, a chevron instead (read-only) |
| KPIs (Connected n / N, Sync health, Last sync, Access Read-only) | 3541, 3543 | `IntegrationsModule.tsx` | Done | "Last sync 4m ago" is a static literal in the source |
| "Recommended connection order" card | 3544 | `IntegrationsModule.tsx` | Done | |
| Connectors table (sorted by `order`, health chip / "Not connected", Sync, Disconnect, Connect read-only, chevron) | 3545, 3538 | `IntegrationsModule.tsx`, `integrations/IntegrationUI.tsx` | Done | Row opens drawer (keyboard via `activate`); action cell stops propagation; added `aria-label`s |
| "Sync all" | 3545, 3556 | `IntegrationUI.tsx` (`useIntegrationActions`) | Done | wsLog `integrations.synced` |
| Connector drawer (meta grid, Data use, Sync now, Disconnect / Connect read-only) | 3548-3553 | `IntegrationUI.tsx` (`ConnectorBody`, `openConnectorDrawer`) | Done | Body re-renders on DATA change, so "Sync now" refreshes it (source re-opened it). Unknown name: "Connector not found." |
| `intToggle` (state resets, "syncing…", wsLog connected/disconnected, toasts) | 3554 | `features/integrations/services/integrations.ts`, `IntegrationUI.tsx` | Done | |
| `intSync` | 3555 | same | Done | wsLog `integration.synced`, toast "Synced X (demo)" |

## Open questions
1. Disconnect has no confirmation and takes effect immediately (source).
2. `intSync` works on a disconnected connector (marks it Healthy but status stays "Not connected"; source). The UI only offers Sync for connected ones.
3. "Records pulled" shows "syncing…" forever after Connect (no completion simulation in source).
4. "[company] does not write back…" copy in the drawer was anonymised to "Assurance" (real company name).
5. `ConnectorBody` drawer is not closed when the role loses the gate; it simply drops the buttons.

## Security notes
UI gate only: `intCanManage` hides actions. The real API must authorize connect/disconnect/sync per tenant, keep OAuth tokens/credentials server-side (never in the browser), request read-only least-privilege scopes, and write the audit entry itself. Connector names come from a fixed list; all text is rendered as React text. No secrets or hostnames in the seed.

## Hardening (docs/security/SOD_MATRIX.md, owner decision 2026-11)
**What changed vs the prototype:** `intCanManage` listed super, admin, owner, analyst; it is now admin only (none of the others can open the module). Connect, disconnect and sync call `assertRole("admin")` in the service (`SodError` toast). Disconnecting is audited in the workspace log (`integration.disconnected`, as before) and now also in the admin log (`adminLog`, category Integration). Non-admins see the read-only table with no action buttons.

**Open question added:** connect/disconnect has no second approver or confirmation (matrix asks for admin only). Disconnecting an identity source weakens monitoring; consider a confirmation step.

**Security notes (additions):** the real API must hold OAuth tokens server-side and enforce the admin role per tenant; the audit entry must be written server-side.

**Phase 3c-1b**: the connections table has the toolbar Export (id, connector, type, connection, status, health, connected, last sync, requested by, approved by). Never the configuration, the public key, the external id or the matched accounts. Company admins only (no other role opens the module); the server builds the file from the module's own list, asks for a fresh code from the authenticator app or a passkey first (on by default; Team & Rules › Export permissions › Step-up before export), keeps credential-named columns and secret-looking values out, and records `data.exported` (category Security).

**Phase 3c-1c**: an export whose cells hold a value that looks like a secret is refused with how many values and where (column and record id, never the values) and goes to a company admin's review (Team & Rules › Export permissions › Flagged exports: allow once, refuse, block the person or the company); a credential-named column is still left empty. A list longer than the store's 5,000 records warns that the file stopped there.

**Taking a check off a control (BP-005) and checks that evaluated nothing (BP-008), production**: unlinking a check asks for a reason (10+ characters) and is refused for the owner of the control. Disconnecting removes the connection's checks, so it is refused for the owner of a control they cover. Linking, unlinking and disconnecting are refused while an engagement holds a covered control frozen, until it is complete (`audit.populations.change_refused`); removing Selvara's access on the provider's side stops the reading at once. A check with nothing to evaluate, or whose list was refused or read only in part, shows Needs data, never Pass; a failure it found stays a Fail. The leavers check needs data while nobody has left. The demonstration's sample connectors have no linked checks.

**Disconnecting and control status (owner decision of 2026-12-29)**: the dialog says that a control passing only on this integration's checks falls to Needs evidence and that its owner is told; the rule is in the controls checklist.

**Asking again (production)**: the sign-in at GitHub, Microsoft or Google that confirms the organisation counts for an hour. When a connection request was rejected, expired or withdrawn, the sign-in is offered again, and one older than an hour shows **Confirm again**. Nothing is offered while a request waits for approval.

**Nobody to approve it (owner decision of 2026-12-30; draft for compliance review)**: a connection is refused, before the provider is asked, while no other active Company Admin could approve it.
