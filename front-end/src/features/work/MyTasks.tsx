import { useSyncExternalStore } from "react";
import Link from "next/link";
import { Chip, Empty, Icon } from "@/components/ui";
import { useLayer } from "@/hooks/useLayer";
import { useApp, useData } from "@/lib/store";
import { useGo } from "@/lib/route";
import { publishedPolicies } from "@/lib/me";
import { actionableFor } from "@/lib/approvalsWaiting";
import { dueText, isOverdue, KIND_LABEL, type ActionItem, type AckItem, type Actionable } from "@/lib/actionable";
import { openPolicyReader } from "@/components/kit/PolicyViewer";
import { wsMeta } from "@/services/ws";
import { DELEGATION_PAGE, canDelegate } from "@/lib/accountSections";
import { openOwned } from "./OwnedDialogs";

/** WS9: what is waiting for the person (lib/approvalsWaiting.ts actionableFor), the one object behind My Work's header, cards and this list,
 *  the header pill and the sidebar badge. Re-read whenever the data or the server's copy changes. */
export function useActionable(role: string): Actionable {
  useData(); useApp((s) => s.role);
  useSyncExternalStore(wsMeta.subscribe, () => wsMeta.get().actionable, () => wsMeta.get().actionable);
  return actionableFor(role);
}
const CHIP: Partial<Record<ActionItem["kind"], string>> = { "policy-approve": "info", "policy-publish": "info", approval: "info", "access-request": "info", "risk-review": "info", "evidence-review": "info", "evidence-request": "warn", "ai-signal": "warn" };
const BUTTON: Partial<Record<ActionItem["kind"], string>> = { "policy-approve": "Open review", "policy-review": "Open review", "evidence-request": "Open request", "evidence-review": "Review" };

/** My tasks: every open task, sorted by due date with the overdue ones first, then the policies to acknowledge. A button opens the task's
 *  page; nothing is completed from here (A6), except an acknowledgement, recorded under the policy's text (B3), and (GAP-028/GAP-045, in
 *  production and the demonstration) the owner's updates to an issue, treatment action or AI system in a module their role cannot open
 *  (Update, OwnedDialogs). */
export default function MyTasks({ role }: { role: string }) {
  const L = useLayer(); const go = useGo();
  const a = useActionable(role); const today = a.today;
  const ack = async (t: AckItem) => {
    const p = publishedPolicies().find((x: { id: string }) => x.id === t.policyId) as { id: string; name: string; ver: string; owner: string } | undefined;
    if (!p) { L.toast("This policy is not published, so it cannot be acknowledged", false); return; }
    openPolicyReader(L, p); // WS6: the policy viewer; Acknowledge opens once the text has been read to its end
  };
  const row = { display: "flex", justifyContent: "space-between", gap: 12, alignItems: "center", padding: "10px 0", borderBottom: "1px solid var(--line)", flexWrap: "wrap" } as const;
  return (
    <div className="card" style={{ flex: "1 1 420px" }} data-testid="my-tasks" data-tour="work-tasks">
      <div className="c-head"><h2>My tasks</h2><span className="sub">{a.counts.open} open{a.counts.policies ? `, ${a.counts.policies} to acknowledge` : ""}</span>
        {/* WS1: next to the decisions, for the roles that can hand over their approver slot (Your account › Out of office & delegation) */}
        {canDelegate(role) ? <div className="r"><Link className="btn btn-ghost sm" href={DELEGATION_PAGE} data-tour="work-delegate"><Icon name="calendar" />Away? Delegate your approvals</Link></div> : null}</div>
      <div className="c-body flush">
        {!a.tasks.length && !a.acks.length ? <Empty compact icon="check" title="No open tasks">Nothing is waiting on you.</Empty> : (
          <>
            {a.tasks.length ? (
              <ul style={{ listStyle: "none", margin: 0, padding: "0 16px" }} aria-label="Open tasks">
                {a.tasks.map((t) => {
                  const late = isOverdue(t, today);
                  return (
                    <li key={t.id} style={row} data-kind={t.kind}>
                      <div style={{ minWidth: 0 }}>
                        <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}><Chip cls={CHIP[t.kind] ?? "neutral"}>{KIND_LABEL[t.kind]}</Chip><span style={{ fontWeight: 600 }}>{t.title}</span></div>
                        <div className="sub" style={{ fontSize: "var(--type-caption-size)", marginTop: 2 }}>{t.detail}</div>
                      </div>
                      <div style={{ display: "flex", gap: 10, alignItems: "center" }}>
                        <span style={{ fontSize: "var(--type-label-sm-size)", fontWeight: 600, whiteSpace: "nowrap", color: late ? "var(--bad-ink)" : "var(--muted)", display: "inline-flex", gap: 4, alignItems: "center" }}>{late ? <Icon name="alert" /> : null}{dueText(t, today)}</span>
                        {t.path ? <button className="btn btn-primary sm" onClick={() => go(t.path!)}>{BUTTON[t.kind] ?? "Open"}</button>
                          : t.own ? <button className="btn btn-primary sm" onClick={() => openOwned(L, t.own!)} aria-label={`Update: ${t.title}`}>Update</button> : null}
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
                    <li key={t.id} style={row}>
                      <div style={{ minWidth: 0 }}>
                        <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}><Chip cls="neutral">Acknowledge</Chip><span style={{ fontWeight: 600 }}>{t.title}</span></div>
                        <div className="sub" style={{ fontSize: "var(--type-body-sm-size)", marginTop: 2 }}>Read the published policy and acknowledge it.</div>
                      </div>
                      <button className="btn btn-primary sm" onClick={() => void ack(t)}>Acknowledge</button>
                    </li>
                  ))}
                </ul>
              </>
            ) : null}
          </>
        )}
      </div>
    </div>
  );
}
