import { inAuditorScope } from "@/services/audits";
import { API_ON } from "@/lib/rbac";
import { useEffect } from "react";
import { Chip, Empty, Icon, IconAction, InfoTip, Page, Ring, Table, Timeline, When, type TimelineItem } from "@/components/ui";
import { workStatusOf } from "@/lib/policyStatus";
import { policyWindowText, requestWindowH } from "@/lib/rulesWs";
import { PolicyStatusChip } from "./PolicyStatusChip";
import { useLayer } from "@/hooks/useLayer";
import type { LayerApi } from "@/components/shell/LayerProvider";
import { ackOf } from "@/lib/me";
import { useApp, useData } from "@/lib/store";
import { getActor } from "@/lib/sod";
import { useGo } from "@/lib/route";
import { isoDay, uiMessage } from "@/lib/grcSod";
import { FeedbackItem, openFeedbackReply, openPolicyReader, openPolicyViewer, type Choice, type Decision } from "@/components/kit/PolicyViewer";
import { feedbackOnPolicy } from "@/services/policyReading";
import type { PolicyReading } from "@/lib/policyReading";
import * as svc from "@/features/policies/services/policies";
import { openEmergencyReview } from "./emergencyReview";
import { ChangeApproverForm, ReassignForm, SubmitForm, VER_ICON, VER_TONE, Why, openMapControl, reasonModal } from "./PolicyLayers";
import { RecordTabs } from "@/components/kit/ActivityPanel";
import { emergencyNotesOf, nextReason, reviewRequestOf } from "@/lib/policyApprovals";
import { inForceUntil, startedText, waitsForOwner } from "@/lib/policyEmergency";
import { stampsOf } from "@/services/activity";
import { sentence } from "@/lib/format";

const STEPS = [{ key: "draft", label: "Draft" }, { key: "review", label: "In review" }, { key: "approved", label: "Approved" }, { key: "published", label: "Published" }];
const STEP_OF: Record<string, number> = { Draft: 0, "In review": 1, Approved: 2 };
const tone = (what: string): TimelineItem["tone"] => (/publish|approv/i.test(what) ? "ok" : /reject|return|withdraw|emergency/i.test(what) ? "bad" : "brand");

/** The version's progress, spread evenly across the card: one equal column per stage, the label centred under its dot and a line from each
 *  dot to the next (green once the stage it leads to is reached, dashed before that). The same reading as the shared Stepper: the current
 *  stage carries `aria-current="step"`, and each stage says Done, Current or Projected in words, never by colour alone. */
function ProgressTrack({ label, steps, current }: { label: string; steps: { key: string; label: string }[]; current: number }) {
  return (
    <ol aria-label={label} style={{ listStyle: "none", margin: 0, padding: 0, display: "grid", gridTemplateColumns: `repeat(${steps.length},minmax(0,1fr))` }}>
      {steps.map((s, i) => {
        const st = i < current ? "done" : i === current ? "now" : "next";
        const fill = st === "done" ? "var(--ok-ink)" : st === "now" ? "var(--accent)" : "var(--surface)";
        return (
          <li key={s.key} aria-current={i === current ? "step" : undefined} style={{ position: "relative", display: "flex", flexDirection: "column", alignItems: "center", gap: 3, minWidth: 0, textAlign: "center" }}>
            {i ? <span aria-hidden="true" style={{ position: "absolute", top: 7, insetInlineStart: "calc(-50% + 14px)", insetInlineEnd: "calc(50% + 14px)", borderTop: st === "next" ? "2px dashed var(--line-2)" : "2px solid var(--ok-ink)" }} /> : null}
            <span aria-hidden="true" style={{ width: 16, height: 16, marginBottom: 5, borderRadius: "var(--radius-full)", background: fill, border: `2px solid ${st === "next" ? "var(--line-2)" : fill}`, color: "var(--surface)", display: "inline-flex", alignItems: "center", justifyContent: "center" }}>{st === "done" ? <Icon name="check" style={{ width: 10, height: 10 }} /> : null}</span>
            <span className="step-l">{s.label}</span>
            <span className="step-n">{st === "done" ? "Done" : st === "now" ? "Current" : "Projected"}</span>
          </li>
        );
      })}
    </ol>
  );
}

/** The started draft waits for its owner: the step for them, and who takes it for everyone else. */
const submitStep = (p: { owner: string }, s: NonNullable<ReturnType<typeof svc.unapprovedOf>>) =>
  svc.isPolicyOwner(p) ? `Submit draft v${s.working?.ver} for review.` : `The policy owner (${p.owner}) submits draft v${s.working?.ver} for review.`;
/** For Company Admins: an emergency change is in force although its retrospective approval was rejected or ran out. They put the last approved
 *  version back in force, or start a normal approval of the text; the service checks both again. */
function UnapprovedCard({ id, p, s, L }: { id: string; p: { name: string; owner: string }; s: NonNullable<ReturnType<typeof svc.unapprovedOf>>; L: LayerApi }) {
  const restoreWhy = svc.whyCannotRestore(p), startWhy = svc.whyCannotStartApproval(p); const na = s.version.normalApproval;
  return (
    <section className="card" aria-labelledby="pol-unapproved" data-testid="policy-unapproved" style={{ boxShadow: "none", background: "var(--warn-bg)", borderColor: "var(--warn-ink)", marginBottom: 12 }}><div className="c-body" style={{ padding: 12 }}>
      <h2 id="pol-unapproved" style={{ fontSize: "var(--type-body-md-size)", margin: 0 }}><Icon name="alert" /> Emergency change v{s.version.ver} is in force without an approval</h2>
      <p style={{ fontSize: "var(--type-body-sm-size)", color: "var(--muted)", margin: "3px 0 8px" }}>
        {s.outcome === "rejected" ? "Its retrospective approval was rejected" : `It was not approved within ${svc.EMERGENCY_DAYS} business days`}{s.version.exceptionId ? ` (${s.version.exceptionId})` : ""}. Members read this text {s.underWay ? "meanwhile" : "until you decide"}.{" "}
        {s.underWay && na ? <>{na.by} started a normal approval of it on <When at={na.at} />: version v{na.ver} replaces it once it is approved and published.</>
          : s.working ? [startedText(s), `${s.approved ? `Put v${s.approved.ver}, the last approved version, back in force, or have` : "Have"} v${s.working.ver} approved and published.`].join(" ").trim()
          : s.approved ? `Put v${s.approved.ver}, the last approved version, back in force, or start a normal approval of the text in force.` : "Start a normal approval of the text in force: no earlier version was approved."}
        {waitsForOwner(s) ? ` ${submitStep(p, s)}` : ""}
      </p>
      <div className="btngrp">
        <button className={`btn ${restoreWhy ? "btn-secondary" : "btn-primary"} sm`} disabled={!!restoreWhy} title={restoreWhy || undefined} onClick={() => reasonModal(L, "Put the last approved version back in force", {
          label: "Reason", min: 10, confirm: `Put v${s.approved?.ver} back in force`, intro: <><strong>{p.name}</strong>: v{s.approved?.ver} replaces emergency change v{s.version.ver}, which is withdrawn for good.</>,
          run: async (r) => { const x = await svc.restoreApprovedVersion(id, r); return `v${x.ver} is in force again`; } })}><Icon name="back" />{s.approved ? `Put v${s.approved.ver} back in force` : "Put the last approved version back"}</button>
        <button className="btn btn-secondary sm" disabled={!!startWhy} title={startWhy || undefined} onClick={() => reasonModal(L, "Start a normal approval", {
          label: "Reason", min: 10, confirm: "Start the approval", intro: <><strong>{p.name}</strong>: a new draft with the text of v{s.version.ver}. The policy&apos;s owner submits it to a named approver, who is not one of its authors{s.version.publishedBy ? ` or ${s.version.publishedBy}, who published it` : ""}. v{s.version.ver} stays in force meanwhile.</>,
          run: async (r) => { const x = await svc.startNormalApproval(id, r); return `Draft v${x.ver} created. The policy's owner submits it for review`; } })}><Icon name="ext" />Start a normal approval</button>
      </div>
      <Why t={restoreWhy || (s.underWay ? null : startWhy)} />
    </div></section>
  );
}

/** A policy as a page (`/ws/policies/:id`): progress, details, the workflow actions, acceptance, mapped controls, version history and change log.
 *  Every action is the same service call as before; the short decision dialogs (reason, named approver, successor, control) remain dialogs. */
export function PolicyDetail({ id }: { id: string }) {
  useData(); useApp((s) => s.role);
  useEffect(() => { if (!API_ON) { svc.lapseEmergencies(); svc.lapseReviews(); } }, []); // the demonstration's deadline checks (the server does them before it answers)
  const L = useLayer(); const go = useGo();
  const back = { href: "/ws/policies", label: "Policies" };
  const p = svc.findPolicy(id);
  if (!p) return <Page title="Policy not found" back={back}><Empty icon="policies" title="No such policy">There is no policy with the ID &ldquo;{id}&rdquo;. It may have been removed, or the link may be wrong.</Empty></Page>;
  svc.polInit(p);
  const me = getActor(); const manager = me.base === "admin" || me.base === "owner";
  const live = svc.liveVersion(p), work = svc.workVersion(p);
  const anyBehalf = p.versions.some((v: svc.PolicyVersion) => v.approvedBy && v.approvedOnBehalfOf);
  const state = svc.policyState(p); const workState = workStatusOf(work);
  const open = svc.openExceptions(p);
  const unapproved = svc.unapprovedOf(p); // an emergency change in force although it was rejected or ran out: a Company Admin decides
  const isUnapproved = (x: svc.PolicyException) => !!unapproved && (unapproved.version.exceptionId ?? x.id) === x.id;
  const request = reviewRequestOf(work); // owner decision 2026-12-06 (item 7): the review's request in the approvals queue
  const remind = async () => { try { const out = await svc.remindOutstanding(id); L.toast("Reminder sent to " + out + " people"); } catch (e) { L.toast(uiMessage(e), false); } };
  const editWhy = svc.whyCannotEdit(p), submitWhy = svc.whyCannotSubmit(p), apprWhy = svc.whyCannotApprove(p), pubWhy = svc.whyCannotPublish(p), emWhy = svc.whyCannotEmergency(p), rejWhy = svc.whyCannotReject(p);
  const notes = emergencyNotesOf(p); // an emergency change nobody could decide now: said before it is published and while it waits
  const nextWhy = work?.status === "In review" ? nextReason(p, work.approver) : null; // the named approver published or wrote an undecided emergency change
  const shownWhy = editWhy || (work?.status === "In review" ? apprWhy || svc.whyNoApproval(p) : work?.status === "Approved" ? pubWhy : submitWhy);
  const repeatWhy = svc.whyNoRepeat(p); // one emergency change waits for its decision, or a rejected or lapsed one for a normal approval
  /* WS6: every decision is taken in the policy viewer, on the version the server served (its content hash); the service refuses it otherwise */
  const decide = async (r: PolicyReading, d: Decision): Promise<string> => {
    switch (d.kind) {
      case "approve": await svc.approveVersion(id, { reason: d.reason, effective: d.effective || isoDay(), hash: r.hash }); return "Approved: version is now immutable";
      case "changes": await svc.returnToDraft(id, d.comment, r.hash); return "Returned to draft with your comments";
      case "reject": await svc.rejectVersion(id, { reason: d.reason, hash: r.hash }); return "Rejected: the version is back in draft for its owner";
      case "defer": await svc.deferDecision(id, { remarks: d.remarks, hash: r.hash }); return "Saved: it stays in your queue to decide later";
      case "publish": await svc.publishVersion(id, r.hash); return "Published";
      case "exception": throw new Error("An emergency change is decided in its own review."); // emergencyReview.ts
    }
  };
  const review = (initial?: Choice) => openPolicyViewer(L, `Review ${p.name} v${work?.ver ?? ""}`, { load: () => svc.openForReview(id), decide, initial });
  /** WS6: the retrospective decision on an emergency change is taken in the viewer too, on the emergency version the server served */
  const retro = (x: svc.PolicyException, initial: "approve" | "reject") => openEmergencyReview(L, id, x.id, `Review emergency change ${p.name} v${x.ver}`, initial);
  const feedback = feedbackOnPolicy(p);
  const a = p.acceptance; const myAck = live ? ackOf(me.name, p.id) : null;
  /** A blocked action never looks like the default one: a disabled primary or danger button drops to the secondary style. */
  const btn = (label: string, icon: string, why: string | null, onClick: () => void, cls = "btn-secondary") =>
    <button key={label} className={`btn ${why && cls !== "btn-ghost" ? "btn-secondary" : cls} sm`} disabled={!!why} title={why || undefined} onClick={onClick}><Icon name={icon} />{label}</button>;
  const canAckWhy = !live ? "Only a published policy can be acknowledged." : null;
  const mapped: string[] = p.mappedControls.filter((c: string) => inAuditorScope("controls", c)); // an external auditor: only controls shared with them
  const step = work ? STEP_OF[work.status] ?? 0 : live ? 3 : 0;
  const log: TimelineItem[] = p.changeLog.slice().reverse().map((h: { at: string; ver: string; by: string; action: string; reason: string }, i: number) => ({
    id: String(i), at: h.at, title: `${h.action} (v${h.ver})`, sub: h.reason, actor: h.by, tone: tone(h.action),
  }));

  return (
    <Page title={p.name} rid={p.id} back={back} acts={<PolicyStatusChip s={state} />}>
      <RecordTabs kind="policy" id={id} stamps={stampsOf("policy", p, API_ON)}>
      <div className="scroll rec-scroll">
        {open.map((x: svc.PolicyException) => {
          const st = svc.exceptionState(x);
          const why = svc.whyCannotDecideException(p, x);
          return (
            <div key={x.id} className="card" style={{ boxShadow: "none", background: "var(--warn-bg)", borderColor: "var(--warn-ink)", marginBottom: 12 }} role="alert"><div className="c-body" style={{ padding: 12 }}>
              <div style={{ fontWeight: 600 }}><Icon name="alert" /> Emergency change v{x.ver}: retrospective approval {st === "Overdue" ? "OVERDUE" : "required"} by {x.dueBy}</div>
              <div style={{ fontSize: "var(--type-body-sm-size)", color: "var(--muted)", margin: "3px 0 8px" }}>Published by {x.by} on <When at={x.at} /> ({x.id}). Reason: {sentence(x.reason)} A different admin/owner must approve within {svc.EMERGENCY_DAYS} business days.</div>
              <div className="btngrp">
                {btn("Approve retrospectively", "check", why, () => retro(x, "approve"), "btn-primary")}
                {btn("Reject", "x", why, () => retro(x, "reject"))}
              </div>
              <Why t={notes.waiting[x.id] ?? null} />
              <Why t={why} />
            </div></div>
          );
        })}
        {unapproved && me.base === "admin" ? <UnapprovedCard id={id} p={p} s={unapproved} L={L} /> : null}
        {(p.exceptions as svc.PolicyException[]).filter((x) => (x.status === "Rejected" || x.status === "Expired") && !(me.base === "admin" && isUnapproved(x))).map((x) => <p key={x.id} className="field help" style={{ color: "var(--bad-ink)" }}><Icon name="alert" /> {x.status === "Rejected" ? `Retrospective approval of emergency change v${x.ver} (${x.id}) was rejected by ${x.decidedBy}` : `Emergency change v${x.ver} (${x.id}) was not approved within ${svc.EMERGENCY_DAYS} business days`}{isUnapproved(x) ? `. ${inForceUntil(unapproved!)}${waitsForOwner(unapproved) ? ` ${submitStep(p, unapproved!)}` : ""}` : ", so it does not stay in force (see the version history)."}</p>)}

        <div className="rec-grid">
          <div className="rec-main">
            <div className="card"><div className="c-head"><h2>Progress</h2></div>
              <div className="c-body"><ProgressTrack label="Version progress" steps={STEPS} current={step} /></div></div>

            <div className="card"><div className="c-head"><h2>Details</h2></div><div className="c-body">
              <dl className="meta-grid">
                <dt>Published version</dt><dd>{live ? `v${live.ver}${live.emergency ? " (emergency)" : ""}, ${live.effective ? `effective ${live.effective}` : "effective date not recorded"}` : "None yet"}</dd>
                <dt>Working version</dt><dd>{work ? <>v{work.ver} {workState ? <PolicyStatusChip s={workState} /> : <Chip cls={VER_TONE[work.status]} icon={VER_ICON[work.status]}>{work.status}</Chip>}</> : "None"}</dd>
                <dt>Owner (creator)</dt><dd>{p.owner}</dd>
                <dt>Named approver</dt><dd>{work?.approver ? `${work.approver} (${work.approverRole})` : "Not named"}</dd>
                {work?.status === "In review" ? <><dt>Approval request</dt><dd>{request
                  ? <>{request.status === "Pending" ? <>Pending, lapses <When at={request.expiresAt} /> ({policyWindowText(requestWindowH(request))} to decide; if not decided by then, the version returns to draft)</> : request.status}</>
                  : work.requestId ? "Not available to your role" : "None: submitted before approvals used the queue, so it does not expire"}</dd></> : null}
                <dt>Next review</dt><dd>{p.review}</dd>
              </dl>
            </div></div>

            <div className="card"><div className="c-head"><h2>Workflow</h2>{manager ? <div className="r"><InfoTip end label="About the workflow rules">Only the creator edits content. Approval and publication are separate audited steps by the named approver, who is never the author or a last editor. Editing a published policy starts a new draft version; the published one stays immutable.</InfoTip></div> : null}</div><div className="c-body">
              {manager ? (
                <>
                  {(() => {
                    /* the next step in the lifecycle is the one primary action; the others are secondary; blocked ones sit apart with the reason below */
                    /* `ix`: a low-consequence action, shown as its icon with the label on hover and focus; a decision keeps its label */
                    const acts: { label: string; icon: string; why: string | null; run: () => void; cls?: string; ix?: boolean }[] = [
                      { label: "Submit for review", icon: "ext", why: submitWhy, run: () => L.openModal("Submit for review", <SubmitForm id={id} L={L} />), cls: "btn-primary" },
                      { label: "Approve", icon: "check", why: apprWhy || svc.whyNoApproval(p), cls: "btn-primary", run: () => review("approve") },
                      { label: "Publish", icon: "ext", why: pubWhy, run: () => review(), cls: "btn-primary" },
                      { label: !work && live ? "New draft version" : "Edit", icon: "edit", why: editWhy, ix: true, run: () => go(`/ws/policies/${encodeURIComponent(id)}/edit`) },
                      { label: "Request changes", icon: "back", why: rejWhy ? apprWhy : null, ix: true, run: () => review("changes") },
                      ...(work?.status === "In review" ? [{ label: "Reject", icon: "x", why: rejWhy, run: () => review("reject") }] : []),
                      ...(work?.status === "In review" ? [{ label: "Withdraw", icon: "back", why: svc.isPolicyOwner(p) ? null : "Only the policy owner can withdraw.", run: () => reasonModal(L, "Withdraw from review", { label: "Reason", min: 10, confirm: "Withdraw", run: async (r) => { await svc.returnToDraft(id, r); return "Withdrawn to draft"; } }) }] : []),
                      { label: "Emergency publish", icon: "alert", why: emWhy, cls: "btn-danger", run: () => reasonModal(L, "Emergency change", { label: "Emergency justification", min: 20, confirm: "Publish now (creates exception)", danger: true, intro: notes.publish ? <span role="note"><Icon name="alert" /> {notes.publish}</span> : undefined,
                        run: async (r) => { const x = await svc.emergencyPublish(id, r); return `Published. Retrospective approval due by ${x.dueBy}${x.warning ? ". Nobody in your company can decide it now: this page says what to do" : ""}`; } }) },
                      ...(work?.status === "Approved" ? [{ label: "Change approver", icon: "user", why: svc.whyCannotChangeApprover(p), ix: true, run: () => L.openModal("Change approver", <ChangeApproverForm id={id} L={L} />) }] : []),
                      { label: "Reassign owner", icon: "user", why: svc.whyCannotReassign(p), ix: true, run: () => L.openModal("Reassign owner", <ReassignForm id={id} L={L} />) },
                    ];
                    const avail = acts.filter((x) => !x.why), blocked = acts.filter((x) => x.why);
                    const next = avail.find((x) => x.cls === "btn-primary");
                    return (
                      <>
                        {avail.length ? <div className="btngrp">{avail.map((x) => x.ix ? <IconAction key={x.label} sm icon={x.icon} label={x.label} onClick={x.run} /> : btn(x.label, x.icon, null, x.run, x === next || x.cls === "btn-danger" ? x.cls : "btn-secondary"))}</div>
                          : <Empty compact icon="policies" title="No workflow action is open to you at this stage" />}
                        {blocked.length ? <>
                          <div className="eyebrow" style={{ margin: "12px 0 6px" }}>Not available now</div>
                          <div className="btngrp">{blocked.map((x) => x.ix ? <IconAction key={x.label} sm icon={x.icon} label={x.label} disabled title={x.why || undefined} onClick={x.run} /> : btn(x.label, x.icon, x.why, x.run, "btn-ghost"))}</div>
                        </> : null}
                      </>
                    );
                  })()}
                  <Why t={shownWhy} />
                  {nextWhy && nextWhy !== shownWhy ? <Why t={`${work?.approver}, the named approver, cannot approve v${work?.ver}. ${nextWhy}`} /> : null}
                  {me.base === "admin" && (work?.status === "Draft" || work?.status === "In review") ? <Why t={repeatWhy} /> : null}
                </>
              ) : <p className="field help" role="note">Read-only for your role. Members read and acknowledge policies; auditors have read access.</p>}
            </div></div>

            <div className="card"><div className="c-head"><h2>Policy text</h2><span className="sub">{live ? `Published v${live.ver}` : work ? `Draft v${work.ver}, not published` : ""}</span></div><div className="c-body">
              {(live?.body || (manager ? work?.body : "")) ? <div style={{ whiteSpace: "pre-wrap", lineHeight: "var(--type-body-md-lh)", maxWidth: "75ch" }}>{live?.body || work?.body}</div>
                : <p className="field help" style={{ margin: 0 }}>{live ? "No text has been written for this version." : "The text is shown here once the policy is published."}</p>}
            </div></div>
            <div className="card"><div className="c-head"><h2>Version history</h2><span className="sub">Immutable once approved</span></div><div className="c-body flush" style={{ padding: 0 }}>
              <Table cols={[{ t: "Version" }, { t: "State" }, { t: "Author" }, { t: "Last editor" }, { t: "Approved by" }, ...(anyBehalf ? [{ t: "On behalf of" }] : []), { t: "Approved on" }, { t: "Effective" }, { t: "Why" }]}>
                {p.versions.slice().reverse().map((v: svc.PolicyVersion, i: number) => (
                  <tr key={i}><td className="strong num">v{v.ver}</td><td><Chip cls={VER_TONE[v.status]} icon={VER_ICON[v.status]}>{v.status}</Chip>{v.emergency ? <> <Chip cls="bad" icon="alert">Emergency</Chip></> : null}{v.withdrawn ? <> <Chip cls="bad" icon="x">{v.withdrawn === "rejected" ? "Rejected" : "Not approved in time"}</Chip></> : null}</td>
                    <td>{v.author}</td><td>{v.lastEditor || "—"}</td><td>{v.approvedBy ? v.approvedBy : v.approver ? `Awaiting ${v.approver}` : "—"}</td>{anyBehalf ? <td>{v.approvedBy && v.approvedOnBehalfOf ? `${v.approvedOnBehalfOf} (delegation)` : "—"}</td> : null}<td style={{ whiteSpace: "nowrap" }}>{v.approvedBy ? <When at={v.approvedAt} empty="—" /> : "—"}</td><td><When at={v.effective} empty="—" /></td><td style={{ whiteSpace: "normal", minWidth: 200 }}>{v.note}</td></tr>
                ))}
              </Table>
            </div></div>
          </div>

          <aside className="rec-side">
            <div className="card"><div className="c-head"><h2>Acceptance</h2>
              {live && (manager || (me.base !== "auditor" && !myAck)) ? <div className="r">
                {manager ? <IconAction sm icon="bell" label="Remind outstanding" onClick={() => remind()} /> : null}
                {me.base !== "auditor" && !myAck ? <IconAction sm icon="check" label="Read & acknowledge" disabled={!!canAckWhy} title={canAckWhy || undefined} onClick={() => openPolicyReader(L, p)} /> : null}
              </div> : null}</div><div className="c-body">
              {live ? (
                <>
                  <div style={{ display: "flex", alignItems: "center", gap: 10, marginBottom: 10 }}>
                    <Ring pct={a.required ? Math.round((a.done / a.required) * 100) : 0} size={60} color="var(--accent)" />
                    <div><div style={{ fontWeight: 600 }}>{a.done} / {a.required} accepted</div><div style={{ fontSize: "var(--type-body-sm-size)", color: "var(--muted)" }}>{API_ON ? `Members who acknowledged v${live.ver}, of those whose role acknowledges (not auditors, vendors or viewers)` : `Workforce acknowledgement of v${live.ver} (demo figures)`}</div></div>
                  </div>
                  {me.base === "auditor" ? <span className="field help" style={{ margin: 0 }}>Auditors review policies; acknowledgement is for the company&apos;s own members.</span>
                    : myAck ? <div className="btngrp"><Chip cls="ok" icon="check">You acknowledged v{live.ver}{myAck.at ? <> on <When at={myAck.at} /></> : ""}</Chip>
                        <button className="btn btn-ghost sm" onClick={() => openPolicyReader(L, p)}><Icon name="policies" />Read</button></div>
                    : null}
                </>
              ) : <p className="field help">Acceptance tracking begins once the policy is published.</p>}
            </div></div>

            {/* WS6: the remarks and concerns members sent on this policy, for its owner only (the server sends them to the owner alone) */}
            {svc.isPolicyOwner(p) ? <div className="card" data-testid="policy-feedback"><div className="c-head"><h2>Remarks and concerns</h2><span className="sub">{feedback.filter((f) => f.status === "Open").length} open</span></div><div className="c-body" style={{ display: "flex", flexDirection: "column", gap: 10 }}>
              {feedback.length ? feedback.map((f) => <FeedbackItem key={f.id} f={f} head={<>{f.type === "concern" ? "Concern" : "Remark"} on v{f.ver}</>}
                action={f.canRespond ? <div className="btngrp" style={{ marginTop: 4 }}><IconAction sm icon="message" label="Respond" name={`Respond to ${f.by}`} onClick={() => openFeedbackReply(L, f, true)} /></div> : null} />)
                : <Empty compact icon="policies" title="No remarks or concerns">Members&apos; remarks and concerns on this policy appear here, kept with the version they read.</Empty>}
            </div></div> : null}

            <div className="card"><div className="c-head"><h2>Mapped controls</h2>{manager ? <div className="r"><IconAction sm icon="plus" label="Map control" onClick={() => openMapControl(L, id)} /></div> : null}</div><div className="c-body">
              <div className="btngrp">
                {mapped.length ? mapped.map((c: string, i: number) => <span key={i} className="tag num">{c}</span>) : <span style={{ color: "var(--muted)", fontSize: "var(--type-body-sm-size)" }}>None mapped</span>}
              </div>
            </div></div>

            <div className="card"><div className="c-head"><h2>Change log</h2></div><div className="c-body"><Timeline label="Change log" items={log} /></div></div>
          </aside>
        </div>
      </div>
      </RecordTabs>
    </Page>
  );
}
