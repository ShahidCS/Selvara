import { RECORD_TITLE_MAX } from "@/lib/rulesWs";
import { COMMITTEE_KINDS } from "@/lib/duties";
/* GAP-028/GAP-045 (owner decision, Low batch 4b): the owner path from My Work. A person who owns an issue, a risk treatment action or an AI
   system, but whose role cannot open that module, updates it here: progress notes and a closure proposal for an issue, progress notes and
   "done" for an action, the description and signal triage for an AI system. Production: the server decides every change (server/ws/owned.ts)
   and sends what these dialogs show (GET ws/data/actionable, `owned`). The demonstration (owner decision 2026-12-06, option A): the same
   dialogs, with the same rules on the demo data (services/ownedDemo.ts) and `owned` built from it (lib/approvalsWaiting.ts). Closing,
   approving and everything else stays with the roles that open the module. */
import { Fragment, useState, useSyncExternalStore } from "react";
import { Chip, Empty, Facts, Icon, When } from "@/components/ui";
import { useLayer, type LayerApi } from "@/hooks/useLayer";
import { LayerFoot } from "@/components/shell/LayerProvider";
import { uiMessage } from "@/lib/grcSod";
import { formatDay } from "@/lib/format";
import { AI_DESCRIPTION, type AiDescription, type Owned, type OwnedAiSignal, type OwnedNote } from "@/lib/actionable";
import { actionableFor } from "@/lib/approvalsWaiting";
import { appStore, useApp, useData } from "@/lib/store";
import { wsMeta } from "@/services/ws";
import { addActionNote, addIssueNote, describeAiSystem, markActionDone, proposeIssueClosure, recordRiskReview, triageAiSignal, withdrawIssueClosure, decideRequest } from "./services/owned";
import { ImportDiffView } from "@/features/risk";
import { openEmergencyReview } from "@/features/policies";
import { ClosureRejected } from "@/components/kit/ClosureRejected";
import { askReason } from "@/components/kit/ReasonDialog";
import { RISK_REVIEW_ASK } from "@/lib/riskReview";
import { unlessTyped } from "@/lib/unlessTyped";

const NONE: Owned = { issues: [], actions: [], ai: [] };
/** What the person owns for the owner path (the server's copy in production, the demo data's in the demonstration), re-read whenever My
 *  Work's list reloads or the demo data changes (after every change). */
export function useOwned(): Owned {
  useData(); const role = useApp((s) => s.role);
  useSyncExternalStore(wsMeta.subscribe, () => wsMeta.get().actionable, () => wsMeta.get().actionable);
  return actionableFor(role).owned ?? NONE;
}
const H3 = { fontSize: "var(--type-body-sm-size)", margin: "0 0 6px" } as const;
const dueOf = (d: string) => (d ? formatDay(d) : "No due date");
const focusId = (id: string) => document.getElementById(id)?.focus();

function Notes({ notes }: { notes: OwnedNote[] }) {
  if (!notes.length) return <p className="sub" style={{ margin: 0, fontSize: "var(--type-body-sm-size)" }}>No progress notes yet.</p>;
  return (
    <ol aria-label="Progress notes, newest first" style={{ listStyle: "none", margin: 0, padding: 0, display: "flex", flexDirection: "column", gap: 8, maxHeight: 220, overflowY: "auto" }}>
      {notes.slice().reverse().map((n, i) => (
        <li key={`${n.at}-${i}`} style={{ borderLeft: "2px solid var(--line)", paddingLeft: 10 }}>
          <div className="sub" style={{ fontSize: "var(--type-caption-size)" }}>{n.by}, <When at={n.at} /></div>
          <div style={{ fontSize: "var(--type-body-sm-size)", whiteSpace: "pre-wrap", overflowWrap: "anywhere" }}>{n.text}</div>
        </li>
      ))}
    </ol>
  );
}

function NoteForm({ id, save }: { id: string; save: (text: string) => Promise<unknown> }) {
  const L = useLayer(); const [text, setText] = useState(""); const [err, setErr] = useState(""); const [busy, setBusy] = useState(false);
  const submit = async () => {
    const t = text.trim(); if (!t) { setErr("Write the progress note."); focusId(id); return; }
    setBusy(true);
    try { await save(t); setText(unlessTyped(text, "")); setErr(""); L.toast("Progress note added"); }
    catch (e) { L.toast(uiMessage(e), false); }
    finally { setBusy(false); }
  };
  return (
    <div className={err ? "field err" : "field"}>
      <label htmlFor={id}>Add a progress note</label>
      <textarea className="input" id={id} rows={3} maxLength={1000} style={{ resize: "vertical" }} value={text} onChange={(e) => setText(e.target.value)} aria-invalid={!!err} aria-describedby={err ? `${id}-err` : undefined} />
      {err ? <p className="field help errmsg" id={`${id}-err`} role="alert"><Icon name="alert" /><span>{err}</span></p> : null}
      <div style={{ display: "flex", justifyContent: "flex-end", marginTop: 6 }}><button className="btn btn-secondary sm" disabled={busy} onClick={() => void submit()}>Add note</button></div>
    </div>
  );
}

function Gone({ what, close }: { what: string; close: () => void }) {
  return (
    <>
      <Empty compact icon="check" title="Nothing to update">{what}</Empty>
      <LayerFoot><button className="btn btn-secondary" onClick={close}>Close</button></LayerFoot>
    </>
  );
}

/** An issue the person owns: progress notes, and a closure proposal that a different person who can open Issues verifies. */
export function OwnedIssueDialog({ id, close }: { id: string; close: () => void }) {
  const L = useLayer(); const x = useOwned().issues.find((i) => i.id === id);
  const [fix, setFix] = useState(""); const [err, setErr] = useState(""); const [busy, setBusy] = useState(false);
  if (!x) return <Gone what="This issue is closed or no longer assigned to you." close={close} />;
  const propose = async () => {
    const t = fix.trim(); if (t.length < 10) { setErr("Describe the fix in at least 10 characters."); focusId("oi-fix"); return; }
    setBusy(true);
    try { await proposeIssueClosure(x.id, t); setFix(unlessTyped(fix, "")); setErr(""); L.toast("Closure proposed: a colleague verifies the fix"); }
    catch (e) { L.toast(uiMessage(e), false); }
    finally { setBusy(false); }
  };
  const withdraw = async () => {
    setBusy(true);
    try { await withdrawIssueClosure(x.id); L.toast("Closure proposal withdrawn"); }
    catch (e) { L.toast(uiMessage(e), false); }
    finally { setBusy(false); }
  };
  return (
    <>
      <div style={{ display: "flex", flexDirection: "column", gap: 14 }} data-testid="owned-issue">
        <p style={{ margin: 0, fontSize: "var(--type-body-sm-size)" }}>You own this issue, and your role cannot open Issues, so you update it here. Add progress notes, and propose closing it once it is fixed. A colleague who can open Issues verifies the fix and closes it; you cannot verify your own issue.</p>
        <Facts items={[["Issue", `${x.id} ${x.title}`], ["Severity", x.sev], ["Status", x.status], ["Due", dueOf(x.dueDate)]]} />
        <section aria-labelledby="oi-notes-h"><h3 id="oi-notes-h" style={H3}>Progress notes</h3><Notes notes={x.notes} /></section>
        <NoteForm id="oi-note" save={(t) => addIssueNote(x.id, t)} />
        <section aria-labelledby="oi-close-h">
          <h3 id="oi-close-h" style={H3}>Closure</h3>
          {x.closure ? (
            <div className="banner info" role="status" style={{ display: "flex", gap: 10, alignItems: "flex-start", flexWrap: "wrap" }}>
              <Icon name="clock" />
              <div style={{ flex: "1 1 240px", minWidth: 0 }}><strong>Awaiting verification.</strong> Proposed by {x.closure.mine ? "you" : x.closure.by} on {formatDay(x.closure.at)}: {x.closure.note}</div>
              {x.closure.mine ? <button className="btn btn-secondary sm" disabled={busy} onClick={() => void withdraw()}>Withdraw proposal</button> : null}
            </div>
          ) : (<>
            {x.rejected ? <ClosureRejected r={x.rejected} /> : null}
            <div className={err ? "field err" : "field"}>
              <label htmlFor="oi-fix">What was fixed</label>
              <textarea className="input" id="oi-fix" rows={3} maxLength={500} style={{ resize: "vertical" }} value={fix} onChange={(e) => setFix(e.target.value)} aria-invalid={!!err} aria-describedby={err ? "oi-fix-err oi-fix-help" : "oi-fix-help"} />
              <p className="field help" id="oi-fix-help">At least 10 characters. The issue stays open until a colleague verifies the fix.</p>
              {err ? <p className="field help errmsg" id="oi-fix-err" role="alert"><Icon name="alert" /><span>{err}</span></p> : null}
              <div style={{ display: "flex", justifyContent: "flex-end", marginTop: 6 }}><button className="btn btn-primary sm" disabled={busy} onClick={() => void propose()}>Propose closure</button></div>
            </div>
          </>)}
        </section>
      </div>
      <LayerFoot><button className="btn btn-secondary" onClick={close}>Close</button></LayerFoot>
    </>
  );
}

/** A risk treatment action the person owns: progress notes, and marking it done (reopening stays with the roles that open Risk). */
export function OwnedActionDialog({ riskId, n, close }: { riskId: string; n: number; close: () => void }) {
  const L = useLayer(); const x = useOwned().actions.find((a) => a.riskId === riskId && a.n === n);
  const [busy, setBusy] = useState(false);
  if (!x) return <Gone what="This action is done, cancelled or no longer assigned to you." close={close} />;
  const done = async () => {
    setBusy(true);
    try { await markActionDone(x.riskId, x.n); L.toast("Action marked done"); close(); }
    catch (e) { L.toast(uiMessage(e), false); setBusy(false); }
  };
  return (
    <>
      <div style={{ display: "flex", flexDirection: "column", gap: 14 }} data-testid="owned-action">
        <p style={{ margin: 0, fontSize: "var(--type-body-sm-size)" }}>You own this treatment action, and your role cannot open Risk, so you update it here. Add progress notes, and mark it done when it is complete. Only someone who can open Risk can reopen it.</p>
        <Facts items={[["Action", x.text], ["Risk", x.riskId], ["Due", dueOf(x.due)]]} />
        <section aria-labelledby="oa-notes-h"><h3 id="oa-notes-h" style={H3}>Progress notes</h3><Notes notes={x.notes} /></section>
        <NoteForm id="oa-note" save={(t) => addActionNote(x.riskId, x.n, t)} />
      </div>
      <LayerFoot><button className="btn btn-secondary" onClick={close}>Close</button><button className="btn btn-primary" disabled={busy} onClick={() => void done()}><Icon name="check" />Mark done</button></LayerFoot>
    </>
  );
}

const SEV_CHIP: Record<string, [string, string]> = { Alert: ["bad", "alert"], Review: ["warn", "flag"], Info: ["info", "dot"] };

function SignalRow({ systemId, s }: { systemId: string; s: OwnedAiSignal }) {
  const L = useLayer(); const [dismissing, setDismissing] = useState(false); const [reason, setReason] = useState(""); const [err, setErr] = useState(""); const [busy, setBusy] = useState(false);
  const fid = `os-reason-${s.id}`;
  const run = async (action: "risk" | "issue" | "dismiss") => {
    if (action === "dismiss" && reason.trim().length < 10) { setErr("Give a reason of at least 10 characters."); focusId(fid); return; }
    setBusy(true);
    try {
      const out = await triageAiSignal(systemId, s.id, action, action === "dismiss" ? reason.trim() : undefined);
      L.toast(action === "dismiss" ? "Signal dismissed" : `${action === "risk" ? "Risk" : "Issue"} ${out.ref} raised; you own it`);
    } catch (e) { L.toast(uiMessage(e), false); setBusy(false); }
  };
  const [cls, icon] = SEV_CHIP[s.sev] ?? ["neutral", "dot"];
  return (
    <li style={{ padding: "10px 0", borderBottom: "1px solid var(--line)" }}>
      <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}><Chip cls={cls} icon={icon}>{s.sev}</Chip><span className="sub" style={{ fontSize: "var(--type-caption-size)" }}>{s.source}, <When at={s.at} /></span></div>
      <div style={{ fontSize: "var(--type-body-sm-size)", marginTop: 4, overflowWrap: "anywhere" }}>{s.text}</div>
      {s.rec ? <div className="sub" style={{ fontSize: "var(--type-caption-size)", marginTop: 2 }}>Recommended: {s.rec}</div> : null}
      {dismissing ? (
        <div className={err ? "field err" : "field"} style={{ marginTop: 8 }}>
          <label htmlFor={fid}>Why dismiss it?</label>
          <input className="input" id={fid} data-focus maxLength={300} value={reason} onChange={(e) => setReason(e.target.value)} aria-invalid={!!err} aria-describedby={err ? `${fid}-err` : undefined} />
          {err ? <p className="field help errmsg" id={`${fid}-err`} role="alert"><Icon name="alert" /><span>{err}</span></p> : null}
          <div style={{ display: "flex", gap: 8, justifyContent: "flex-end", marginTop: 6 }}>
            <button className="btn btn-ghost sm" disabled={busy} onClick={() => { setDismissing(false); setErr(""); }}>Cancel</button>
            <button className="btn btn-secondary sm" disabled={busy} onClick={() => void run("dismiss")}>Dismiss signal</button>
          </div>
        </div>
      ) : (
        <div style={{ display: "flex", gap: 8, flexWrap: "wrap", marginTop: 8 }}>
          <button className="btn btn-secondary sm" disabled={busy} onClick={() => void run("risk")}>Raise risk</button>
          <button className="btn btn-secondary sm" disabled={busy} onClick={() => void run("issue")}>Raise issue</button>
          <button className="btn btn-ghost sm" disabled={busy} onClick={() => setDismissing(true)}>Dismiss</button>
        </div>
      )}
    </li>
  );
}

type AiField = (typeof AI_DESCRIPTION)[number];
const AI_FIELD_LABEL: Record<AiField, string> = { name: "Name", purpose: "Purpose", basis: "Basis" };
/** An AI system the person owns: its description (name, purpose, basis) and its open signals. Saving sends only the fields the person changed;
 *  one that somebody else changed meanwhile is refused and shown, and the person chooses which text to keep. */
export function OwnedAiDialog({ id, close }: { id: string; close: () => void }) {
  const L = useLayer(); const x = useOwned().ai.find((a) => a.id === id);
  // what the person typed, and what the field said when they started; a field they did not type in shows the record as it is now
  const [typed, setTyped] = useState<{ [K in AiField]?: { v: string; from: string } }>({});
  const [err, setErr] = useState(""); const [busy, setBusy] = useState(false);
  if (!x) return <Gone what="This AI system is archived or no longer yours." close={close} />;
  const at = (k: AiField) => x[k] ?? "";
  const save = async () => {
    const now: AiDescription = {}, was: AiDescription = {};
    for (const k of AI_DESCRIPTION) { const t = typed[k]; if (t && t.v.trim() !== at(k)) { now[k] = t.v.trim(); was[k] = t.from; } }
    if (now.name === "") { setErr("Give the system a name."); focusId("oai-name"); return; }
    setErr(""); if (!Object.keys(now).length) { setTyped({}); L.toast("Nothing changed.", "info"); return; }
    setBusy(true);
    try {
      await describeAiSystem(x.id, { ...now, was });
      // what was typed while it was being saved stays, now starting from the saved text
      setTyped((d) => Object.fromEntries(AI_DESCRIPTION.flatMap((k) => { const t = d[k]; return !t || t.v === typed[k]?.v ? [] : [[k, { v: t.v, from: now[k] ?? t.from }]]; })));
      L.toast("Description saved");
    }
    catch (e) { L.toast(uiMessage(e), false); }
    finally { setBusy(false); }
  };
  const input = (k: AiField, max: number, errId?: string) => {
    const t = typed[k]; const own = t && t.v !== at(k) ? t : undefined; const id = `oai-${k}`; const label = AI_FIELD_LABEL[k]; const changed = !!own && own.from !== at(k);
    const set = (v: string, from = own?.from ?? at(k)) => setTyped((d) => ({ ...d, [k]: { v, from } }));
    return (
      <>
        <label htmlFor={id}>{label}</label><input className="input" id={id} maxLength={max} value={own ? own.v : at(k)} onChange={(e) => set(e.target.value)} aria-invalid={!!errId} aria-describedby={[errId, changed ? `${id}-now` : ""].filter(Boolean).join(" ") || undefined} />
        {changed ? (
          <div className="field help" id={`${id}-now`} role="status" style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
            <span style={{ flex: "1 1 220px", minWidth: 0, overflowWrap: "anywhere" }}><Icon name="alert" /> Someone changed this while you were typing. It now says: {at(k) ? <q>{at(k)}</q> : "nothing"}</span>
            <button type="button" className="btn btn-secondary sm" aria-label={`${label}: use the saved text`} onClick={() => setTyped((d) => ({ ...d, [k]: undefined }))}>Use the saved text</button>
            <button type="button" className="btn btn-ghost sm" aria-label={`${label}: keep my text`} onClick={() => set(own!.v, at(k))}>Keep my text</button>
          </div>
        ) : null}
      </>
    );
  };
  return (
    <>
      <div style={{ display: "flex", flexDirection: "column", gap: 14 }} data-testid="owned-ai">
        <p style={{ margin: 0, fontSize: "var(--type-body-sm-size)" }}>You own this AI system, and your role cannot open AI governance, so you keep its description current and triage its signals here. A risk or issue you raise is yours to work on. Classification, assessments, guardrails and reviews stay with admins and owners.</p>
        <Facts items={[["System", x.id], ["Status", x.status]]} />
        <section aria-labelledby="oai-desc-h" style={{ display: "flex", flexDirection: "column", gap: 10 }}>
          <h3 id="oai-desc-h" style={H3}>Description</h3>
          <div className={err ? "field err" : "field"}>{input("name", RECORD_TITLE_MAX, err ? "oai-name-err" : undefined)}
            {err ? <p className="field help errmsg" id="oai-name-err" role="alert"><Icon name="alert" /><span>{err}</span></p> : null}</div>
          <div className="field">{input("purpose", 200)}</div>
          <div className="field">{input("basis", 200)}</div>
          <div style={{ display: "flex", justifyContent: "flex-end" }}><button className="btn btn-secondary sm" disabled={busy} onClick={() => void save()}>Save description</button></div>
        </section>
        <section aria-labelledby="oai-sig-h">
          <h3 id="oai-sig-h" style={H3}>Open signals</h3>
          {x.signals.length ? <ul aria-label="Open signals" style={{ listStyle: "none", margin: 0, padding: 0 }}>{x.signals.map((s) => <SignalRow key={s.id} systemId={x.id} s={s} />)}</ul>
            : <p className="sub" style={{ margin: 0, fontSize: "var(--type-body-sm-size)" }}>No open signals.</p>}
        </section>
      </div>
      <LayerFoot><button className="btn btn-secondary" onClick={close}>Close</button></LayerFoot>
    </>
  );
}

/** BP-003: a request a Compliance Lead or a Risk Committee member decides by duty, not by role: what it changes, then approve or reject with a
 *  reason (ReasonDialog). */
function RequestDialog({ id, close }: { id: string; close: () => void }) {
  const L = useLayer(); const r = useOwned().requests?.find((x) => x.id === id);
  if (!r) return <Gone what="This request was decided, withdrawn or has expired." close={close} />;
  const ask = (decision: "approve" | "reject") => askReason(L, { title: decision === "approve" ? "Approve request" : "Reject request", label: "Reason", confirm: decision === "approve" ? "Approve" : "Reject", max: 300, danger: decision === "reject",
    intro: <><strong>{r.title}</strong>. Requested by {r.requestedBy}.</>, run: async (reason) => { await decideRequest(r, decision, reason); return decision === "approve" ? "Decision recorded" : "Request rejected"; } });
  return (
    <>
      <div style={{ display: "flex", flexDirection: "column", gap: 14 }} data-testid="duty-request">
        <p style={{ margin: 0, fontSize: "var(--type-body-sm-size)" }}>You decide this as a {COMMITTEE_KINDS.includes(r.kind) ? "Risk Committee member" : "Compliance Lead"}. What it changes, and the record it concerns, are shown here.</p>
        <Facts items={[["Request", r.title], ["Requested by", r.requestedBy], ["Expires", <When key="exp" at={r.expiresAt} />]]} />
        <dl className="meta-grid lstart" style={{ gridTemplateColumns: "max-content minmax(0,1fr)" }}>
          {r.facts.map((f, k) => <Fragment key={k}><dt style={{ maxWidth: "18rem", whiteSpace: "normal" }}>{f.label}{f.was !== undefined ? <> <span className="tag">changed</span></> : null}</dt><dd style={{ whiteSpace: "pre-wrap", overflowWrap: "anywhere" }}>{f.was !== undefined ? <><span style={{ color: "var(--muted)" }}>Now: {f.was || "empty"}</span><br /></> : null}{f.value}</dd></Fragment>)}
        </dl>
        {r.kind === "risk.import" ? <ImportDiffView id={r.id} /> : null}
        {r.approveBlock ? <p id="duty-approve-off" style={{ margin: 0, fontSize: "var(--type-body-sm-size)", color: "var(--muted)" }}>{r.approveBlock}</p> : null}
      </div>
      <LayerFoot><button className="btn btn-secondary" onClick={close}>Close</button><button className="btn btn-danger" onClick={() => ask("reject")}>Reject</button><button className="btn btn-decide" disabled={!!r.approveBlock} aria-describedby={r.approveBlock ? "duty-approve-off" : undefined} onClick={() => ask("approve")}><Icon name="check" />Approve</button></LayerFoot>
    </>
  );
}

/** A risk the person owns whose review is due: they record that nothing changed, with a note. A change is made by the roles that open Risk. */
function askReview(L: LayerApi, id: string) {
  const r = actionableFor(appStore.get().role).owned?.reviews?.find((x) => x.id === id);
  if (!r) { L.toast("This review was recorded, or the risk is no longer yours.", "info"); return; }
  askReason(L, { ...RISK_REVIEW_ASK, intro: <>You own risk <strong>{r.id} {r.title}</strong> ({r.band}), last reviewed on {formatDay(r.reviewed)}. Record that you reviewed it and nothing changed. If something did change, ask a colleague who can open Risk to update it instead.</>,
    run: async (note) => { await recordRiskReview(r.id, note); return "Review recorded"; } });
}

/** Opens the dialog for a task's `own` reference ("issue:R-12", "action:RK-1:0", "review:RK-1", "ai:AI-03", "request:<id>"). */
export function openOwned(L: LayerApi, own: string) {
  const [kind, a, b] = own.split(":");
  if (kind === "issue" && a) L.openModal("Update your issue", (close) => <OwnedIssueDialog id={a} close={close} />, undefined, { wide: true });
  else if (kind === "action" && a && b !== undefined) L.openModal("Update your treatment action", (close) => <OwnedActionDialog riskId={a} n={Number(b)} close={close} />, undefined, { wide: true });
  else if (kind === "request" && a) {
    const r = wsMeta.get().actionable?.owned?.requests?.find((x) => x.id === a);
    if (r?.kind === "policy.emergency" && r.ref) openEmergencyReview(L, r.subject, r.ref, r.title); // decided on the version read (WS6)
    else L.openModal("Decide request", (close) => <RequestDialog id={a} close={close} />, undefined, { wide: true });
  }
  else if (kind === "review" && a) askReview(L, a);
  else if (kind === "ai" && a) L.openModal("Update your AI system", (close) => <OwnedAiDialog id={a} close={close} />, undefined, { wide: true });
}

/** My Work: the AI systems the person owns when their role cannot open AI governance. */
export function YourAiSystems() {
  const L = useLayer(); const ai = useOwned().ai;
  if (!ai.length) return null;
  return (
    <div className="card" style={{ flex: "1 1 320px" }} data-testid="your-ai-systems">
      <div className="c-head"><h2>Your AI systems</h2><span className="sub">{ai.length} owned</span></div>
      <div className="c-body flush">
        <ul style={{ listStyle: "none", margin: 0, padding: "0 16px" }} aria-label="AI systems you own">
          {ai.map((a) => (
            <li key={a.id} style={{ display: "flex", justifyContent: "space-between", gap: 12, alignItems: "center", padding: "10px 0", borderBottom: "1px solid var(--line)", flexWrap: "wrap" }}>
              <div style={{ minWidth: 0 }}>
                <div style={{ fontWeight: 600 }}>{a.id} {a.name}</div>
                <div className="sub" style={{ fontSize: "var(--type-caption-size)", marginTop: 2 }}>{a.status}; {a.signals.length ? `${a.signals.length} open ${a.signals.length === 1 ? "signal" : "signals"}` : "no open signals"}</div>
              </div>
              <button className="btn btn-secondary sm" onClick={() => openOwned(L, `ai:${a.id}`)} aria-label={`Update ${a.id} ${a.name}`}>Update</button>
            </li>
          ))}
        </ul>
      </div>
    </div>
  );
}
