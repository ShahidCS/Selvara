/* Phase 2c (role journeys review, section 8): a Process Owner's and a Risk Analyst's home starts with what is waiting for them, before the
   company's posture. The list is the same object as My Work's (lib/approvalsWaiting.ts actionableFor; production: the server's GET
   ws/data/actionable), so the two never disagree. Nothing is decided here: each row opens its record, or My Work for an item the role does
   not open. Status is never colour alone: overdue rows carry the "Overdue" chip and the due text. */
import { useSyncExternalStore } from "react";
import { Empty, Icon, StatusChip, activate } from "@/components/ui";
import { actionableFor } from "@/lib/approvalsWaiting";
import { dueText, isOverdue, KIND_LABEL } from "@/lib/actionable";
import { useApp, useData } from "@/lib/store";
import { useGo } from "@/lib/route";
import { wsMeta } from "@/services/ws";

const SHOWN = 5;

export function MyQueue() {
  useData(); const role = useApp((s) => s.role); const go = useGo();
  useSyncExternalStore(wsMeta.subscribe, () => wsMeta.get().actionable, () => wsMeta.get().actionable);
  const a = actionableFor(role); const k = a.counts;
  const top = a.tasks.slice(0, SHOWN);
  const figs: [string, number][] = [["Overdue", k.overdue], ["Due this week", k.dueWeek], ["Decisions waiting", k.decisions], ["Policies to acknowledge", k.policies]];
  return (
    <section className="panel-soft" aria-labelledby="queue-h" data-tour="overview-queue">
      <div className="focus-top">
        <div><span className="eyebrow focus-why">Your queue</span><h2 id="queue-h" style={{ margin: "4px 0 0", fontSize: "var(--type-title-lg-size)", fontWeight: 500 }}>{k.open ? `${k.open} open task${k.open === 1 ? "" : "s"}` : "No open tasks"}</h2></div>
        <div className="focus-figs">{figs.map(([l, n]) => <div key={l}><span className="eyebrow">{l}</span><b>{n}</b></div>)}</div>
      </div>
      <div className="feed">
        {!top.length ? <Empty compact icon="check" title="Nothing is waiting for you" /> : null}
        {top.map((t) => (
          <div key={t.id} className="feed-item clickable" {...activate(() => go(t.path ?? "/ws/work"))}>
            <span className="dot" aria-hidden="true" style={{ marginTop: 5, background: isOverdue(t, a.today) ? "var(--bad-ink)" : "var(--accent)" }} />
            <div className="fi"><div className="ft" style={{ WebkitLineClamp: 2 }}>{t.title}</div>
              <div className="fm" style={{ display: "flex", flexWrap: "wrap", gap: 6, alignItems: "center", marginTop: 4 }}>
                {isOverdue(t, a.today) ? <StatusChip s="Overdue" /> : null}<span>{KIND_LABEL[t.kind]}, {dueText(t, a.today)}</span></div></div>
          </div>
        ))}
      </div>
      {a.tasks.length > SHOWN ? <div className="btngrp"><button className="btn btn-secondary" onClick={() => go("/ws/work")}><Icon name="work" />All {a.tasks.length} tasks in My work</button></div> : null}
    </section>
  );
}
