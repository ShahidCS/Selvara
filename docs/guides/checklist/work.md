# My Work (Phase 1)

| Source feature | Source lines | React file | Status |
|---|---|---|---|
| 4 KPIs (Assigned, Overdue, Due this week, Approvals waiting) | 1586-1592 | `features/work/WorkModule.tsx` | Done |
| Issues assigned to you table (owner match + 3 others, severity chip, overdue in red, row opens Issues) | 1586-1596 | `WorkModule.tsx` | Done |
| Reviews & approvals list (3 static items, Open toast) | 1587-1597 | `WorkModule.tsx` | Done |
| Request access modal (validation "System is required.", pushes to access queue, switches Access to Requests tab) | 3004-3005 | `features/work/RequestModals.tsx`, `lib/requests.ts` | Done |
| Request a new vendor modal (validation "Vendor name and purpose are required.", audit log, toast) | 3260-3262 | `RequestModals.tsx` | Done |

## Open questions
1. "Assigned to you" matches issues by the literal owner surname of the primary demo user (now "Avery"), as the source did, for every role. Should it follow the signed-in persona?

**Phase 4 (WS9, owner decision D12)**: one list of what is waiting for the person, from the server (`GET /api/ws/data/actionable`) or, in the demonstration, from the demo lists, read by every display. The cards are Open tasks, Overdue, Due this week, Decisions waiting and Policies to acknowledge; the greeting says "You have N open tasks and M policies to acknowledge"; My tasks lists every open task (issues, treatment actions, reviews and approvals the person can decide, also by delegation, each access request on its own, evidence requests assigned to them, evidence reviews assigned to them) sorted by due date with the overdue first, then the policies to acknowledge; the header pill counts the decisions and the sidebar badge (now also in production) is open tasks plus policies to acknowledge. The two cards "Assigned to you" and "Reviews & approvals" are gone (their items are in My tasks). An evidence request opens its own page (`/ws/work/ER-n`, WS4).

**Phase 4c (WS4)**: company admins get **Assign a reviewer: evidence EV-n** in My tasks when evidence answering an external auditor's request has no reviewer yet (the control's owner could not review it); it opens the evidence, whose page offers **Assign reviewer**. An external auditor has no My Work: their request pages are under Evidence.

**Phase 4c follow-up (WS4)**: a request that an external auditor joined is still one task for its assignee (My Work never counts it twice). Its page shows **Also requested by** with each co-requester's note; an earlier due date asked by a co-requester replaces the request's date until it is submitted, and the assignee is told (in the app, and by email with the title, the due date and the link only). A company admin sees **Cancel request** on an external auditor's request tied to an engagement that is no longer live.

**WS6**: the Policies tab's cards show the person's status for the live version (Not acknowledged, Concern raised, Acknowledged, with an icon) and "Read & acknowledge" (or "Read") opens the policy viewer; the Tasks tab adds **My remarks** (the person's remarks and concerns, their status and the owner's answers). See the policies checklist, WS6.
