# AI Assistant (Phase 3)

> **Phase 5 update, autonomy ladder.** New agents start at "Suggests only" (the create form shows it read-only). Raise autonomy needs a track record (company setting: 3, 2 or Off), no recent rejection, a reason and a different admin or owner who is not the creator (two for a service-account agent); lowering is immediate, and Reject applied change in the Run log lowers the agent automatically. Acting agents are certified for 90 days and must be recertified (Recertify, four-eyes, attestation) or they drop to "Suggests only"; agents acting before the ladder have a 30-day transition. See `docs/security/SOD_MATRIX.md` section 11.

> **Wave D update.** An answer is shown on the AI panel (lavender, "AI-assisted", "Review before you rely on this"). Custom agents, the run log and MCP access are data tables; Create agent is a page (`/ws/assistant/new`). The run decision dialogs and the four-eyes enable and grant approvals are unchanged.

| Source feature | Source lines | React file | Status | Notes |
|---|---|---|---|---|
| Seeds (agents, runs, MCP grants) | 3593-3608 | `src/features/assistant/data/assistantSeed.json`, `features/assistant/services/assistant.ts` | Done | |
| Tabs ask / agents / log / mcp (shared with the sidebar sub-nav) | 3592, 3624-3627 | `AssistantModule.tsx` | Done | `useModState("assistant.view","ask")` via `SUBNAV.assistant`; unknown value -> ask |
| `asstCanManage` (super, admin, owner) | 3609 | `features/assistant/services/assistant.ts` | Done | Others see "View only" and no action buttons |
| `asstMetrics`, `asstDraft` (all canned templates, draft footer) | 3610-3623 | `features/assistant/services/assistant.ts` | Done | Copy verbatim; no model call |
| Ask view: welcome card, thread, suggestion chips, textarea (Cmd/Ctrl+Enter), Draft answer, Clear, "Draft only" note | 3629-3640 | `assistant/AskTab.tsx` | Done | Thread kept in memory only (survives navigation like source); scrolls to bottom on new message |
| Message rendering (user bubble / assistant card with "Draft · review required", Copy, Mark reviewed) | 3658-3661, 3662-3664 | `AskTab.tsx` | Done | React text, `white-space: pre-wrap`. wsLog `assistant.draft.generated` (first 60 chars) and `.reviewed` |
| Custom agents table + Create agent modal | 3641-3644, 3668-3669 | `assistant/Tables.tsx` (`AgentsTab`), `assistant/AgentForm.tsx` | Done | "Agent name is required."; selects checked against allow-lists |
| Run now (switches to Run log; "Suggests only" -> Waiting), Pause/Resume, Delete | 3665-3667 | `Tables.tsx`, `features/assistant/services/assistant.ts` | Done | |
| Run log: waiting banner, Approve / Reject | 3646-3651, 3670 | `Tables.tsx` (`RunLogTab`) | Done | Decision allowed only while "Waiting" |
| MCP access: Grant / Revoke | 3652-3656, 3671 | `Tables.tsx` (`McpTab`) | Done | |

## Open questions
1. "Mark reviewed" only logs and toasts; nothing changes on the message (source).
2. wsLog stores the first 60 chars of the user's prompt (source). Prompts can contain sensitive text.
3. Any manager can approve a run created by their own "Acts" agent; there is no separation of duties (source).
4. Approve/Reject decisions have no confirmation and no undo (source).
5. "Run now" on a Paused agent is allowed (source).
6. The Ask textarea is cleared after sending, also when a suggestion chip is used (source re-rendered the whole body).
7. Input capped at 2000 characters (added, `maxLength` + `clampText`).

## Security notes
UI gate only: `asstCanManage`; the API must authorize agent create/run/delete, run approvals (ideally separate approver) and MCP grants, and log them itself. Prompts and replies are React text only (no HTML, no markdown rendering). Replies are labelled draft / review required and never act. In a real integration treat prompts and any retrieved data as untrusted (prompt injection), keep model credentials server-side, gate every tool call by the MCP grant, and avoid writing prompt contents to the audit log.

## Hardening (docs/security/SOD_MATRIX.md, owner decision 2026-11)
Services throw `SodError`; `wsLog` calls kept; enabling uses `lib/approvals.ts` (`ApprovalsPanel` on the Agents and MCP tabs).

**What changed vs the prototype**
| Area | Prototype | Now |
|---|---|---|
| `asstCanManage` | super, admin, owner | admin, owner (base roles; super has no workspace); services also `assertRole` |
| Approve/Reject an agent run | any manager, no confirmation, even the person who ran it (OQ 3, 4) | approver != the person who triggered the run (`requestedBy`, recorded by "Run now"), admin/owner, confirmation step with a reason (>= 10 chars), decider and reason shown and logged; buttons disabled with the reason |
| Create a custom agent | active at once | created "Pending approval"; enabling needs a different admin/owner (not the creator); cannot run until then |
| Resume a paused agent | immediate | counts as enabling: approval by a different admin/owner; Pause stays immediate |
| Run now | allowed for Paused agents (OQ 5) | only Active agents |
| MCP grant | immediate | Grant is an approval by a different admin/owner; Revoke stays immediate; chip "Grant requested" while pending |

**Resolved open questions (owner decision):** OQ 3 (separation of duties), OQ 4 (confirmation step), OQ 5. Still open: OQ 1, 2, 6, 7.

**Security notes (additions):** agent-triggered seed runs (R1) have no `requestedBy`, so any admin/owner may decide them; the real API must record the triggering identity (human or schedule) and refuse a self-decision. Reasons are written to the audit log: do not put secrets in them.

**Phase 3c-1b**: the agents table (Table view) has the toolbar Export (id, agent, trigger, runs as, autonomy, last run, status, certified until). Company admins only by default (Owners open the module for its decisions since GAP-068, and a company may add them to the export with a second admin); the server builds the file from the module's own list, asks for a fresh code from the authenticator app or a passkey first (on by default; Team & Rules › Export permissions › Step-up before export), keeps credential-named columns and secret-looking values out, and records `data.exported` (category Security).

**Phase 3c-1c**: an export whose cells hold a value that looks like a secret is refused with how many values and where (column and record id, never the values) and goes to a company admin's review (Team & Rules › Export permissions › Flagged exports: allow once, refuse, block the person or the company); a credential-named column is still left empty. A list longer than the store's 5,000 records warns that the file stopped there.

**Low batch 9a (GAP-068, owner decision 13)**: Owners open the AI Assistant for its decisions only: approve or reject its four-eyes requests (enable, raise, recertify, MCP grant), decide a Waiting run, reject an applied change, lower an agent, pause one agent and pause all. A Company Admin still asks for every change and is the only role that uses the AI (Ask, Write with AI, fill with AI, the Assistant shortcut, running an agent); the Ask tab is hidden for an Owner and the server refuses them (403) with no model call and nothing recorded (`assistantUseBlock`, `assistantDecideBlock` in `lib/rulesWs.ts`). A run waiting for a decision is announced to the other admins and owners. The demonstration follows the same split (`asstCanManage`, `asstCanDecide`).

**Nobody to approve it (owner decision of 2026-12-30; draft for compliance review)**: turning AI on, masking, a new agent, enabling, raising or recertifying one and an MCP grant are refused when they are asked for while nobody active could approve them. An agent's creator does not count, and a service account needs two people.
