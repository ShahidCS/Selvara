import { LinkedIncidents } from "@/components/kit/LinkedIncidents";
import { useRecordField } from "@/hooks/useRecordField";
import { ExplainCard } from "@/components/kit/ExplainCard";
import { explainIssue } from "@/lib/insights";
import { Empty, Icon, Page, Stepper, StatusChip, When, IconAction } from "@/components/ui";
import { useLayer } from "@/hooks/useLayer";
import { bumpData, useApp, useData } from "@/lib/store";
import { useGo } from "@/lib/route";
import { clampText } from "@/lib/security";
import { wsLog } from "@/lib/audit";
import { iAm } from "@/lib/grcSod";
import * as svc from "@/features/issues/services/issues";
import { useRiskDrawer } from "@/features/risk";
import { DueText, attempt, openAddTask, openDecideClosure, openDelete, openLink, openProposeClosure, openReopen } from "./IssueLayers";
import { ClosureRejected } from "@/components/kit/ClosureRejected";
import { RecordTabs } from "@/components/kit/ActivityPanel";
import { stampsOf } from "@/services/activity";
import Link from "next/link";
import { API_ON, modAllowed } from "@/lib/rbac";

/* eslint-disable @typescript-eslint/no-explicit-any */
const STEPS = svc.ISSUE_STATUSES.map((s) => ({ key: s, label: s }));

/** What the issue came from: an audit finding (its engagement opens for a role with Audits), or the text the server stored. */
function IssueSource({ source, opens, go }: { source: string; opens: boolean; go: (href: string) => void }) {
  const m = /^([A-Z]+-[A-Za-z0-9]+)\/(F-[A-Za-z0-9]+)$/.exec(source); if (!m) return <>{source}</>;
  const text = `Audit finding ${m[2]}, ${m[1]}`; const href = `/ws/audits/${encodeURIComponent(m[1])}`;
  return opens ? <Link href={href} onClick={(e) => { e.preventDefault(); go(href); }}>{text}</Link> : <>{text}</>;
}
/** An issue as a page (`/ws/issues/:id`): status and closure workflow, root cause, tasks, links. Every action is the same service call as the old drawer;
 *  the short dialogs (closure note, add task, link, delete) remain dialogs. */
export function IssueDetail({ id }: { id: string }) {
  useData(); const role = useApp((s) => s.role);
  const L = useLayer(); const go = useGo(); const openRisk = useRiskDrawer();
  const back = { href: "/ws/issues", label: "Issues" };
  const i: any = svc.issFind(id);
  const [rc, setRc, rcSaved] = useRecordField(i, String(i?.rootCause ?? "")); const [ca, setCa, caSaved] = useRecordField(i, String(i?.corrective ?? ""));
  if (!i) return <Page title="Issue not found" back={back}><Empty icon="issues" title="No such issue">There is no issue with the ID &ldquo;{id}&rdquo;. It may have been removed, or the link may be wrong.</Empty></Page>;
  svc.issInit(i);
  const doneTasks = i.tasks.filter((t: any) => t.done).length;
  const high = svc.isHighSev(i.sev);
  const writeWhy = svc.whyCannotWrite();
  const pend = svc.pendingClosure(i);
  const contentWhy = svc.whyCannotEditContent(i); const reopening = i.status === "Closed"; const reopenWhy = reopening ? svc.whyCannotReopen() : null;
  const verifyWhy = pend ? svc.whyCannotVerify(i) : null;
  const proposeWhy = svc.whyCannotProposeClose(i);
  const delWhy = svc.whyCannotDelete(i);
  const dis = (why: string | null) => ({ disabled: !!why, title: why || undefined });
  const setStatus = (s: string) => attempt(L, async () => { const r = await svc.setIssueStatus(id, s); if (!r) return; L.toast(i.id + " moved to " + s); bumpData(); });
  const saveRca = () => attempt(L, async () => { await svc.saveRca(id, clampText(rc, 2000), clampText(ca, 2000)); rcSaved(); caSaved(); wsLog("issue.rca.saved", i.id, "Control"); L.toast("Root cause saved"); });
  const toggle = (ti: number) => attempt(L, async () => { await svc.toggleTask(id, ti); bumpData(); });
  const step = Math.max(0, svc.ISSUE_STATUSES.indexOf(i.status));

  return (
    <Page title={i.title} rid={i.id} back={back} acts={<>
      <StatusChip s={i.sev} /><StatusChip s={i.status} />
      <IconAction icon="edit" label="Edit" {...dis(writeWhy)} onClick={() => go(`/ws/issues/${encodeURIComponent(id)}/edit`)} />
      <button className="btn btn-ghost" {...dis(delWhy)} onClick={() => openDelete(L, id, () => go("/ws/issues"))}><Icon name="trash" />Delete</button>
    </>}>
      <RecordTabs kind="issue" id={i.id} stamps={stampsOf("issue", i, API_ON)}>
      <div className="scroll rec-scroll">
        {pend ? (
          <div className="card" style={{ background: "var(--warn-bg)", borderColor: "var(--warn-ink)", marginBottom: 12 }} role="alert"><div className="c-body" style={{ padding: 12 }}>
            <div style={{ fontWeight: 600 }}><Icon name="clock" /> Closure awaiting verification</div>
            <div style={{ fontSize: "var(--type-body-sm-size)", color: "var(--muted)", margin: "3px 0 8px" }}>Proposed by {pend.requestedBy}: {i.closure?.note}</div>
            <div className="btngrp">
              <button className="btn btn-primary btn-decide sm" {...dis(verifyWhy)} onClick={() => openDecideClosure(L, id, "verify")}><Icon name="check" />Verify and close</button>
              <button className="btn btn-secondary sm" {...dis(verifyWhy)} onClick={() => openDecideClosure(L, id, "reject")}><Icon name="x" />Reject</button>
              {iAm(pend.requestedBy) ? <button className="btn btn-ghost sm" onClick={() => attempt(L, async () => { await svc.withdrawClosure(id); L.toast("Closure withdrawn"); bumpData(); })}><Icon name="back" />Withdraw</button> : null}
            </div>
            {verifyWhy ? <p className="field help" style={{ margin: "6px 0 0" }}>{verifyWhy}</p> : null}
          </div></div>
        ) : null}

        {i.rejected && !pend ? <ClosureRejected r={i.rejected} /> : null}

        <div className="rec-grid">
          <div className="rec-main">
            <div className="card"><div className="c-head"><h2>Progress</h2></div>
              <div className="c-body">
                <Stepper label="Issue progress" steps={STEPS} current={step} overdue={/Overdue/.test(i.due) && i.status !== "Closed"} futureLabel="Next" />
                {/* the current status is a state, not a button; only the other statuses are offered as moves */}
                <div className="btngrp" style={{ marginTop: 12, alignItems: "center" }}>
                  <span style={{ fontSize: "var(--type-body-sm-size)", color: "var(--muted)" }}>Status</span> <StatusChip s={i.status} />
                  <span style={{ fontSize: "var(--type-body-sm-size)", color: "var(--muted)", marginLeft: 8 }}>Move to</span>
                  {svc.ISSUE_STATUSES.filter((s) => s !== i.status).map((s) => {
                    const toClosed = s === "Closed" && high;
                    const why = toClosed ? proposeWhy : pend ? "A closure is awaiting verification." : writeWhy || reopenWhy;
                    return <button key={s} className="btn btn-secondary sm" disabled={!!why} title={why || undefined} onClick={() => (toClosed ? openProposeClosure(L, id) : reopening ? openReopen(L, id, s) : setStatus(s))}>{toClosed ? "Propose closure" : s}</button>;
                  })}
                </div>
                {high && i.status !== "Closed" ? <p className="field help" style={{ margin: "8px 0 0" }}>Closing a {i.sev} issue needs a verifier who is not the assignee, the owner or the person proposing, with a verification note.</p> : null}
                {writeWhy ? <p className="field help" style={{ margin: "8px 0 0" }} role="note">{writeWhy}</p> : null}
              </div></div>

            {/* GAP-028: the owner's progress notes from My Work (their role cannot open Issues), newest first */}
            {Array.isArray(i.notes) && i.notes.length ? (
              <div className="card" data-testid="issue-progress-notes"><div className="c-head"><h2>Progress notes</h2><span className="sub">From the owner, in My Work</span></div><div className="c-body">
                <ol aria-label="Progress notes, newest first" style={{ listStyle: "none", margin: 0, padding: 0, display: "flex", flexDirection: "column", gap: 8 }}>
                  {i.notes.slice().reverse().map((n: { at: number; by: string; text: string }, k: number) => (
                    <li key={`${n.at}-${k}`} style={{ borderLeft: "2px solid var(--line)", paddingLeft: 10 }}>
                      <div style={{ fontSize: "var(--type-caption-size)", color: "var(--muted)" }}>{n.by}, <When at={n.at} /></div>
                      <div style={{ fontSize: "var(--type-body-sm-size)", whiteSpace: "pre-wrap", overflowWrap: "anywhere" }}>{n.text}</div>
                    </li>
                  ))}
                </ol>
              </div></div>
            ) : null}

            {/* BP-001: every closure the issue was reopened from, newest first */}
            {Array.isArray(i.closures) && i.closures.length ? (
              <div className="card" data-testid="issue-closure-history"><div className="c-head"><h2>Earlier closures</h2></div><div className="c-body">
                <ol aria-label="Earlier closures, newest first" style={{ listStyle: "none", margin: 0, padding: 0, display: "flex", flexDirection: "column", gap: 8 }}>
                  {i.closures.slice().reverse().map((c: any, k: number) => (
                    <li key={k} style={{ borderLeft: "2px solid var(--line)", paddingLeft: 10, fontSize: "var(--type-body-sm-size)", overflowWrap: "anywhere" }}>
                      {c.closure ? <div>Closure proposed by {c.closure.by} on <When at={c.closure.at} />: {c.closure.note}</div> : null}
                      {c.verification ? <div>Verified by {c.verification.by} on <When at={c.verification.at} />: {c.verification.note}</div> : null}
                      {c.closedBy ? <div>Closed by {c.closedBy.by} on <When at={c.closedBy.at} /></div> : null}
                      <div>Reopened by {c.reopenedBy} on <When at={c.reopenedAt} />: {c.reason}</div>
                    </li>
                  ))}
                </ol>
              </div></div>
            ) : null}

            <div className="card"><div className="c-head"><h2>Root cause &amp; corrective action</h2></div><div className="c-body">
              <div className="field"><label htmlFor={`rc-${id}`}>Root cause</label><textarea className="input" id={`rc-${id}`} rows={3} maxLength={2000} style={{ resize: "vertical" }} placeholder="Why did this happen?" readOnly={!!contentWhy} value={rc} onChange={(e) => setRc(e.target.value)} /></div>
              <div className="field"><label htmlFor={`ca-${id}`}>Corrective action</label><textarea className="input" id={`ca-${id}`} rows={3} maxLength={2000} style={{ resize: "vertical" }} placeholder="What will prevent recurrence?" readOnly={!!contentWhy} value={ca} onChange={(e) => setCa(e.target.value)} /></div>
              <button className="btn btn-secondary sm" {...dis(contentWhy)} onClick={saveRca}><Icon name="check" />Save root cause</button>
              {contentWhy && !writeWhy ? <p className="field help" style={{ margin: "8px 0 0" }} role="note">{contentWhy}</p> : null}
            </div></div>

            <div className="card"><div className="c-head"><h2>Tasks</h2><span className="sub">{doneTasks} of {i.tasks.length} done</span></div><div className="c-body">
              {i.tasks.length ? i.tasks.map((t: any, ti: number) => (
                <label key={ti} className="listrow" style={{ border: "1px solid var(--line)", borderRadius: 8, marginBottom: 6, cursor: "pointer", display: "flex", alignItems: "center", gap: 8, padding: "8px 10px" }}>
                  <input type="checkbox" checked={!!t.done} disabled={!!contentWhy} onChange={() => toggle(ti)} />
                  <span style={t.done ? { textDecoration: "line-through", color: "var(--muted)" } : undefined}>{t.text}</span>
                </label>
              )) : <Empty compact icon="issues" title="No tasks yet" />}
              <IconAction icon="plus" label="Add task" sm {...dis(contentWhy)} onClick={() => openAddTask(L, id)} />
            </div></div>
          </div>

          <aside className="rec-side">
            <ExplainCard e={explainIssue(i)} record={{ mod: "issues", id: i.id }} />
            <div className="card"><div className="c-head"><h2>Details</h2></div><div className="c-body">
              <dl className="meta-grid"><dt>Severity</dt><dd><StatusChip s={i.sev} /></dd><dt>Owner</dt><dd>{i.owner}</dd><dt>Due</dt><dd><DueText due={i.due} />{i.dueDate ? <span style={{ color: "var(--muted)" }}> ({i.dueDate})</span> : null}</dd><dt>Status</dt><dd><StatusChip s={i.status} /></dd>
                {i.source ? <><dt>Source</dt><dd><IssueSource source={String(i.source)} opens={modAllowed(role, "ws", "audits")} go={go} /></dd></> : null}
                {delWhy && !writeWhy ? <><dt>Delete</dt><dd style={{ color: "var(--muted)" }}>{delWhy}</dd></> : null}
                {i.verification ? <><dt>Verified closure</dt><dd>{i.verification.by} on <When at={i.verification.at} />: {i.verification.note} (proposed by {i.verification.proposedBy})</dd></> : null}</dl>
            </div></div>
            <div className="card"><div className="c-head"><h2>Linked controls &amp; risks</h2></div><div className="c-body">
              <div className="btngrp" style={{ marginBottom: 8 }}>
                {i.linkedControls.length + i.linkedRisks.length === 0 ? <span style={{ color: "var(--muted)", fontSize: "var(--type-body-sm-size)" }}>Nothing linked</span> : null}
                {i.linkedControls.map((c: string) => <button key={"c" + c} className="fchip" onClick={() => go(`/ws/controls/${encodeURIComponent(c)}`)}><Icon name="controls" />{c}</button>)}
                {i.linkedRisks.map((r: string) => <button key={"r" + r} className="fchip" onClick={() => openRisk(r)}><Icon name="risk" />{r}</button>)}
              </div>
              <div className="btngrp">
                <IconAction icon="controls" label="Link control" sm {...dis(contentWhy)} onClick={() => openLink(L, id, "control")} />
                <IconAction icon="risk" label="Link risk" sm {...dis(contentWhy)} onClick={() => openLink(L, id, "risk")} />
              </div>
            </div></div>
            <LinkedIncidents kind="issue" id={i.id} />
          </aside>
        </div>
      </div>
      </RecordTabs>
    </Page>
  );
}
