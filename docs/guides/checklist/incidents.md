# Incidents module checklist

Not in the source prototype, which had an incident clock on Commitments only. Built after v0.9.0 on the owner's decisions of 2027-01-02 ([DECISIONS.md](../../architecture/DECISIONS.md) 76 to 88). Rules: [SOD_MATRIX.md](../../security/SOD_MATRIX.md) section 41. Who may do what: [incidents](../workflows/incidents.md). Everything about breaches, deadlines and retention is a draft for compliance, privacy and legal review.

React: `src/features/incidents/` (`IncidentsModule.tsx` and `components/`). Rules: `src/lib/incidents.ts`, `incidentSteps.ts`, `incidentDecision.ts`, `incidentRules.ts`, `incidentMerge.ts`, `incidentTexts.ts`, `incidentWork.ts`. Server: `src/server/ws/incidents.ts`, `incidentOps.ts`, `incidentStore.ts`, `incidentMail.ts`, `incidentRules.ts`, `incidentRequests.ts`, `incidentLeaver.ts`. Demonstration: `src/services/incidentsDemo.ts`, with the same rules.

| Feature | React file | Status | Notes |
|---|---|---|---|
| Report an incident from My Work, for every internal role; the report is listed under My requests with a plain state | `ReportIncidentPage`, `features/work/MyTasks.tsx` | done | at most 20 reports of one person wait for triage |
| The reporter's receipt: their own title, when, and where it stands | `IncidentPage` | done | for a reporter who does not see the incident itself |
| List with figures, tabs, filters, search and export | `ListPage`, `IncidentList` | done | paged by the server (`GET ws/query/incidents`) |
| Incident page: next step, who takes it, what is missing | `IncidentPage`, `NextStep` | done | also under My Work, for people who are named on it and do not open the module |
| Details: answers, people named, restricted or not, linked records | `DetailsTab` | done | risks, vendors, issues, controls and AI systems |
| Breach assessment and decision, earlier decisions | `BreachTab` | done | a fresh confirmation for every decision |
| Notices: deadline (from the report when personal data was involved), recorded as sent or not needed, added by hand | `NoticesTab` | done | Selvara sends none |
| Closing review, actions as issues, the request to close and its decision | `ReviewTab` | done | |
| Timeline with notes | `TimelineTab` | done | append-only |
| Notification rules, and seven examples to start from | `RulesPage` | done | a rule works once a second person confirmed it |
| Register of breach decisions | `DecisionsPage` | done | 50 on a page |
| Linked incidents on a risk, a vendor, an issue, a control and an AI system | `components/kit/LinkedIncidents.tsx` | done | only those the person sees |

## Hardening (docs/security/SOD_MATRIX.md section 41)
* **Who sees one** is one rule (`seesIncident`), asked by the server for every list, count, page, change, link, export, task, notice and decision. Anybody else gets "Incident not found.", as for one that does not exist.
* **Every change** is one unit of work with its timeline entry and its audit entry. A change made on an older copy is refused, and the page asks to read it again.
* **The breach decision** is never made or confirmed by somebody who leads the incident or led it from the investigation on. Neither a new lead nor a merge takes it away from the last person who can make or confirm it, and whoever decides later is named and told. The server checks the rule before the person confirms who they are, and again when it stores the decision. A decision is never changed; a new one replaces it.
* **Closing** is a request that a second person decides, who sees the incident, did not ask and never led it. What is missing is checked when it is asked for and again when it is approved. While it waits, nothing on the incident changes.
* **Deadlines** come from rules that a second person confirmed, and count from the time the company became aware. They show from the report when it says that personal data was involved, else from the triage. Nothing that is missing stops anybody from recording a notice as sent. Moving that time later, or recording a notice as not needed, is not for anybody who leads or led the incident. A notice about personal data waits for the breach decision.
* **Privacy:** the audit log and request titles hold ids and fixed words only. Emails and notices name a restricted incident by its id. The company API and the AI Assistant hold no incident.

## Demonstration and production
* The demonstration keeps its incidents in the browser, with synthetic people and companies, and applies the same rules. It gives its reminders when somebody opens My Work or Incidents.
* In the demonstration a Company Admin changes who decides a breach on the Notification rules page; in production in Team & Rules › Governance. In both a looser choice waits for a second Company Admin.
* Incidents of v0.9.0 and earlier are shown with what was recorded then. A closed one says that one person closed it. An open one is under investigation without a lead and keeps its 48-hour notice.

## Open questions
The choices that the owner has not confirmed yet are listed under decision 88 in [DECISIONS.md](../../architecture/DECISIONS.md).
