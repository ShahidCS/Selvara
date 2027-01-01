import { useSyncExternalStore } from "react";
import Link from "next/link";
import { Chip, Empty, Icon, When } from "@/components/ui";
import { incPathFor, incWorkPath } from "@/lib/incidents";
import { REPORT_STATE } from "@/lib/incidentSteps";
import { useLayer } from "@/hooks/useLayer";
import { useApp, useData } from "@/lib/store";
import { useGo } from "@/lib/route";
import { publishedPolicies } from "@/lib/me";
import { actionableFor } from "@/lib/approvalsWaiting";
import { dayText, dueText, isOverdue, KIND_LABEL, type ActionItem, type AckItem, type Actionable } from "@/lib/actionable";
import { openPolicyReader } from "@/components/kit/PolicyViewer";
import { wsMeta } from "@/services/ws";
import { ACCESS_REQUEST_STATE } from "@/lib/accessRequests";
import { VENDOR_REQUEST_STATE } from "@/lib/vendorRequests";
import { DELEGATION_PAGE, canDelegate } from "@/lib/accountSections";
import { openOwned } from "./OwnedDialogs";

/** WS9: what is waiting for the person (lib/approvalsWaiting.ts actionableFor), the one object behind My Work's header, cards and this list,
 *  the header pill and the sidebar badge. Re-read whenever the data or the server's copy changes. */
export function useActionable(role: string): Actionable {
  useData(); useApp((s) => s.role);
  useSyncExternalStore(wsMeta.subscribe, () => wsMeta.get().actionable, () => wsMeta.get().actionable);
  return actionableFor(role);
}
const CHIP: Partial<Record<ActionItem["kind"], string>> = { "policy-approve": "info", "policy-publish": "info", "policy-unapproved": "warn", "policy-submit": "warn", approval: "info", "join-request": "info", "access-request": "info", "risk-review": "info", "evidence-review": "info", "evidence-request": "warn", "ai-signal": "warn", "vendor-review": "warn", "test-signoff": "info", "audit-item": "warn", "vendor-request": "info", incident: "warn", "incident-triage": "warn", "incident-decision": "info", "incident-notice": "warn" };
const BUTTON: Partial<Record<ActionItem["kind"], string>> = { "policy-approve": "Open review", "policy-review": "Open review", "evidence-request": "Open request", "evidence-review": "Review", "test-signoff": "Open test", incident: "Open incident", "incident-triage": "Open report", "incident-decision": "Open decision", "incident-notice": "Open incident" };

/** Tasks: every open task, sorted by due date with the overdue ones first, then the policies to acknowledge. A button opens the task's
 *  page; nothing is completed from here (A6), except an acknowledgement, recorded under the policy's text (B3), and (GAP-028/GAP-045, in
 *  production and the demonstration) the owner's updates to an issue, treatment action or AI system in a module their role cannot open
 *  (Update, OwnedDialogs). Below them, for every role, the person's own requests for access and for a new vendor (not counted: nothing to do). */
export default function MyTasks({ role }: { role: string }) {
  const L = useLayer(); const go = useGo();
  const a = useActionable(role); const today = a.today;
  const mine = [
    ...(a.incidentReports ?? []).map((q) => ({ id: q.id, title: `Incident report ${q.id}: ${q.title}`, detail: <>Reported on <When at={q.reportedAt} dateOnly /></>, reason: "", state: REPORT_STATE[q.state], path: q.opens ? incPathFor(role, q.id) : incWorkPath(q.id) })),
    ...(a.accessRequests ?? []).map((q) => ({ id: q.id, title: `Access to ${q.system} (${q.level})${q.person ? ` for ${q.person}` : ""}`, detail: q.at ? `Asked on ${dayText(q.at)}` : "", reason: q.reason, state: ACCESS_REQUEST_STATE[q.status], path: "" })),
    ...(a.vendorRequests ?? []).map((q) => ({ id: q.id, title: `New vendor: ${q.name}`, detail: `${q.tier} tier, asked on ${dayText(q.at)}`, reason: q.reason, state: VENDOR_REQUEST_STATE[q.status], path: "" })),
  ];
  const ack = async (t: AckItem) => {
    const p = publishedPolicies().find((x: { id: string }) => x.id === t.policyId) as { id: string; name: string; ver: string; owner: string } | undefined;
    if (!p) { L.toast("This policy is not published, so it cannot be acknowledged", false); return; }
    openPolicyReader(L, p); // WS6: the policy viewer; Acknowledge opens once the text has been read to its end
  };
  /** The line under a task's title, less what the row already says: its kind (the chip), its due state (the due text beside the button) and
   *  a submitter nobody is named for. An empty line is left out. */
  return (
    <div className="card" style={{ flex: "1 1 420px" }} data-testid="my-tasks" data-tour="work-tasks">
      <div className="c-head"><h2>Tasks</h2>
        {/* WS1: next to the decisions, for the roles that can hand over their approver slot (Your account › Out of office & delegation) */}
        {canDelegate(role) ? <div className="r"><Link className="btn btn-secondary sm ix" href={DELEGATION_PAGE} data-tour="work-delegate" aria-label="Away? Delegate your approvals"><Icon name="calendar" /><span className="ix-l">Delegate your approvals</span></Link></div> : null}</div>
      <div className="c-body flush">
        {!a.tasks.length && !a.acks.length ? <Empty compact icon="check" title="No open tasks">Nothing is waiting on you.</Empty> : (
          <>
            {a.tasks.length ? (
              <ul style={{ listStyle: "none", margin: 0, padding: "0 16px" }} aria-label="Open tasks">
                {a.tasks.map((t) => {
                  const late = isOverdue(t, today);
                  return (
                    <li key={t.id} className="task-row" data-kind={t.kind}>
                      <div style={{ minWidth: 0 }}>
                        <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}><Chip cls={CHIP[t.kind] ?? "neutral"}>{KIND_LABEL[t.kind]}</Chip><span style={{ fontWeight: 600 }}>{t.title}</span></div>
                      </div>
                      <span className={`task-due${late ? " late" : ""}`}>{late ? <Icon name="alert" /> : null}{dueText(t, today)}</span>
                      <div className="task-act">
                        {t.path ? <button className="btn btn-primary sm" onClick={() => go(t.path!)}>{BUTTON[t.kind] ?? "Open"}</button>
                          : t.own ? <button className="btn btn-primary sm" onClick={() => openOwned(L, t.own!)} aria-label={`${t.decision ? "Decide" : t.kind === "risk-due" ? "Record review" : "Update"}: ${t.title}`}>{t.decision ? "Decide" : t.kind === "risk-due" ? "Record review" : "Update"}</button> : null}
                      </div>
                    </li>
                  );
                })}
              </ul>
            ) : null}
            {a.acks.length ? (
              <>
                <h3 style={{ fontSize: "var(--type-body-sm-size)", margin: "12px 16px 0", color: "var(--muted)" }}>Policies to acknowledge</h3>
                <ul style={{ listStyle: "none", margin: 0, padding: "0 16px" }} aria-label="Policies to acknowledge">
                  {a.acks.map((t) => (
                    <li key={t.id} className="task-row">
                      <div style={{ minWidth: 0 }}>
                        <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}><Chip cls="neutral">Acknowledge</Chip><span style={{ fontWeight: 600 }}>{t.title}</span></div>
                      </div>
                      <span className="task-due" />
                      <div className="task-act"><button className="btn btn-primary sm" onClick={() => void ack(t)}>Acknowledge</button></div>
                    </li>
                  ))}
                </ul>
              </>
            ) : null}
          </>
        )}
        {mine.length ? (
          <>
            <h3 style={{ fontSize: "var(--type-body-sm-size)", margin: "12px 16px 0", color: "var(--muted)" }}>My requests</h3>
            <ul style={{ listStyle: "none", margin: 0, padding: "0 16px" }} aria-label="My requests">
              {mine.map((q) => (
                <li key={q.id} className="task-row">
                  <div style={{ minWidth: 0, overflowWrap: "anywhere" }}>{q.path ? <Link href={q.path} style={{ fontWeight: 600 }}>{q.title}</Link> : <span style={{ fontWeight: 600 }}>{q.title}</span>}{q.reason ? <div className="muted">Reason: {q.reason}</div> : null}</div>
                  <span className="task-due">{q.detail}</span>
                  <div className="task-act"><Chip cls={q.state.cls} icon={q.state.icon}>{q.state.label}</Chip></div>
                </li>
              ))}
            </ul>
          </>
        ) : null}
      </div>
    </div>
  );
}
