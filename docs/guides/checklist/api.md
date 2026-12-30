# Developers (Phase 3)

> **Wave E update.** Keys, webhooks, custom tests and the event stream are data tables. New key, webhook and test are pages (`/ws/api/new-key`, `/ws/api/new-webhook`, `/ws/api/new-test`). A new read key is still shown once, in a dialog, once the list is back. Revoke and reveal stay dialogs; write keys and webhooks still need a second admin.

| Source feature | Source lines | React file | Status | Notes |
|---|---|---|---|---|
| Seeds (keys, webhooks, tests, events, `WH_EVENTS`) | 3559-3563 | `src/features/api/data/apiSeed.json`, `features/api/services/api.ts` | Done | |
| `apiCanManage` (super, admin, owner) | 3558 | `features/api/services/api.ts` | Done | Exact; read-only otherwise (no action buttons) |
| Tabs Keys / Hooks / Tests / Stream, header action per tab | 3565-3568 | `ApiModule.tsx` | Done | `useModState("api.tab")`, unknown value -> Keys |
| API keys table (prefix, scope, status chip, Revoke) | 3571 | `ApiModule.tsx` | Done | |
| New API key modal, "Label is required.", scope select | 3576-3577 | `api/ApiModals.tsx` (`NewKeyForm`) | Done | Label `clampText` 80, scope checked against allow-list |
| Key-created modal, "Copy this key now…", Copy key, Done | 3578-3579 | `ApiModals.tsx` (`KeyCreated`) | Done | `navigator.clipboard` awaited in try/catch (source swallowed async rejection and always toasted success); fallback selects the field + "Select and copy the key" |
| Revoke confirm modal + revoke | 3580-3581 | `ApiModals.tsx` (`RevokeKeyForm`) | Done | wsLog `api.key.revoked` |
| Webhooks table (events tags, HMAC-SHA256, last delivery, Pause/Resume, Test, Delete), empty state "No webhooks" | 3572 | `ApiModule.tsx` | Done | |
| Add webhook modal (events checkboxes, first two ticked, "A valid https URL is required.") | 3582-3583 | `ApiModals.tsx` (`WebhookForm`) | Done | Validation stricter than source, see Security notes |
| Test / toggle / delete webhook | 3584-3586 | `ApiModule.tsx`, `features/api/services/api.ts` | Done | Toasts and wsLog kept |
| Custom tests table, New custom test modal, Run now (75% pass), Delete | 3573, 3587-3590 | `ApiModule.tsx`, `ApiModals.tsx` (`TestForm`) | Done | wsLog categories "Control" kept |
| Event stream tab, "Push test event" | 3574, 3591 | `ApiModule.tsx`, `features/api/services/api.ts` | Done | |

## Open questions
1. The source has **no "reveal" / time-limited display** of keys: the full key is shown once, in the creation modal. Ported as that (no timer was invented). Clipboard is not auto-cleared.
2. Demo key prefix changed from the source's `ak_live_` to `ak_demo_` so a generated value can never look like a production key; the modal adds "Demo key only…" line. Seed prefixes (`ak_live_8f3c…`) are the source's truncated samples, unchanged.
3. Webhook "Test" / "Run now" / "Push" results are simulated (latency 60-149 ms, 75% pass) with `crypto.getRandomValues`.
4. Source logs the full webhook URL; here the log target is origin + path (query/fragment stripped, they may hold tokens). Table still shows the URL as entered.
5. Revoke / webhook delete / test delete: webhook and test deletion have no confirmation (source).
6. Event list is capped at 200 rows (DoS hygiene); source was unbounded.
7. Webhook secrets (HMAC) are never displayed in the source ("generated automatically"); none is shown here.
8. Custom test "logic" does not exist in the source form (name, target, schedule only). Nothing is evaluated client-side.

## Security notes
**UI-only (must be enforced by the API):** `apiCanManage`; key issuance and storage (generate server-side, show plaintext once, store only hash + prefix, scopes enforced per request, rotation/expiry); webhook signing secrets (server-side, per-endpoint, rotate); RBAC on every mutation; audit entries written server-side.
**Webhook URL (SSRF):** `isSafeWebhookUrl` (`lib/security.ts`) accepts only `https:` URLs without credentials, rejects IPv6 literals, `localhost`, `*.local/.internal/.intranet/.lan/.home/.corp`, single-label hosts, non-dotted numeric hosts (decimal/hex/octal forms are normalised by `URL` and then range-checked) and IPv4 in 0/8, 10/8, 100.64/10, 127/8, 169.254/16, 172.16/12, 192.168/16, 198.18/15, multicast and reserved. This is a client-side convenience only: the server must resolve DNS at delivery time, pin and re-check the address (DNS rebinding), refuse redirects, and cap response size/time.
**Secrets in the UI:** the demo key comes from `crypto.getRandomValues` (`secureHex`), lives only in the modal's props and is dropped on close; it is never logged (`wsLog` has label + scope only), stored, or put in a URL. All user text renders as React text; no `eval`/`new Function`; ids are demo ids (`Date.now`).

## Hardening (docs/security/SOD_MATRIX.md, owner decision 2026-11)
Services throw `SodError`; `wsLog` calls kept (never the key); approvals use `lib/approvals.ts` (`ApprovalsPanel` on the Keys and Webhooks tabs).

**What changed vs the prototype**
| Area | Prototype | Now |
|---|---|---|
| `apiCanManage` | super, admin, owner | admin only (owner/super cannot open the module); every service `assertRole("admin")` |
| Read-only key | issued and shown once | unchanged: single admin, shown once in the creation modal |
| Write-scope key (Read/Write) | issued and shown once | a request: the row is "Pending approval" with no prefix and no secret; a SECOND admin approves; the key is then generated and shown ONCE, only to the requesting admin ("Show key once"), 60-minute reveal window, then the key is revoked and logged; the approver never sees it |
| Webhook | added Active | created "Pending approval", never delivers, Test/Pause disabled until a second admin approves; https-only URL (`isSafeWebhookUrl`) re-checked in the service |
| Revoke, delete webhook/test, push event, create/run test | gated by UI only | admin only in the service |

**Resolved open questions (owner decision):** OQ 1 (the "reveal" now exists, once, to the requester after approval). Still open: OQ 2-8.

**Security notes (additions):** the one-time secret lives in an in-memory vault (`VAULT` in `features/api/services/api.ts`) until revealed; it is never in approval payloads, logs, props of other users or storage. The real API must generate and hash keys server-side, bind the reveal to the requester's session, and expire unrevealed keys.

**Security batch 1 (docs/rbac-gap-report.md)**: reads through the company API (`GET /api/v1/<collection>`) are audited per key and hour. The first read of an hour writes `api.records.read` (key, collection, record count, address) in the read's own transaction, so an hour with reads always has an entry or the read is not served. Every read adds to the key's record of the hour (calls, records per collection, up to 10 addresses); once the hour is over its totals are written as `api.records.read.hourly`: at the key's next read, when an admin opens Developers, or when the key is revoked (GAP-067).

**Batch 4 follow-ups (owner-approved)**: while the company is closing (a closure's export window) every call with its API keys answers "This is not available." (403) and no webhook delivery is sent, test deliveries included (nothing is queued). A cancelled closure gives both back.

**Phase 3c-1b**: API keys (id, label, scope, created, expires, last used, calls, requested by, status) and webhooks (id, endpoint host, events, last delivery, failures in a row, status) have the toolbar Export. Never a key, its prefix (not even in the export's search), a webhook's path or query, or its signing secret. Company admins only (no other role opens the module); the server builds the file from the module's own list, asks for a fresh code from the authenticator app or a passkey first (on by default; Team & Rules › Export permissions › Step-up before export), keeps credential-named columns and secret-looking values out, and records `data.exported` (category Security).

**Phase 3c-1c**: an export whose cells hold a value that looks like a secret is refused with how many values and where (column and record id, never the values) and goes to a company admin's review (Team & Rules › Export permissions › Flagged exports: allow once, refuse, block the person or the company); a credential-named column is still left empty. A list longer than the store's 5,000 records warns that the file stopped there.

**Follow-up fix of 2026-12-25 (BP-018)**: a custom test runs when an event for its target is pushed, or when an admin presses **Run**; nothing runs it on a schedule, and one saved earlier with another schedule says so. Its result is the newest pass or fail pushed for its target; it stays until a newer one arrives, an information event changes nothing, and after 30 days it reads "No data".

**Custom tests, webhooks and keys**: custom tests stay separate from the tests of controls (owner decision of 2026-12-29) and say so; the page links to **Controls & Tests, Build custom test**. A webhook's address is https on port 443, checked in the form and on the server (`front-end/src/lib/webhookUrl.ts`). **Revoke** is offered for an active key and for an approved one that nobody opened yet. The company API gives a record's files, and those kept from earlier versions, as a number.

**Nobody to approve it (owner decision of 2026-12-30; draft for compliance review)**: a Read/Write key and a webhook are refused when they are asked for while no other active Company Admin could approve them; the message says to resume or invite one in Team & Rules. The demonstration does the same.
