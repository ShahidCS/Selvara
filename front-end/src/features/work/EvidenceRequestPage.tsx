/* WS4: one evidence request as a page (`/ws/work/ER-n`; an external auditor's at `/ws/evidence/ER-n`, phase 4c): what is asked, by whom and
   by when (the exact deadline when the company set a time of day); the assignee's files and submission; the requester's reassign and cancel;
   the request's Activity. A person outside the Evidence library sees only their own request and uploads (the server sends nothing else); an
   external auditor sees the requests they made or joined and the files submitted for them. Phase 4c follow-up: co-requesters and their
   notes (a co-requester may withdraw), the engagement of an engagement-level request (a company admin may cancel one whose engagement is no
   longer live). Follow-up 3: a company admin adds an external auditor (Add auditor: one with a live engagement, and an optional note) and
   removes one an admin added (Remove, with a reason). Every action asks the service, which the server checks again (production). */
import { useState, useSyncExternalStore } from "react";
import { DocGrid, Empty, Icon, Page, RowActions, When } from "@/components/ui";
import { Attachment } from "@/components/kit/Attachment";
import { RecordTabs } from "@/components/kit/ActivityPanel";
import { AssigneePicker, ErStatusChip } from "@/components/kit/EvidenceRequestForm";
import { askReason } from "@/components/kit/ReasonDialog";
import { UploadHint, uploadProblem, useUploadLimit } from "@/components/kit/UploadHint";
import { apiMessage } from "@/components/kit/serverRequests";
import { useLayer, LayerFoot, type LayerApi } from "@/hooks/useLayer";
import { API_ON, modAllowed } from "@/lib/rbac";
import { useApp, useData } from "@/lib/store";
import { useGo } from "@/lib/route";
import { wsLog } from "@/lib/audit";
import { demoFile } from "@/lib/demoFiles";
import { sentence } from "@/lib/format";
import { safeFileName } from "@/lib/security";
import { ER_UNDER_REVIEW, ER_NOTE_MAX, erAuditor, erCoAdminBlock, erCoRequesters } from "@/lib/evidenceRequests";
import { acceptFor } from "@/lib/uploadPolicy";
import { unlessTyped } from "@/lib/unlessTyped";
import { memberFile } from "@/services/files";
import { stampsOf } from "@/services/activity";
import { wsMeta } from "@/services/ws";
import {
  addAuditorToRequest, addableAuditors, cancelRequest, dayAhead, discardDraft, eligibleAuditors, findRequest, orphanOf, reassignRequest, removeAuditorFromRequest, submitRequest, uploadToRequest, viewOf,
  whyCannot, whyCannotAddAuditor, withdrawFromRequest, youOf, type ErFile, type ErPerson, type EvRequest,
} from "@/services/evidenceRequests";

const daysLeft = (dueAt: number) => Math.ceil((dueAt - Date.now()) / 86_400_000);

export function EvidenceRequestPage({ id }: { id: string }) {
  useData(); const role = useApp((s) => s.role);
  const L = useLayer(); const go = useGo();
  const auditor = erAuditor(role);
  const back = auditor ? { href: "/ws/evidence", label: "Evidence" } : { href: "/ws/work", label: "My Work" };
  const found = findRequest(id);
  if (!found) return <Page title="Evidence request not found" back={back}><Empty icon="evidence" title="No such request">There is no evidence request &ldquo;{id}&rdquo; for you. It may have been reassigned to someone else, or the link may be wrong.</Empty></Page>;
  const x = viewOf(found); const you = youOf(found);
  const upWhy = whyCannot(found, "upload"); const subWhy = whyCannot(found, "submit"); const reWhy = whyCannot(found, "reassign"); const caWhy = whyCannot(found, "cancel");
  const coList = x.coRequesters ?? []; const coLive = erCoRequesters(x);
  const coAdmin = !erCoAdminBlock(role); // follow-up 3: a company admin adds and removes external auditors
  const addable = coAdmin ? addableAuditors(found) : [];
  const addWhy = coAdmin ? whyCannotAddAuditor(found) || (addable.length ? null : eligibleAuditors().length ? "Every external auditor with a live engagement is already on this request." : "No external auditor has a live engagement.") : null;
  const orphan = orphanOf(found); const adminCancel = !you.requester && orphan && role.replace(/\d+$/, "") === "admin"; // decision B
  const canAudits = modAllowed(role, "ws", "audits");
  const left = daysLeft(x.dueAt); const canControls = modAllowed(role, "ws", "controls"); const canEvidence = modAllowed(role, "ws", "evidence") && !auditor; // an auditor sees evidence only when shared
  const fileRef = (f: ErFile) => {
    const name = safeFileName(f.name);
    return API_ON ? { name, base: memberFile("evidence-request", id, f.id), can: f.can }
      : { name, local: demoFile(f.localId), onLocal: (as: "view" | "download") => wsLog(as === "view" ? "file.viewed" : "file.downloaded", `${id}: ${name} (this browser tab)`, "Control") };
  };
  const cancel = () => askReason(L, { title: "Cancel request", label: "Why is it cancelled?", confirm: "Cancel request", danger: true,
    intro: <>The assignee, {x.assignee}{coLive.length ? <>, and the co-requesters ({coLive.map((c) => c.name).join(", ")})</> : null}{adminCancel ? <>, and {x.requester}</> : null} are told. Evidence already submitted stays.</>,
    run: async (reason) => { await cancelRequest(id, reason); return "Request cancelled"; } });
  const withdraw = () => askReason(L, { title: "Withdraw from this request", label: "Why do you no longer need it?", confirm: "Withdraw", danger: true,
    intro: <>{x.requester} and {x.assignee} are told. The request stays open for {x.requester}, with its due date. You no longer see it afterwards.</>,
    run: async (reason) => { await withdrawFromRequest(id, reason); go(back.href); return "You withdrew from the request"; } });
  const reassign = () => L.openModal("Reassign request", (close) => <Reassign x={x} close={close} toast={L.toast} />);
  const addAuditor = () => askReason(L, { title: "Add an external auditor", selectLabel: "External auditor", select: addable, label: "Note for the auditor (optional)", min: 0, max: ER_NOTE_MAX, confirm: "Add auditor",
    intro: <>They become a co-requester and see this request, its submissions and its Activity while it is inside their live engagement scope. Every control, requirement or engagement it names must be in that scope. The due date stays {x.due}. They are told in Selvara and by email (the title, the due date and a link); {x.assignee} and {x.requester} are told in Selvara.</>,
    run: async (note, pick) => { const who = addable.find((p) => p.id === pick)!; await addAuditorToRequest(id, who, note); return `${who.name} added to ${id}`; } });
  const removeAuditor = (c: { name: string; userId?: string }) => askReason(L, { title: `Remove ${c.name}`, label: "Why are they removed?", confirm: "Remove", danger: true,
    intro: <>{c.name} no longer sees this request and is told. {x.assignee} and {x.requester} are told. The due date stays {x.due}.</>,
    run: async (reason) => { await removeAuditorFromRequest(id, c, reason); return `${c.name} removed from ${id}`; } });

  return (
    <Page title={x.title} rid={x.id} sub={`Requested by ${x.requester}, assigned to ${x.assignee}`} back={back} status={<ErStatusChip s={x.status} />} acts={<>
      {you.requester ? <button className="btn btn-secondary" disabled={!!reWhy} title={reWhy || undefined} onClick={reassign}><Icon name="user" />Reassign</button> : null}
      {coAdmin ? <button className="btn btn-secondary" disabled={!!addWhy} title={addWhy || undefined} onClick={addAuditor}><Icon name="user" />Add auditor</button> : null}
      {/* ending the request (cancel, withdraw) is under More actions; one of them alone shows as its own button */}
      <RowActions of={x.id} actions={[
        you.requester || adminCancel ? { label: "Cancel request", icon: "x", whyNot: caWhy, run: cancel } : null,
        you.coRequester ? { label: "Withdraw", icon: "x", whyNot: whyCannot(found, "withdraw"), run: withdraw } : null,
      ]} />
    </>}>
      <RecordTabs kind="evidence-request" id={id} stamps={stampsOf("evidence-request", x, API_ON)}>
      <div className="scroll rec-scroll">
        {(x.status === "Rejected" || x.status === "Overdue") && x.rejection ? (
          <div className="banner warn" role="status" data-testid="er-returned"><Icon name="back" /> <strong>Returned by {x.rejection?.by}</strong>: {sentence(x.rejection?.reason)} Upload what is needed, then submit again.</div>
        ) : null}
        {x.status === "Cancelled" ? <div className="banner info" role="status"><Icon name="x" /> <strong>Cancelled by {x.cancelled?.by}</strong>: {x.cancelled?.reason}</div> : null}
        {x.status === "Accepted" ? <div className="banner info" role="status"><Icon name="check" /> <strong>Accepted.</strong> The request is closed.</div> : null}
        {orphan && ["Open", "Rejected", "Overdue", "Submitted"].includes(x.status) && !auditor ? (
          <div className="banner info" role="status" data-testid="er-orphan"><Icon name="audits" /> <strong>The engagement is no longer live.</strong> Its external auditor no longer sees this request. A company admin may cancel it.</div>
        ) : null}
        <div className="rec-grid">
          <div className="rec-main">
            <div className="card"><div className="c-head"><h2>What is asked</h2></div><div className="c-body">
              <p style={{ marginTop: 0, whiteSpace: "pre-wrap" }} data-testid="er-instructions">{x.instructions}</p>
              <p className="field help" style={{ margin: 0 }}>{x.types.length ? `Expected file types: ${x.types.join(", ")}.` : "Any file type allowed for evidence."}</p>
            </div></div>

            {coList.length ? (
              <div className="card" data-testid="er-co"><div className="c-head"><h2>Also requested by</h2><span className="sub">{coLive.length}</span></div><div className="c-body">
                <ul style={{ margin: 0, padding: 0, listStyle: "none", display: "grid", gap: 10 }}>
                  {coList.map((c, i) => (
                    <li key={i} style={{ borderBottom: "1px solid var(--line)", paddingBottom: 8 }}>
                      <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "baseline" }}>
                        <strong>{c.name}</strong>{c.added ? <span className="sub">added by {c.added.by} <When at={c.added.at} /></span> : <span className="sub">joined <When at={c.at} />; asked for <When at={c.due} /></span>}
                        {c.withdrawn ? <span className="tag"><Icon name="x" /> Withdrawn</span> : null}
                        {c.removed ? <span className="tag"><Icon name="x" /> Removed</span> : null}
                        {coAdmin && c.added && !c.withdrawn && !c.removed ? <button className="btn btn-ghost sm" style={{ marginLeft: "auto" }} aria-label={`Remove ${c.name}`} onClick={() => removeAuditor(c)}><Icon name="x" />Remove</button> : null}
                      </div>
                      {c.note ? <p style={{ margin: "4px 0 0", whiteSpace: "pre-wrap" }}>{c.note}</p> : null}
                      {c.withdrawn ? <p className="field help" style={{ margin: "4px 0 0" }}>Withdrew <When at={c.withdrawn.at} />: {c.withdrawn.reason}</p> : null}
                      {c.removed ? <p className="field help" style={{ margin: "4px 0 0" }}>Removed by {c.removed.by} <When at={c.removed.at} />: {c.removed.reason}</p> : null}
                    </li>
                  ))}
                </ul>
                <p className="field help" style={{ margin: "8px 0 0" }}>An external auditor who asked {x.assignee} for the same evidence joins this request instead of making another one. The earlier due date applies until the evidence is submitted. A company admin may also add an external auditor whose live engagement covers this request; that does not change the due date.</p>
              </div></div>
            ) : null}

            {you.assignee || x.drafts.length ? (
              <div className="card" data-testid="er-files"><div className="c-head"><h2>Your files</h2><span className="sub">{x.drafts.length}</span></div><div className="c-body">
                {x.drafts.length ? (
                  <DocGrid>{x.drafts.map((f) => <Attachment key={f.id} file={fileRef(f)} meta={`${f.size}; not submitted yet`}
                    extra={you.assignee ? <button className="btn btn-ghost sm" aria-label={`Discard ${f.name}`} onClick={() => discardDraft(id, f.id).then(() => L.toast(`${f.name} discarded`)).catch((e) => L.toast(apiMessage(e, "Could not discard the file."), false))}><Icon name="x" />Discard</button> : null} />)}</DocGrid>
                ) : <p className="field help" style={{ marginTop: 0 }}>No files yet.</p>}
                {you.assignee ? <Upload x={x} why={upWhy} /> : null}
              </div></div>
            ) : null}

            {you.assignee ? <Submit x={x} why={subWhy} /> : null}

            <div className="card"><div className="c-head"><h2>Submissions</h2><span className="sub">{x.submissions.length}</span></div><div className="c-body">
              {x.submissions.length ? x.submissions.slice().reverse().map((s) => (
                <div key={s.n} style={{ borderBottom: "1px solid var(--line)", padding: "8px 0" }}>
                  <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center" }}>
                    <strong>Submission {s.n}</strong><span className="sub">by {s.by}, <When at={s.at} /></span>
                    {canEvidence ? <button className="btn btn-ghost sm" onClick={() => go(`/ws/evidence/${encodeURIComponent(s.evidenceId)}`)}><Icon name="evidence" />Open {s.evidenceId} v{s.ver}</button> : <span className="tag num">{s.evidenceId} v{s.ver}</span>}
                  </div>
                  {s.note ? <p className="field help" style={{ margin: "4px 0" }}>Note: {s.note}</p> : null}
                  <DocGrid>{s.files.map((f) => <Attachment key={f.id} file={fileRef(f)} meta={f.size} />)}</DocGrid>
                </div>
              )) : auditor && x.status === "Submitted" ? <Empty compact icon="clock" title="Under the company's review">{ER_UNDER_REVIEW}</Empty> : <Empty compact icon="evidence" title={auditor ? "Nothing to see yet" : "Nothing submitted yet"} />}
            </div></div>
          </div>

          <aside className="rec-side">
            <div className="card"><div className="c-head"><h2>Details</h2></div><div className="c-body">
              <dl className="meta-grid">
                <dt>Status</dt><dd><ErStatusChip s={x.status} /></dd>
                <dt>Due</dt><dd data-testid="er-due">{x.dueTime ? <When at={x.dueAt} /> : <><When at={x.due} /><span className="sub">, end of day</span></>}{["Open", "Rejected"].includes(x.status) ? <span className="sub"> ({left > 0 ? `${left} day${left === 1 ? "" : "s"} left` : "due today"})</span> : null}</dd>
                {x.controlId ? <><dt>Control</dt><dd>{canControls ? <a href={`/ws/controls/${encodeURIComponent(x.controlId)}`} onClick={(e) => { e.preventDefault(); go(`/ws/controls/${encodeURIComponent(x.controlId!)}`); }}>{x.controlId}</a> : x.controlId} {x.controlTitle}</dd></> : null}
                {x.fw && x.ref ? <><dt>Requirement</dt><dd>{x.ref} ({x.fw})</dd></> : null}
                {x.engagementId ? <><dt>Engagement</dt><dd data-testid="er-engagement">{canAudits && !orphan ? <a href={`/ws/audits/${encodeURIComponent(x.engagementId)}`} onClick={(e) => { e.preventDefault(); go(`/ws/audits/${encodeURIComponent(x.engagementId!)}`); }}>{x.engagementId}</a> : x.engagementId} {x.engagementName}</dd></> : null}
                <dt>Requested by</dt><dd>{x.requester}</dd>
                {coLive.length ? <><dt>Co-requesters</dt><dd>{coLive.map((c) => c.name).join(", ")}</dd></> : null}<dt>Assigned to</dt><dd>{x.assignee}</dd><dt>ID</dt><dd className="num">{x.id}</dd>
              </dl>
            </div></div>
            <div className="card"><div className="c-head"><h2>Timeline</h2></div><div className="c-body">
              <ol style={{ margin: 0, paddingLeft: 18, fontSize: "var(--type-body-sm-size)", display: "grid", gap: 4 }} aria-label="Status changes">
                {x.events.map((v, i) => <li key={i}><strong>{v.status === "Rejected" ? "Returned" : v.status}</strong> by {v.by}, <When at={v.at} />{v.note ? `: ${v.note}` : ""}</li>)}
              </ol>
            </div></div>
          </aside>
        </div>
      </div>
      </RecordTabs>
    </Page>
  );
}

function Upload({ x, why }: { x: EvRequest; why: string | null }) {
  const L = useLayer(); const max = useUploadLimit();
  const configured = useSyncExternalStore(wsMeta.subscribe, () => wsMeta.get().filesConfigured, () => false);
  const [file, setFile] = useState<File | null>(null); const [added, setAdded] = useState(0); const [err, setErr] = useState(""); const [busy, setBusy] = useState(false);
  const accept = x.types.length ? x.types.map((t) => `.${t}`).join(",") : acceptFor("evidence");
  const go = async () => {
    if (busy) return; if (!file) { setErr("Choose a file."); return; }
    const bad = uploadProblem({ name: file.name, size: file.size }, "evidence", max); if (bad) { setErr(bad); return; }
    setBusy(true); setErr("");
    try { await uploadToRequest(x.id, file); setFile(null); setAdded((n) => n + 1); L.toast(`${file.name} added: submit when you are ready`); } catch (e) { setErr(apiMessage(e, "The file could not be uploaded. Try again.")); }
    setBusy(false);
  };
  if (API_ON && !configured) return <p className="field help">File uploads aren&apos;t available yet. Contact your platform administrator.</p>;
  return (
    <div style={{ marginTop: 10, display: "grid", gap: 6 }}>
      <div className="field" style={{ margin: 0 }}><label htmlFor="er-file">Add a file</label>
        <input key={added} className="input" type="file" id="er-file" accept={accept} disabled={!!why || busy} onChange={(e) => { setFile(e.target.files?.[0] ?? null); setErr(""); }} aria-describedby="er-file-help er-file-err" /></div>
      <UploadHint surface="evidence" id="er-file-help" note={x.types.length ? `This request expects ${x.types.join(", ")} files.` : undefined} />
      <p className="field help errmsg" id="er-file-err" role="alert" style={{ display: err ? "flex" : "none", margin: 0 }}><Icon name="alert" /><span>{err}</span></p>
      <div><button className="btn btn-secondary sm" disabled={!!why || busy} title={why || undefined} onClick={() => void go()}><Icon name="upload" />{busy ? "Uploading…" : "Upload file"}</button></div>
      {why ? <p className="field help" style={{ margin: 0 }}>{why}</p> : null}
    </div>
  );
}

function Submit({ x, why }: { x: EvRequest; why: string | null }) {
  const L = useLayer(); const [note, setNote] = useState(""); const [busy, setBusy] = useState(false); const [err, setErr] = useState("");
  const go = async () => {
    if (busy) return; setBusy(true); setErr("");
    try { const r = await submitRequest(x.id, note); setNote(unlessTyped(note, "")); L.toast(`Submitted as ${r.evidenceId} v${r.ver}: waiting for review`); } catch (e) { setErr(apiMessage(e, "The evidence could not be submitted. Try again.")); }
    setBusy(false);
  };
  return (
    <div className="card" data-testid="er-submit"><div className="c-head"><h2>Submit</h2></div><div className="c-body">
      <div className="field"><label htmlFor="er-note">Note for the reviewer (optional)</label><textarea className="input" id="er-note" rows={2} maxLength={ER_NOTE_MAX} value={note} onChange={(e) => setNote(e.target.value)} /></div>
      <p className="field help errmsg" role="alert" style={{ display: err ? "flex" : "none" }}><Icon name="alert" /><span>{err}</span></p>
      <button className="btn btn-primary" disabled={!!why || busy} title={why || undefined} onClick={() => void go()}><Icon name="check" />{busy ? "Submitting…" : "Submit evidence"}</button>
      {why ? <p className="field help" style={{ margin: "6px 0 0" }}>{why}</p> : <p className="field help" style={{ margin: "6px 0 0" }}>Your files become evidence waiting for review by someone else. You cannot review it yourself.</p>}
    </div></div>
  );
}

function Reassign({ x, close, toast }: { x: EvRequest; close: () => void; toast: LayerApi["toast"] }) {
  const [who, setWho] = useState<ErPerson | null>(null); const [reason, setReason] = useState(""); const [due, setDue] = useState(x.due >= dayAhead(0) ? x.due : dayAhead(7));
  const [err, setErr] = useState(""); const [busy, setBusy] = useState(false);
  const go = async () => {
    if (busy) return; if (!who) { setErr("Choose who should provide the evidence."); return; }
    if (reason.trim().length < 10) { setErr("Give a reason of at least 10 characters."); return; }
    setBusy(true); setErr("");
    try { await reassignRequest(x.id, who, reason, due !== x.due ? due : undefined); close(); toast(`Reassigned to ${who.name}`, "ok"); } catch (e) { setErr(apiMessage(e, "The request could not be reassigned. Try again.")); setBusy(false); }
  };
  return (
    <form onSubmit={(e) => { e.preventDefault(); void go(); }} noValidate>
      <p className="field help" style={{ marginTop: 0 }}>{x.assignee} and the new assignee are told. Files {x.assignee} uploaded but did not submit are discarded.</p>
      <AssigneePicker idBase="er-re" value={who?.id ?? ""} onChange={(p) => { setWho(p); setErr(""); }} label="New assignee" />
      <div className="field"><label htmlFor="er-re-due">Due date</label><input className="input" type="date" id="er-re-due" value={due} min={dayAhead(0)} onChange={(e) => setDue(e.target.value)} /></div>
      <div className="field"><label htmlFor="er-re-why">Reason <span style={{ color: "var(--bad-ink)" }}>*</span></label><textarea className="input" id="er-re-why" rows={2} maxLength={300} value={reason} onChange={(e) => { setReason(e.target.value); setErr(""); }} /></div>
      <p className="field help errmsg" role="alert" style={{ display: err ? "flex" : "none" }}><Icon name="alert" /><span>{err}</span></p>
      <LayerFoot><button type="button" className="btn btn-secondary" onClick={close}>Cancel</button><button type="button" className="btn btn-primary" disabled={busy} onClick={() => void go()}>Reassign</button></LayerFoot>
    </form>
  );
}
