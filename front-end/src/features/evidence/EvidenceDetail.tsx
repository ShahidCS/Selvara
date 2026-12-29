import { API_ON } from "@/lib/rbac";
import { evidenceExpired } from "@/lib/rulesWs";
import { Chip, Empty, Icon, IconAction, Page, StatusChip, Table, DocGrid } from "@/components/ui";
import { Attachment, AttachmentActions } from "@/components/kit/Attachment";
import { memberFile } from "@/services/files";
import { demoFile } from "@/lib/demoFiles";
import { wsLog } from "@/lib/audit";
import { extOfName, type FileCan } from "@/lib/fileAccess";
import { useLayer } from "@/hooks/useLayer";
import { bumpData, useApp, useData } from "@/lib/store";
import { useGo } from "@/lib/route";
import { safeFileName } from "@/lib/security";
import { iAm, uiMessage } from "@/lib/grcSod";
import * as svc from "@/features/evidence/services/evidence";
import { acceptedWithoutFile, EVIDENCE_NOT_SCANNED_ACK } from "@/lib/evidenceVersions";
import { AttachFile, DeleteEvidence, NewVersion, ReasonModal } from "./EvidenceForms";
import { RecordTabs } from "@/components/kit/ActivityPanel";
import { When } from "@/components/ui";
import { stampsOf } from "@/services/activity";
import { requestPath } from "@/services/evidenceRequests";
import { erShareNext } from "@/lib/evidenceRequests";
import { demoPeople, openBulkAssign } from "@/components/kit/BulkAssign";
import { runBulk } from "@/services/bulk";

/** Review state as a chip with icon and words. One name for the waiting state everywhere: "Pending review" (tab, KPI and chip). */
export function ReviewChip({ status }: { status: string }) {
  if (status === "Accepted" || status === "Rejected") return <StatusChip s={status} />;
  return <Chip cls="warn" icon="clock">Pending review</Chip>;
}
/** GAP-090: what the approver should know about the retention period (the service checks it again on approval; production: the server). */
function deleteNote(e: { deleteRequest?: { category?: string; at?: string } }): string {
  const r = svc.deleteRetention(e, e.deleteRequest?.category ?? "retention", e.deleteRequest?.at);
  if (r.block) return `. ${r.block}`;
  return r.exception ? `. Uploaded by mistake: deleted before the retention period ends (${r.deletableFrom}), recorded as uploaded in error.` : "";
}

/** An evidence item as a page (`/ws/evidence/:id`): review, attachments, version history and the two-person deletion. Same service calls as the old preview;
 *  the reason and choice dialogs (accept, reject, deletion request and decision, attach file, new version) remain dialogs. */
export function EvidenceDetail({ id }: { id: string }) {
  useData(); useApp((s) => s.role);
  const L = useLayer(); const go = useGo();
  const back = { href: "/ws/evidence", label: "Evidence" };
  const e = svc.findEvidence(id);
  if (!e) return <Page title="Evidence not found" back={back}><Empty icon="evidence" title="No such evidence">There is no evidence with the ID &ldquo;{id}&rdquo;. It may have been deleted, or the link may be wrong.</Empty></Page>;
  svc.evInit(e);
  const writeWhy = svc.whyCannotWrite();
  const removeWhy = svc.whyCannotRemoveFile(e); // an evidence writer (admin, owner, risk analyst); removal deletes nothing, so neither acceptance nor a legal hold stops it; an audit freeze does (WS10)
  const reviewWhy = svc.whyCannotReview(e); const fileWhy = svc.whyCannotAcceptFiles(e); // BP-016: accepted with a file, none of them held by the malware scan
  const unscanned = svc.unscannedFiles(e);
  const delWhy = svc.whyCannotRequestDelete(e);
  const pend = svc.pendingDelete(e);
  const decideWhy = pend ? svc.whyCannotDecideDelete(e) : null;
  const rv = e.review as { status: string; by?: string; at?: string; note?: string };
  // WS10: removing a file makes v(n+1) without it; the file stays in the version history, viewable and downloadable; review starts again
  const detach = (ai: number, file: string) => L.openModal("Remove file", (close) => <ReasonModal close={close} min={svc.EVIDENCE_REMOVE_NOTE.min} label="Why is it removed?" confirm="Remove file" danger
    title={`Removing ${file} makes version v${e.ver + 1} of ${e.name} without it. Nothing is deleted: the file stays in the version history (v${e.ver}), and the new version goes back to review. You cannot accept a version you made.`}
    run={async (note) => { await svc.removeAttachment(id, ai, note); return `${file} removed: v${e.ver + 1} is waiting for review`; }} />);
  const decide = (decision: "approve" | "reject") => L.openModal(decision === "approve" ? "Approve deletion" : "Reject deletion", (close) =>
    <ReasonModal title={`Deletion of ${e.name} requested by ${pend?.requestedBy} (${svc.EVIDENCE_DELETE_REASONS[e.deleteRequest?.category] ?? svc.EVIDENCE_DELETE_REASONS.retention}): ${e.deleteRequest?.reason}${deleteNote(e)}`} label={decision === "approve" ? "Approval reason" : "Reason"} min={10} confirm={decision === "approve" ? "Approve and delete" : "Reject"} danger={decision === "approve"} close={close}
      run={async (r) => { const done = await svc.decideDelete(id, decision, r); if (done) go("/ws/evidence"); return done ? "Evidence deleted (second admin approved)" : "Deletion rejected"; }} />);
  const review = (d: "Accepted" | "Rejected") => L.openModal(d === "Accepted" ? "Accept evidence" : "Reject evidence", (close) =>
    <ReasonModal title={`Collected by ${e.by}. You confirm you did not collect or change this evidence.`} label={d === "Accepted" ? "Review note (optional)" : "What needs fixing"} min={d === "Accepted" ? 0 : 10} confirm={d === "Accepted" ? "Accept" : "Reject"} close={close}
      ack={d === "Accepted" && unscanned ? `I know that ${unscanned === 1 ? "one file" : `${unscanned} files`} of this evidence ${unscanned === 1 ? "was" : "were"} not scanned for malware.` : undefined} ackError={EVIDENCE_NOT_SCANNED_ACK}
      run={async (r) => { const done = await svc.reviewEvidence(id, d, r, d === "Accepted" && !!unscanned); return d === "Accepted" ? `Evidence accepted${erShareNext(done?.toShare ?? [])}` : "Evidence rejected"; }} />);
  // a reviewer for evidence nobody may review yet (phase 4c: evidence for an external auditor's request whose control owner cannot review it), or whose reviewer is not an active member
  const assignReviewer = () => openBulkAssign(L, { title: "Assign reviewer", noun: "evidence item", ids: [String(e.id)],
    pick: { label: "Reviewer", help: "A company admin, owner or risk analyst who did not collect, version or attach to the evidence, and is not the assignee of a request it answers. External auditors never review.", demoPeople: demoPeople() },
    run: ({ person }) => runBulk("evidence.reviewer", "Evidence: assign reviewer", [String(e.id)], { reviewerId: person!.id }, (x) => svc.assignReviewerDemo(x, person!.name)) });
  const btn = (label: string, icon: string, why: string | null, onClick: () => void, cls = "btn-ghost", size = "sm") => <button className={`btn ${cls}${size ? " " + size : ""}`} disabled={!!why} title={why || undefined} onClick={onClick}><Icon name={icon} />{label}</button>;

  return (
    <Page title={e.name} rid={e.id} back={back} acts={<>
      {!writeWhy && (!e.reviewer?.name || svc.reviewerInactive(e)) && rv.status === "Pending review" ? <IconAction icon="user" label="Assign reviewer" onClick={assignReviewer} /> : null}
      <IconAction icon="edit" label="Edit" disabled={!!writeWhy} title={writeWhy || undefined} onClick={() => go(`/ws/evidence/${encodeURIComponent(id)}/edit`)} />
      {btn("Request deletion", "trash", delWhy, () => L.openModal("Request deletion", (close) => <DeleteEvidence id={id} close={close} />), "btn-ghost", "")}
    </>}>
      <RecordTabs kind="evidence" id={id} stamps={stampsOf("evidence", e, API_ON)}>
      <div className="scroll rec-scroll">
        {pend ? (
          <div className="card" style={{ background: "var(--warn-bg)", borderColor: "var(--warn-ink)", marginBottom: 12 }} role="status"><div className="c-body" style={{ padding: 12 }}>
            <div style={{ fontWeight: 600 }}><Icon name="alert" /> Deletion requested by {pend.requestedBy}</div>
            <div style={{ fontSize: "var(--type-body-sm-size)", color: "var(--muted)", margin: "3px 0 8px" }}>Reason: {e.deleteRequest?.reason}. A second admin must approve; nothing is deleted yet.</div>
            <div className="btngrp">
              {btn("Approve deletion", "check", decideWhy, () => decide("approve"), "btn-danger")}
              {btn("Reject", "x", decideWhy, () => decide("reject"), "btn-secondary")}
              {iAm(pend.requestedBy) ? btn("Withdraw", "back", null, async () => { try { await svc.withdrawDelete(id); L.toast("Request withdrawn"); bumpData(); } catch (x) { L.toast(uiMessage(x), false); } }) : null}
            </div>
            {decideWhy ? <p className="field help" style={{ margin: "6px 0 0" }}>{decideWhy}</p> : null}
          </div></div>
        ) : null}

        <div className="rec-grid">
          <div className="rec-main">
            <div className="card"><div className="c-head"><h2>Review</h2><ReviewChip status={rv.status} /></div><div className="c-body">
              {/* the sentence and its two decisions on one row; the decisions go under it where there is no room */}
              <div style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: 12 }}>
                <p className="field help" style={{ margin: 0, flex: "1 1 18rem", minWidth: 0 }}>{rv.status}{rv.by ? <> by {rv.by} on <When at={rv.at} /></> : ""}{rv.note ? `: ${rv.note}` : ""}. A reviewer who did not collect, version or attach to this evidence accepts or rejects it.</p>
              </div>
              {reviewWhy || fileWhy ? <p className="field help" style={{ margin: "6px 0 0" }}>{reviewWhy || fileWhy}</p> : null}
              {acceptedWithoutFile(e) ? <p className="field help" style={{ margin: "6px 0 0" }}><Icon name="alert" /> Accepted without a file, before a file was needed. It stays accepted, but no new Pass can rest on it.</p> : null}
            </div></div>

            <div className="card"><div className="c-head"><h2>Attachments</h2><span className="sub">{e.attachments.length}</span>
              <div className="r"><IconAction sm icon="plus" label="Attach file" disabled={!!writeWhy} title={writeWhy || undefined} onClick={() => L.openModal("Attach file", (close) => <AttachFile id={id} close={close} />)} /></div></div>
              <div className="c-body flush" style={{ padding: 0 }}>
                {e.attachments.length ? (
                  <Table label="Attachments" cols={[{ t: "No." }, { t: "File name" }, { t: "Format" }, { t: "Size" }, { t: "", r: true }]}>
                    {e.attachments.map((a: { id?: string; name: string; size: string; can?: FileCan; localId?: string }, ai: number) => {
                      // WS2: View and Download from the server (production), or from bytes chosen in this tab (the demonstration); Remove unchanged
                      const name = safeFileName(a.name);
                      const file = API_ON ? { name, base: a.id ? memberFile("evidence", id, a.id) : undefined, can: a.can }
                        : { name, local: demoFile(a.localId), onLocal: (as: "view" | "download") => wsLog(as === "view" ? "file.viewed" : "file.downloaded", `Evidence ${id} v${e.ver}: ${name} (this browser tab)`, "Control") };
                      // View and Download are icons whose label opens on hover and focus; Remove makes a new version, so it keeps its label
                      return (
                        <tr key={a.id ?? ai} data-testid="attachment">
                          <td className="num">{ai + 1}</td><td className="strong" style={{ whiteSpace: "normal", overflowWrap: "anywhere" }}>{name}</td><td>{extOfName(name).toUpperCase() || "File"}</td><td className="num" style={{ whiteSpace: "nowrap" }}>{a.size}</td>
                          <td className="r"><AttachmentActions expand file={file} extra={<button className="btn btn-ghost sm" disabled={!!removeWhy} title={removeWhy || undefined} aria-label={`Remove ${name}`} onClick={() => detach(ai, name)}><Icon name="x" />Remove</button>} /></td>
                        </tr>
                      );
                    })}
                  </Table>
                ) : <Empty icon="evidence" title="No files attached">Attach the file this evidence refers to.</Empty>}
              </div></div>

            <div className="card"><div className="c-head"><h2>Version history</h2>
              <div className="r"><IconAction sm icon="plus" label="New version" disabled={!!writeWhy} title={writeWhy || undefined} onClick={() => L.openModal("New version", (close) => <NewVersion id={id} close={close} />)} /></div></div>
              <div className="c-body flush" style={{ padding: 0 }}>
                <Table cols={[{ t: "Version" }, { t: "Date" }, { t: "By" }, { t: "Note" }]}>
                  {e.history.slice().reverse().map((h: { ver: number; at: string; by: string; note: string }, i: number) => (
                    <tr key={i}><td className="strong num">v{h.ver}</td><td><When at={h.at} /></td><td>{h.by}</td><td>{h.note}</td></tr>
                  ))}
                </Table>
                {/* WS10: files removed from earlier versions are kept: viewable and downloadable with the same permissions */}
                {(e.retained ?? []).length ? (
                  <div style={{ padding: 12 }} data-testid="earlier-files">
                    <div className="sectitle" style={{ marginTop: 0 }}>Files of earlier versions</div>
                    <p className="field help" style={{ margin: "0 0 8px" }}>Removed from the current version and kept. They are deleted only with the evidence (a second admin approves) or by the retention schedule.</p>
                    <DocGrid>
                      {(e.retained as { id?: string; name: string; size: string; ver: number; removedInVer: number; removedBy: string; note: string; can?: FileCan; localId?: string }[]).slice().reverse().map((a, ri) => {
                        const name = safeFileName(a.name);
                        const file = API_ON ? { name, base: a.id ? memberFile("evidence", id, a.id) : undefined, can: a.can }
                          : { name, local: demoFile(a.localId), onLocal: (as: "view" | "download") => wsLog(as === "view" ? "file.viewed" : "file.downloaded", `Evidence ${id} v${a.ver} (earlier version): ${name} (this browser tab)`, "Control") };
                        return <Attachment key={a.id ?? `r${ri}`} file={file} meta={`${a.size}; in v${a.ver}, removed in v${a.removedInVer} by ${a.removedBy}: ${a.note}`} />;
                      })}
                    </DocGrid>
                  </div>
                ) : null}
              </div></div>
          </div>

          <aside className="rec-side">
            <div className="card"><div className="c-head"><h2>Details</h2></div><div className="c-body">
              <dl className="meta-grid"><dt>Type</dt><dd>{e.type}</dd><dt>Current version</dt><dd>v{e.ver}</dd><dt>Updated</dt><dd><When at={e.updated} /></dd><dt>Collected by</dt><dd>{e.by}</dd>{e.reviewer?.name ? <><dt>Reviewer</dt><dd>{e.reviewer.name}{svc.reviewerInactive(e) ? " (not an active member now)" : ""}</dd></> : null}{e.validUntil ? <><dt>Valid until</dt><dd>{e.validUntil}{evidenceExpired(e, new Date().toISOString().slice(0, 10)) ? <> <Chip cls="bad" icon="clock">Expired</Chip></> : null}</dd></> : null}{(e.requestIds ?? []).length ? <><dt>Evidence request</dt><dd>{(e.requestIds as string[]).map((r, i) => <span key={r}>{i ? ", " : ""}<a href={requestPath(encodeURIComponent(r))} onClick={(ev) => { ev.preventDefault(); go(requestPath(encodeURIComponent(r))); }}>{r}</a></span>)}</dd></> : null}<dt>ID</dt><dd className="num">{e.id}</dd></dl>
            </div></div>
            <div className="card"><div className="c-head"><h2>Notes</h2></div><div className="c-body"><p className="field help" style={{ margin: 0 }}>{e.note || "No notes."}</p></div></div>
          </aside>
        </div>
        {/* the review decision, out of the Review card: a bar that stays at the bottom of the page while the reviewer reads the attachments and versions */}
        {rv.status !== "Accepted" || !reviewWhy ? (
          <div className="decide-bar" role="region" aria-label="Review decision">
            <div className="decide-what"><strong>{rv.status}</strong><span>{e.id} · {e.name} · collected by {e.by}</span></div>
            <div className="btngrp">
              {btn("Accept", "check", reviewWhy || fileWhy, () => review("Accepted"), "btn-primary")}
              {btn("Reject", "x", rv.status === "Rejected" ? "Already rejected." : reviewWhy, () => review("Rejected"), "btn-secondary")}
            </div>
          </div>
        ) : null}
      </div>
      </RecordTabs>
    </Page>
  );
}
