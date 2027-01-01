/* WS6: the policy viewer (owner brief; SOD_MATRIX section 5). One dialog for reading a published policy before acknowledging it (any member,
   from My Work or the policy page) and for reading a version before deciding on it (the named approver or their delegate, from the policy page).
   - The server (or the demonstration's service) serves the version and records that it did; every action names the content hash it was shown,
     and the service refuses it otherwise. The scroll gate here is only the experience on top: the actions open once the text has been read to
     its end (a text shorter than its box counts as read once shown).
   - Reading: the version, its owner and approval date; Acknowledge (with an optional remark for the owner), or Raise a concern instead (text
     required). Staff never reject a published policy.
   - Deciding: the changes against the previous version (marked with a sign and a hidden word, never colour alone); Approve (reason and effective
     date), Request changes (comment), Reject (reason of at least 15 characters), Save and decide later (private draft remarks), or Publish.
   - An emergency change's retrospective decision (the version carries its exception): the emergency version with the changes against the
     version it replaced, who published it, when and why; Approve retrospectively or Reject, each with a reason (the four-eyes engine's rule).
   Kit code: the decision itself is the caller's (`decide`), so no feature is imported here. */
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import type { LayerApi } from "@/components/shell/LayerProvider";
import { LayerFoot, useLayer } from "@/components/shell/LayerProvider";
import { Chip, Facts, Icon, Segmented, Switch, When } from "@/components/ui";
import { getMe } from "@/lib/audit";
import { isoDay, uiMessage } from "@/lib/grcSod";
import { REASON_MIN } from "@/lib/rules";
import { bumpData } from "@/lib/store";
import {
  CHANGES_MIN, CONCERN_MIN, EXCEPTION_REASON_MAX, NOTE_MAX, REJECT_MIN, feedbackLabel, noteBlock, scrolledToEnd,
  type AckStatus, type PolicyFeedback, type PolicyReading,
} from "@/lib/policyReading";
import { diffCounts, lineDiff } from "@/lib/textDiff";
import { readPolicy, replyFeedback, sendFeedback } from "@/services/policyReading";
import { acknowledge } from "@/services/me";

export type Decision =
  | { kind: "approve"; reason: string; effective: string } | { kind: "changes"; comment: string } | { kind: "reject"; reason: string }
  | { kind: "defer"; remarks: string } | { kind: "publish" }
  | /** an emergency change's retrospective decision, on the exception `id` */ { kind: "exception"; id: string; decision: "approve" | "reject"; reason: string };
export type Choice = "approve" | "changes" | "reject";
interface ViewerOpts {
  /** Serves the version (and records that it was served). */ load: () => Promise<PolicyReading>;
  /** Deciding: the caller's service call for the decision; returns the toast. */ decide?: (r: PolicyReading, d: Decision) => Promise<string>;
  /** Deciding: the decision selected when the viewer opens. */ initial?: Choice;
}

const ACK_TONE: Record<AckStatus, [string, string]> = { Acknowledged: ["ok", "check"], "Concern raised": ["warn", "alert"], "Not acknowledged": ["neutral", "clock"] };
const FB_TONE: Record<string, [string, string]> = { "Owner responded": ["ok", "check"], "Concern raised": ["warn", "alert"], "Sent to owner": ["info", "clock"] };
/** Status as a chip with its icon and label (never colour alone). */
export const AckChip = ({ s }: { s: AckStatus }) => <Chip cls={ACK_TONE[s][0]} icon={ACK_TONE[s][1]}>{s}</Chip>;
export function FeedbackChip({ f }: { f: Pick<PolicyFeedback, "type" | "status"> }) {
  const l = feedbackLabel(f); const [cls, icon] = FB_TONE[l] ?? ["neutral", "dot"];
  return <Chip cls={cls} icon={icon}>{l}</Chip>;
}
/** A remark or a concern with its thread (My remarks, the viewer, the owner's card on the policy page). `action` sits under it (Respond, Reply). */
export function FeedbackItem({ f, head, action }: { f: PolicyFeedback; head?: ReactNode; action?: ReactNode }) {
  return (
    <div className="pv-fb" data-feedback={f.id}>
      <div className="pv-fb-h"><span>{head ?? <>{f.type === "concern" ? "Concern" : "Remark"} on v{f.ver}</>}</span><FeedbackChip f={f} /></div>
      <div style={{ fontSize: "var(--type-body-sm-size)", whiteSpace: "pre-wrap", overflowWrap: "anywhere" }}>{f.text}</div>
      <div className="sub" style={{ fontSize: "var(--type-caption-size)" }}>{f.by}, <When at={f.at} /></div>
      {f.thread.length ? (
        <ul className="pv-thread" aria-label="Replies">
          {f.thread.map((m, i) => <li key={i} style={{ fontSize: "var(--type-body-sm-size)" }}><strong>{m.by}{m.byOwner ? " (policy owner)" : ""}</strong>, <When at={m.at} />: <span style={{ whiteSpace: "pre-wrap", overflowWrap: "anywhere" }}>{m.text}</span></li>)}
        </ul>
      ) : null}
      {action}
    </div>
  );
}

function ViewerBody({ load, decide, initial }: ViewerOpts) {
  const L = useLayer();
  const [r, setR] = useState<PolicyReading | null>(null); const [loadErr, setLoadErr] = useState("");
  const [end, setEnd] = useState(false); const [marks, setMarks] = useState(true);
  const [concern, setConcern] = useState(false); const [text, setText] = useState("");
  const [choice, setChoice] = useState<Choice>(initial ?? "approve"); const [effective, setEffective] = useState(isoDay());
  const [err, setErr] = useState(""); const [busy, setBusy] = useState(false);
  const box = useRef<HTMLDivElement>(null);

  useEffect(() => {
    let live = true;
    load().then((x) => { if (!live) return; setR(x); if (x.mode === "review" && x.draft?.remarks) setText(x.draft.remarks); })
      .catch((e) => { if (live) setLoadErr(uiMessage(e)); });
    return () => { live = false; };
  }, [load]);
  /** Latched: once the end has been reached it stays reached (changing the view does not close the actions again). */
  const check = useCallback(() => { const el = box.current; if (el && scrolledToEnd(el)) setEnd(true); }, []);
  useEffect(() => {
    if (!r) return; check();
    const el = box.current; const ro = el && typeof ResizeObserver !== "undefined" ? new ResizeObserver(check) : null; if (el) ro?.observe(el);
    window.addEventListener("resize", check);
    return () => { ro?.disconnect(); window.removeEventListener("resize", check); };
  }, [r, marks, check]);

  const diff = useMemo(() => (r?.mode === "review" && r.previous ? lineDiff(r.previous.body, r.body) : null), [r]);
  if (loadErr) return <><p className="errmsg" role="alert" style={{ margin: 0 }}><Icon name="alert" /><span>{loadErr}</span></p><LayerFoot><button className="btn btn-secondary" data-focus onClick={() => L.closeLayer()}>Close</button></LayerFoot></>;
  if (!r) return <p className="field help" role="status" aria-busy="true" style={{ margin: 0 }}>Opening the policy…</p>;

  const review = r.mode === "review"; const decides = review && !!r.actsAsApprover && !!decide;
  /** an emergency change's retrospective decision: approve or reject only, with the four-eyes engine's reason */ const retro = review ? r.exception ?? null : null;
  const counts = diff ? diffCounts(diff) : null; const showDiff = !!diff && marks;
  const changes = r.previous && counts ? `against v${r.previous.ver}: ${counts.added} added, ${counts.removed} removed lines` : "First version";
  const gate = end ? undefined : "pv-gate";
  const run = async (fn: () => Promise<string>) => {
    if (busy || !end) return;
    setBusy(true); setErr("");
    try { const msg = await fn(); L.closeLayer(); L.toast(msg); bumpData(); }
    catch (e) { setErr(uiMessage(e)); setBusy(false); bumpData(); /* a refusal may still have changed the record (an approval that no longer counts) */ }
  };
  // reading: acknowledge (an optional remark goes first), or raise a concern instead
  const ack = () => run(async () => {
    const remark = text.trim();
    if (remark) { const bad = noteBlock(remark, 1, "A remark"); if (bad) throw new Error(bad); await sendFeedback(r, "remark", remark); }
    if (r.ack) return `Remark sent to ${r.owner}`;
    const a = await acknowledge(getMe().name, r); if (!a) throw new Error("This policy is not published, so it cannot be acknowledged.");
    return `Acknowledged ${r.name}${remark ? `, and your remark was sent to ${r.owner}` : ""}`;
  });
  const raise = () => run(async () => { await sendFeedback(r, "concern", text); return `Concern sent to ${r.owner}, the policy owner`; });
  // deciding
  const decideNow = (d: Decision) => run(() => decide!(r, d));
  const confirm = () => decideNow(retro ? { kind: "exception", id: retro.id, decision: choice === "reject" ? "reject" : "approve", reason: text }
    : choice === "approve" ? { kind: "approve", reason: text, effective } : choice === "changes" ? { kind: "changes", comment: text } : { kind: "reject", reason: text });
  const textLabel = !review ? (concern ? "Your concern" : "Remark for the policy owner (optional)")
    : retro ? (choice === "reject" ? "Rejection reason" : "Approval reason")
    : r.status === "Approved" ? "Private notes (only you see them)" : choice === "approve" ? "Approval reason" : choice === "changes" ? "Changes requested (sent to the owner)" : "Rejection reason";
  const textHelp = !review ? (concern ? `Instead of acknowledging: ${r.owner}, the policy owner, is told and your status shows Concern raised. At least ${CONCERN_MIN} characters.` : `Only ${r.owner}, the policy owner, sees it.`)
    : retro ? `At least ${REASON_MIN} characters.${choice === "reject" ? " Rejecting takes the emergency change out of force." : ""}`
    : r.status === "Approved" ? "Saved with Save and decide later." : choice === "approve" ? "At least 10 characters. Save and decide later keeps this text private." : choice === "changes" ? `At least ${CHANGES_MIN} characters.` : `At least ${REJECT_MIN} characters. The version returns to draft for its owner.`;

  return (
    <div className="pv-stack">
      <Facts items={retro ? [
        ["Version", `v${r.ver}, emergency change`], ["Status", r.status], ["Owner", r.owner], ["Published", <span key="p"><When at={retro.at} /> by {retro.by}</span>],
        ["Decide by", <When key="d" at={retro.dueBy} />], ["Justification", retro.reason], ["Changes", changes],
      ] : review ? [
        ["Version", `v${r.ver}`], ["Status", r.status], ["Owner", r.owner], ["Approver", r.approver ? `${r.approver}${r.onBehalfOf ? ` (you act for ${r.onBehalfOf})` : ""}` : null],
        ["Submitted", r.submittedAt ? <When key="s" at={r.submittedAt} /> : null], ["Changes", changes],
      ] : [
        ["Version", `v${r.ver}`], ["Owner", r.owner], ["Approved", r.approvedAt ? <span key="a"><When at={r.approvedAt} />{r.approvedBy ? ` by ${r.approvedBy}` : ""}</span> : "Not recorded"],
        ["Effective", r.effective ? <When key="e" at={r.effective} /> : null],
      ]} />
      {!review && r.ackStatus ? <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}><AckChip s={r.ackStatus} />{r.ack ? <span className="sub" style={{ fontSize: "var(--type-caption-size)" }}>You acknowledged v{r.ver} on <When at={r.ack.at} /></span> : null}</div> : null}
      {review && r.bindingBroken ? <p className="errmsg" role="alert" style={{ margin: 0 }}><Icon name="alert" /><span>The text changed after it was approved, so that approval no longer counts. Publishing returns it to review for a new decision.</span></p> : null}
      {/* an emergency change of the policy is undecided: why this person cannot approve, or that they may because nobody else could */}
      {review && (r.approveWhy || r.nextNote) ? <p className="field help form-msg" role="note" style={{ margin: 0 }} data-testid="next-approval"><Icon name="alert" /><span>{r.approveWhy ? `${r.approveWhy} You can request changes or reject it.` : r.nextNote}</span></p> : null}
      {diff ? <Switch checked={marks} onChange={setMarks} label={`Mark the changes against v${r.previous!.ver}`} id="pv-marks" /> : null}
      <div>
        {/* the text takes the first focus, so a keyboard or screen-reader user starts with it (and scrolls it with the arrow, Page and End keys) */}
        <div ref={box} className="pv-doc" role="document" aria-label={`${r.name}, v${r.ver}`} tabIndex={0} data-focus onScroll={check} data-testid="policy-text">
          {!r.body.trim() ? <p className="field help" style={{ margin: 0 }}>No text has been written for v{r.ver}.</p>
            : showDiff ? diff!.map((d, i) => (
              <div key={i} className={`pv-line pv-${d.op}`} data-op={d.op}>
                <span className="pv-mark" aria-hidden="true">{d.op === "add" ? "+" : d.op === "del" ? "−" : " "}</span>
                <span>{d.op === "add" ? <span className="vh">Added: </span> : d.op === "del" ? <span className="vh">Removed: </span> : null}{d.text || " "}</span>
              </div>
            )) : <div className="pv-text">{r.body}</div>}
        </div>
        <p className="pv-gate" id="pv-gate" aria-live="polite" data-done={end ? "" : undefined}><Icon name={end ? "check" : "clock"} />{end ? "You have read to the end." : `Scroll to the end of the policy to ${review ? "decide" : "acknowledge it"} (in the text, the End key goes there).`}</p>
      </div>

      {review && r.draft ? <p className="field help" role="note" style={{ margin: 0 }}><Icon name="edit" /> Your private notes from <When at={r.draft.at} /> are below.{r.draft.stale ? " The text changed since you saved them." : ""}</p> : null}
      {review && !decides ? <p className="field help" role="note" style={{ margin: 0 }}>{retro ? "A different admin or owner decides: never the person who published the emergency change or its authors."
        : r.approver ? `Only the named approver (${r.approver}) or their delegate decides on this version.` : "No approver has been named yet."}</p> : null}
      {retro && decides ? <Segmented label="Decision" value={choice === "reject" ? "reject" : "approve"} onChange={(v) => { setChoice(v); setErr(""); }} options={[{ value: "approve", label: "Approve" }, { value: "reject", label: "Reject" }]} /> : null}
      {!retro && review && decides && r.status === "In review" ? <Segmented label="Decision" value={choice} onChange={(v) => { setChoice(v); setErr(""); }} options={[{ value: "approve", label: "Approve" }, { value: "changes", label: "Request changes" }, { value: "reject", label: "Reject" }]} /> : null}
      {!retro && review && decides && r.status === "In review" && choice === "approve" ? (
        <div className="field"><label htmlFor="pv-eff">Effective date</label><input className="input" id="pv-eff" type="date" min={isoDay()} value={effective} onChange={(e) => setEffective(e.target.value)} /></div>
      ) : null}
      {!review || decides ? (
        <div className="field"><label htmlFor="pv-text">{textLabel}{!review && concern ? <span style={{ color: "var(--bad-ink)" }}> *</span> : null}</label>
          <textarea className="input" id="pv-text" rows={3} maxLength={retro ? EXCEPTION_REASON_MAX : NOTE_MAX} style={{ resize: "vertical" }} value={text} onChange={(e) => { setText(e.target.value); if (err) setErr(""); }} aria-describedby="pv-text-help" aria-invalid={!!err} />
          <p className="help" id="pv-text-help" style={{ margin: "4px 0 0" }}>{textHelp}</p></div>
      ) : null}
      {!review && r.feedback.length ? (
        <div className="pv-stack" style={{ gap: 8 }}><h3 style={{ fontSize: "var(--type-body-sm-size)", margin: 0 }}>Your remarks and concerns on this policy</h3>{r.feedback.map((f) => <FeedbackItem key={f.id} f={f} />)}</div>
      ) : null}
      <p className="errmsg" role="alert" style={{ margin: 0, display: err ? "flex" : "none" }}><Icon name="alert" /><span>{err}</span></p>

      <LayerFoot>
        {!review ? (concern ? <>
          <button className="btn btn-secondary" onClick={() => { setConcern(false); setErr(""); }}>Back</button>
          <button className="btn btn-primary" disabled={!end || busy} aria-describedby={gate} onClick={raise}><Icon name="alert" />Send concern</button>
        </> : <>
          <button className="btn btn-secondary" onClick={() => L.closeLayer()}>Cancel</button>
          {r.ack ? null : <button className="btn btn-secondary" disabled={!end || busy} aria-describedby={gate} onClick={() => { setConcern(true); setErr(""); }}>Raise a concern</button>}
          {r.ack ? <button className="btn btn-primary" disabled={!end || busy || !text.trim()} aria-describedby={gate} onClick={ack}>Send remark</button>
            : <button className="btn btn-primary" disabled={!end || busy} aria-describedby={gate} onClick={ack}><Icon name="check" />Acknowledge</button>}
        </>) : retro && decides ? <>
          <button className="btn btn-secondary" onClick={() => L.closeLayer()}>Cancel</button>
          <button className={`btn ${choice === "reject" ? "btn-danger" : "btn-primary"}`} disabled={!end || busy} aria-describedby={gate} onClick={confirm}>{choice === "reject" ? "Reject" : "Approve retrospectively"}</button>
        </> : decides ? <>
          <button className="btn btn-secondary" onClick={() => L.closeLayer()}>Cancel</button>
          <button className="btn btn-secondary" disabled={!end || busy} aria-describedby={gate} onClick={() => decideNow({ kind: "defer", remarks: text })}>Save and decide later</button>
          {r.status === "Approved" ? <button className="btn btn-primary" disabled={!end || busy} aria-describedby={gate} onClick={() => decideNow({ kind: "publish" })}><Icon name="ext" />Publish</button>
            : <button className={`btn ${choice === "reject" ? "btn-danger" : "btn-primary"}`} disabled={!end || busy || (choice === "approve" && !!r.approveWhy)} title={(choice === "approve" && r.approveWhy) || undefined} aria-describedby={gate} onClick={confirm}>{choice === "approve" ? "Approve (immutable)" : choice === "changes" ? "Request changes" : "Reject"}</button>}
        </> : <button className="btn btn-secondary" onClick={() => L.closeLayer()}>Close</button>}
      </LayerFoot>
    </div>
  );
}

/** The thread's next message: the policy owner's response (the item is then Answered and its writer told), or the writer's reply. */
function ReplyBody({ f, asOwner }: { f: PolicyFeedback; asOwner: boolean }) {
  const L = useLayer(); const [text, setText] = useState(""); const [err, setErr] = useState(""); const [busy, setBusy] = useState(false);
  const go = async () => {
    if (busy) return; const bad = noteBlock(text, 1, asOwner ? "A response" : "A reply"); if (bad) { setErr(bad); return; }
    setBusy(true);
    try { await replyFeedback(f.id, text); L.closeLayer(); L.toast(asOwner ? `Response sent to ${f.by}` : "Reply sent to the policy owner"); bumpData(); }
    catch (e) { setErr(uiMessage(e)); setBusy(false); }
  };
  return (
    <div className="pv-stack">
      <FeedbackItem f={f} head={<>{f.policyName} v{f.ver}</>} />
      <div className="field"><label htmlFor="pv-reply">{asOwner ? "Your response" : "Your reply"} <span style={{ color: "var(--bad-ink)" }}>*</span></label>
        <textarea className="input" id="pv-reply" data-focus rows={3} maxLength={NOTE_MAX} style={{ resize: "vertical" }} value={text} onChange={(e) => { setText(e.target.value); if (err) setErr(""); }} aria-invalid={!!err} aria-describedby={err ? "pv-reply-err" : undefined} />
        <p className="errmsg" id="pv-reply-err" role="alert" style={{ margin: "4px 0 0", display: err ? "flex" : "none" }}><Icon name="alert" /><span>{err}</span></p></div>
      <LayerFoot><button className="btn btn-secondary" onClick={() => L.closeLayer()}>Cancel</button><button className="btn btn-primary" disabled={busy} onClick={go}>{asOwner ? "Send response" : "Send reply"}</button></LayerFoot>
    </div>
  );
}
export function openFeedbackReply(L: LayerApi, f: PolicyFeedback, asOwner: boolean) {
  L.openModal(asOwner ? `Respond to ${f.by}'s ${f.type}` : `Reply about ${f.policyName}`, <ReplyBody f={f} asOwner={asOwner} />);
}

/** Opens the viewer: `load` serves the version; with `decide`, the named approver (or their delegate) decides from under the text. */
export function openPolicyViewer(L: LayerApi, title: string, o: ViewerOpts) {
  L.openModal(title, <ViewerBody {...o} />, undefined, { wide: true });
}
/** Read & acknowledge (My Work, the policy page): the live version, then Acknowledge, a remark, or a concern. */
export function openPolicyReader(L: LayerApi, p: { id: string; name: string }) {
  openPolicyViewer(L, `Read ${p.name}`, { load: () => readPolicy(p.id) });
}
