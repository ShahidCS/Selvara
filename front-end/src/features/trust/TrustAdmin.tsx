import { AIPanel, Chip, Icon, IconAction, Page, RowActions, StatusChip, Switch, Table, Empty } from "@/components/ui";

/** One line per row, so every row of these tables is the same height (a narrow screen scrolls the table sideways). */
const ONE_LINE = { whiteSpace: "nowrap" } as const;
const DASH = <span style={{ color: "var(--muted)" }} aria-label="None">–</span>;
import { AttachmentActions } from "@/components/kit/Attachment";
import { memberFile } from "@/services/files";
import { fmtDay, parseDay } from "@/lib/grcSod";
import type { LayerApi } from "@/components/shell/LayerProvider";
import { DATA } from "@/lib/data";
import { API_ON } from "@/lib/rbac";
import { askReason } from "@/components/kit/ReasonDialog";
import { wsLog } from "@/lib/audit";
import { hasRole, SodError } from "@/lib/sod";
import { bumpData, useApp, useData, useModState } from "@/lib/store";
import { TRUST, viewersOf, type TrustViewer } from "@/lib/trustData";
import { useTableExport } from "@/components/kit/TableExport";
import * as svc from "@/features/trust/services/trust";
import { ApprovalsPanel, WhyNot, attempt } from "@/components/kit/sodKit";
import { ApproveForm, BlockDomainForm, DenyForm, NdaPublishForm, NdaRecords, NdaReview, PrivacyLinkForm, PublishForm } from "./TrustModals";
import { NEEDS_FILE, NOT_GIVEN, relationshipLabel, statedText, TRUST_SECTIONS, type TrustSection } from "@/lib/trustSections";
import { approvals, type Approval } from "@/lib/approvals";
import { useSyncExternalStore } from "react";
import { g4Meta } from "@/services/ws";
import { useLayer } from "@/hooks/useLayer";
import { openActivity, useCanSeeActivity } from "@/components/kit/ActivityPanel";
import { RecordStamps } from "@/components/ui";
import { stampsOf } from "@/services/activity";
import { UploadHint, uploadAccept, uploadProblem, useUploadLimit } from "@/components/kit/UploadHint";

const TABS: [string, string][] = [["resources", "Resources"], ["access", "Access & requests"], ["rules", "Access rules"], ["activity", "Activity & history"], ["chat", "Chatbot"]];
/** A demonstration record's file exists by name only; a new one there needs a file first. */
const hasFile = (t: { file?: unknown; needsFile?: boolean }) => (API_ON ? !!t.file : !t.needsFile);
const SEC = { margin: "0 0 8px" } as const;
/** Decision rows made in the session use ISO dates and full names; show them like the seeded rows ("22 Oct 2026", "J. Avery"). */
const dayText = (s: string) => { const d = parseDay(s); return d ? fmtDay(d) : s; };
const shortName = (s: string) => { const m = /^([A-Z])[a-z]+ (\S+)$/.exec(String(s ?? "").trim()); return m ? `${m[1]}. ${m[2]}` : s; };

/** Trust Center admin (source trustAdminView, lines 3369-3399). */
export default function TrustAdmin({ L, setPublic }: { L: LayerApi; setPublic: () => void }) {
  useData(); const history = useCanSeeActivity("trust-resource");
  const [tab, setTab] = useModState("trust.adm", "resources"); const uploadMax = useUploadLimit();
  const reqCount = TRUST.requests.length;
  const canAct = hasRole(useApp((s) => s.role), "admin", "owner");
  const noRole = canAct ? null : "Only admin or owner can do this.";

  /** The approver chooses which documents under NDA to share (none chosen is refused, here and on the server). */
  const approve = (id: string) => { if (TRUST.requests.some((x) => x.id === id)) L.openModal("Approve access request", <ApproveForm id={id} L={L} />); };
  const deny = (id: string) => { if (TRUST.requests.some((x) => x.id === id)) L.openModal("Deny access request", <DenyForm id={id} L={L} />); };
  /* Revoking and unblocking ask for a reason first, in both modes (production records it on the server; the demonstration logs it here). */
  const revoke = (i: number) => askReason(L, { title: `Revoke ${TRUST.accounts[i]?.company ?? "this account"}'s access?`, label: "Reason", confirm: "Revoke access", danger: true, intro: `${TRUST.accounts[i]?.company}'s viewers lose their documents under NDA at once, are signed out and are told that their access ended, not why.`,
    run: async (why) => {
      const a = await svc.revokeAccount(i, why); if (!a) throw new SodError("This account no longer exists.");
      if (!API_ON) wsLog("trust.account.revoked", `${a.company}; reason: ${why}`, "Policy");
      return `${a.company} access revoked`;
    } });
  /* BP-034: one viewer, or one of their documents; colleagues on the account keep theirs. */
  const revokeViewer = (i: number, v: TrustViewer) => askReason(L, { title: `Revoke ${v.email}'s access?`, label: "Reason", confirm: "Revoke this viewer", danger: true, intro: "They lose every document under NDA and are signed out of the Trust Center at once. Colleagues on the account keep their access.",
    run: async (why) => { await svc.revokeViewer(i, v, why); return `${v.email} access revoked`; } });
  const takeBack = (i: number, v: TrustViewer) => askReason(L, { title: `Take back a document from ${v.email}?`, label: "Reason", confirm: "Take back", danger: true, intro: "They can no longer open it from now on. Their other documents stay shared.",
    select: (v.access ?? []).map((x) => ({ id: x, name: x })), selectLabel: "Document", run: async (why, name) => { await svc.removeDocument(i, v, name, why); return `${name} is no longer shared with ${v.email}`; } });
  const ndaExport = useTableExport("nda-records");
  const unblock = (d: string) => askReason(L, { title: `Unblock ${d}?`, label: "Reason", confirm: "Unblock", intro: "Someone else must approve requests from this domain afterwards.",
    run: async (why) => { await svc.unblockDomain(d, why); if (!API_ON) wsLog("trust.domain.unblocked", `${d}; reason: ${why}`, "Policy"); return d + " unblocked"; } });
  const toggleChatbot = () => attempt(L, async () => { const on = await svc.setChatbot(!TRUST.chatbot); wsLog("trust.chatbot." + (on ? "enabled" : "disabled"), "Trust Center chatbot", "Policy"); bumpData(); });
  const doToggleVis = (i: number) => attempt(L, async () => {
    const t = await svc.toggleVisibility(i);
    if (t.pending) { wsLog("trust.visibility.publish_requested", t.name, "Policy"); L.toast("Publishing " + t.name + " needs approval from a different admin or owner"); bumpData(); return; }
    wsLog("trust.visibility.changed", t.name + " → " + t.access, "Policy");
    L.toast(t.name + " is now access-controlled"); bumpData();
  });
  /** Making a resource private takes effect at once and making it public again needs a second approver, so ask first. */
  const toggleVis = (i: number) => DATA.trust[i]?.access !== "Public" ? doToggleVis(i) : askReason(L, { title: "Make " + DATA.trust[i].name + " private?", label: "", confirm: "Make private", danger: true,
    intro: "Visitors lose access to it at once. Making it public again needs approval from a different admin or owner.",
    run: async () => { const t = await svc.toggleVisibility(i); if (t.pending) { wsLog("trust.visibility.publish_requested", t.name, "Policy"); return "Publishing " + t.name + " needs approval from a different admin or owner"; } wsLog("trust.visibility.changed", t.name + " → " + t.access, "Policy"); return t.name + " is now access-controlled"; } });

  let body;
  if (tab === "resources") {
    body = (
      <>
      <ApprovalsPanel prefix="trust." title="Publishing approvals (four-eyes)" review={reviewNda} />
      <SectionsCard canAct={canAct} noRole={noRole} preview={setPublic} />
      {canAct ? <UploadHint surface="trust" id="trust-upload-hint" note={API_ON ? "Document files are checked before they are stored." : "In this demonstration a file stays in this browser tab."} /> : null}
      <div className="panels" data-tour="trust-resources" style={{ gridTemplateColumns: "repeat(auto-fit,minmax(260px,1fr))", gridAutoRows: "min-content", alignContent: "start" }}>
        {DATA.trust.map((t, i) => (
          <div className="card" key={i}><div className="c-body">
            <div style={{ display: "flex", justifyContent: "space-between", gap: 10, alignItems: "start" }}><div style={{ fontWeight: 600 }}>{t.name}</div><StatusChip s={t.status} /></div>
            <div style={{ fontSize: "var(--type-body-sm-size)", color: "var(--muted)", marginTop: 8 }}><Icon name={t.access === "Public" ? "check" : "access"} /> {t.access}{API_ON && t.file ? ` · ${t.file.name}` : ""}</div>
            {t.access === "Public" && !hasFile(t) ? <div style={{ marginTop: 8 }}><Chip cls="warn" icon="alert">Needs a file</Chip>
              <p className="field help" style={{ margin: "6px 0 0" }}>Visitors see its name but cannot open it. Attach its file, then ask to make it public again.</p></div> : null}
            {API_ON && t.access !== "Public" ? <div style={{ marginTop: 8 }}>{t.sensitive ? <Chip cls="warn" icon="alert">Highly sensitive</Chip> : null}
              <p className="field help" style={{ margin: "6px 0 0" }}>Copies opened by people outside your company are stamped with their name, email and a reference{t.sensitive ? "; on the Regulated plan they can view it but not download it" : ""}.</p></div> : null}
            {API_ON ? <RecordStamps stamps={stampsOf("trust-resource", t as { id?: unknown; _stamps?: unknown }, true)} /> : null}
            <div className="btngrp" style={{ marginTop: 12, alignItems: "center" }}>
              {API_ON ? (t.file ? <AttachmentActions expand file={{ name: t.file.name, base: memberFile("trust", String(t.id), String(t.id)), can: t.file.can }} /> : <span className="field help" style={{ margin: 0 }}>No file attached yet</span>)
                : t.needsFile ? <span className="field help" style={{ margin: 0 }}>No file attached yet</span> : <AttachmentActions expand file={{ name: t.file?.name ?? t.name, local: t.local }} />}
              {t.access === "Public"
                ? <IconAction sm icon="access" label="Make private" name={`Make private: ${t.name}`} disabled={!canAct} title={noRole || undefined} onClick={() => toggleVis(i)} />
                : <button className="btn btn-secondary sm" aria-label={t.publishPending ? `Awaiting approval: ${t.name}` : `Make public: ${t.name} (needs approval)`} disabled={!canAct || !!t.publishPending || !hasFile(t)} title={noRole || (hasFile(t) ? undefined : NEEDS_FILE)} onClick={() => toggleVis(i)}><Icon name={t.publishPending ? "clock" : "eye"} />{t.publishPending ? "Awaiting approval" : "Make public"}</button>}
              {canAct ? <input id={`trust-file-${i}`} type="file" style={{ display: "none" }} tabIndex={-1} aria-label={"Attach file to " + t.name} aria-describedby="trust-upload-hint" {...uploadAccept("trust")} onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ""; if (!f) return; const bad = uploadProblem(f, "trust", uploadMax); if (bad) { L.toast(bad, false); return; } attempt(L, async () => { await svc.uploadResourceFile(i, f); L.toast("File attached to " + t.name); bumpData(); }); }} /> : null}
              <span style={{ marginInlineStart: "auto" }}><RowActions of={t.name} actions={[
                canAct ? { label: hasFile(t) ? "Replace file" : "Attach file", icon: "plus", run: () => document.getElementById(`trust-file-${i}`)?.click() } : null,
                history && t.id ? { label: "Activity", icon: "log", name: `Activity of ${t.name}`, run: () => openActivity(L, "trust-resource", String(t.id), t.name) } : null,
                API_ON && t.id && t.access !== "Public" ? { label: t.sensitive ? "Unmark highly sensitive" : "Mark highly sensitive", icon: "alert", whyNot: canAct ? null : noRole || "Not permitted", run: () => attempt(L, async () => { const r = await svc.setSensitivity(String(t.id), !t.sensitive); L.toast(r.sensitive ? `${r.name} is marked highly sensitive` : `${r.name} is no longer marked highly sensitive`); bumpData(); }) } : null,
              ]} /></span>
            </div>
          </div></div>
        ))}
      </div>
      </>
    );
  } else if (tab === "access") {
    body = (
      <div style={{ display: "flex", flexDirection: "column", gap: 16 }}>
        <section><div className="sectitle" style={SEC}>Pending access requests</div>
          {reqCount ? (
            <div style={ONE_LINE}><Table cols={[{ t: "Request" }, { t: "Requester" }, { t: "Full name" }, { t: "Company" }, { t: "Relationship" }, { t: "Requested on" }, { t: "Resource" }, { t: "Reason" }, { t: "" }]}>
              {TRUST.requests.map((r) => (
                <tr key={r.id}>
                  <td className="strong num">{r.id}</td>
                  <td>{r.who}{svc.isBlockedWho(r.who) ? <> <span className="chip bad" style={{ marginLeft: 4 }}><Icon name="alert" />Blocked domain</span></> : null}</td>
                  <td>{statedText(r.stated?.name)}</td><td>{statedText(r.stated?.org)}<br /><span style={{ color: "var(--muted)" }}>Account {r.company}</span></td><td>{relationshipLabel(r.stated?.relationship)}</td><td className="num">{r.at}</td>
                  <td>{r.resource}</td><td>{r.reason}</td>
                  <td className="r">
                    {(() => { const why = svc.approveBlockReason(r); return (<><div style={{ display: "flex", gap: 4, justifyContent: "flex-end" }}>
                      <button className="btn btn-ghost sm" disabled={!!why} aria-describedby={why ? "tra-" + r.id : undefined} onClick={() => approve(r.id)}><Icon name="check" />Approve</button>
                      <button className="btn btn-ghost sm" disabled={!canAct} title={noRole || undefined} onClick={() => deny(r.id)}><Icon name="x" />Deny</button></div>
                      <WhyNot id={"tra-" + r.id} text={why} />
                    </>); })()}
                  </td>
                </tr>
              ))}
            </Table></div>
          ) : <div className="empty" style={{ padding: 22 }}><div className="ei"><Icon name="check" /></div><h4>No requests waiting</h4></div>}
        </section>
        <section><div className="sectitle" style={SEC}>Customer trust accounts &amp; viewers with access</div>
          <p className="field help" style={{ margin: "0 0 8px" }}>Documents are granted to each viewer, and each viewer accepts the NDA for themselves; one person&rsquo;s grant or acceptance never covers a colleague. Revoke one viewer, take back one document, or revoke the whole account.</p>
          {API_ON && ndaExport ? <button type="button" className="btn btn-secondary sm" style={{ marginBottom: 8 }} onClick={() => ndaExport.run({}, [])}><Icon name="download" />Export NDA records</button> : null}
          <div style={ONE_LINE}><Table cols={[{ t: "Account" }, { t: "Domain" }, { t: "Viewer" }, { t: "Name and company" }, { t: "NDA" }, { t: "Documents granted" }, { t: "Access until" }, { t: "Status" }, { t: "" }]}>
            {TRUST.accounts.flatMap((a, i) => {
              const vs = a.viewers.length ? viewersOf(a) : [null];
              return vs.map((v, j) => {
                const docs = v ? (v.access ?? []) : [];
                return (
                  <tr key={i + "-" + j}>
                    <td className="strong">{a.company}</td><td>{a.domain}</td>
                    <td>{v ? v.email : <span style={{ color: "var(--muted)" }}>None yet</span>}</td>
                    <td>{!v ? DASH : v.stated ? `${statedText(v.stated.name)}, ${statedText(v.stated.org)}` : NOT_GIVEN}</td>
                    <td>{v ? (v.nda.startsWith("Accepted") ? <Chip cls="ok" icon="check">{v.nda}</Chip> : <Chip cls="warn" icon="clock">Pending</Chip>) : DASH}</td>
                    <td>{v ? docs.join(", ") || "No documents" : DASH}</td>
                    <td className="num">{v && v.until && docs.length ? v.until : DASH}</td>
                    <td><StatusChip s={a.status} /></td>
                    {/* access is revoked for the whole account (every viewer); the action is on each of the account's lines, and says so */}
                    <td className="r"><span style={{ display: "inline-flex", gap: 4, alignItems: "center" }}>{a.status === "Active" ? <button className="btn btn-ghost sm" aria-label={`Revoke account ${a.company}`} disabled={!canAct} title={noRole || undefined} onClick={() => revoke(i)}>Revoke account</button> : null}
                      <RowActions of={v ? v.email : a.company} actions={[
                        v && a.status === "Active" ? { label: "Revoke this viewer", icon: "x", name: `Revoke viewer ${v.email}`, whyNot: noRole, run: () => revokeViewer(i, v) } : null,
                        v && a.status === "Active" ? { label: "Take back a document", icon: "evidence", name: `Take back a document from ${v.email}`, whyNot: noRole ?? (docs.length ? null : "No documents are shared with them."), run: () => takeBack(i, v) } : null,
                        API_ON && a.id && canAct ? { label: "NDA records", icon: "log", name: `NDA records of ${a.company}`, run: () => L.openModal(`NDA records of ${a.company}`, <NdaRecords L={L} accountId={a.id!} company={a.company} />, undefined, { wide: true }) } : null,
                      ]} /></span></td>
                  </tr>
                );
              });
            })}
          </Table></div>
        </section>
        <div>
          <section><div className="sectitle" style={SEC}>Decision history</div>
            {TRUST.decisions.length ? (
              <Table cols={[{ t: "When" }, { t: "Requester" }, { t: "Resource" }, { t: "Decision" }, { t: "By" }, { t: "Note" }]}>
                {TRUST.decisions.map((d, i) => (
                  <tr key={i}>
                    <td className="num">{dayText(d.at)}</td><td>{d.who}</td><td>{d.resource}</td>
                    <td>{d.decision === "Approved" ? <Chip cls="ok" icon="check">Approved</Chip> : <Chip cls="bad" icon="x">Denied</Chip>}</td>
                    <td>{shortName(d.by)}</td><td>{d.note || DASH}</td>
                  </tr>
                ))}
              </Table>
            ) : <Empty compact icon="check" title="No decisions recorded yet" />}
          </section>
        </div>
      </div>
    );
  } else if (tab === "rules") {
    body = (
      <div style={{ display: "flex", flexDirection: "column", gap: 16 }}>
        <p className="field help" style={{ margin: 0 }}>Standing rules for who may ask for access. A request from a blocked domain can be made but never approved: deny it to tell the person. Unblocking a domain does not grant access by itself.</p>
        <section><div className="sectitle" style={SEC}>Blocked domains</div>
          <div style={{ display: "flex", gap: 6, flexWrap: "wrap", marginBottom: 10 }}>
            {TRUST.blocked.length ? TRUST.blocked.map((d) => (
              <span className="chip neutral" key={d} style={{ paddingRight: 2 }}>{d} <button type="button" className="btn btn-ghost sm" onClick={() => unblock(d)} aria-label={"Unblock " + d} title={"Unblock " + d} disabled={!canAct}
                style={{ minWidth: 24, minHeight: 24, width: 24, height: 24, padding: 0, justifyContent: "center" }}><Icon name="x" aria-hidden="true" /></button></span>
            )) : <span style={{ fontSize: "var(--type-body-sm-size)", color: "var(--muted)" }}>No blocked domains.</span>}
          </div>
          <button className="btn btn-secondary sm" disabled={!canAct} title={noRole || undefined} onClick={() => L.openModal("Block a domain", <BlockDomainForm L={L} />)}><Icon name="plus" />Block a domain</button>
        </section>
      </div>
    );
  } else if (tab === "activity") {
    body = (
      <div className="split" style={{ gridTemplateColumns: "1.3fr 1fr" }}>
        <section><div className="sectitle" style={SEC}>Recent viewer activity</div>
          <Table cols={[{ t: "When" }, { t: "Viewer" }, { t: "Activity" }]}>
            {TRUST.activity.map((a, i) => <tr key={i}><td style={{ fontSize: "var(--type-caption-size)", color: "var(--muted)", whiteSpace: "nowrap" }}>{a.at}</td><td className="strong" style={{ fontSize: "var(--type-body-sm-size)" }}>{a.who}</td><td>{a.what}</td></tr>)}
          </Table>
        </section>
        <section><div className="sectitle" style={SEC}>Public-page change history</div>
          <div className="feed">{TRUST.modeHist.map((h, i) => (
            <div className="feed-item" key={i}><span className="dot" style={{ marginTop: 5, background: "var(--accent)" }}></span><div className="fi"><div className="ft">{h.change}</div><div className="fm">{h.at} · {h.who}</div></div></div>
          ))}</div>
        </section>
      </div>
    );
  } else {
    body = (
      <div style={{ maxWidth: 760 }}>
        <div className="card" style={{ boxShadow: "none", background: "var(--accent-weak)", borderColor: "transparent", marginBottom: 12 }}>
          <div className="c-body" style={{ padding: "12px 14px" }} title={noRole || undefined}>
            <Switch id="trust-chatbot" label="Trust Center chatbot" hint="Answers visitor questions from the library answers you made public only, and from none while the FAQ section is hidden." checked={!!TRUST.chatbot} disabled={!canAct} onChange={() => toggleChatbot()} />
          </div>
        </div>
        {API_ON ? <PublicPageCard canAct={canAct} noRole={noRole} /> : null}
        {API_ON ? <NdaCard canAct={canAct} noRole={noRole} /> : null}
        {API_ON ? <PrivacyCard /> : null}
        <div className="sectitle" style={SEC}>Conversation log</div>
        {TRUST.chats.length ? TRUST.chats.map((c, i) => (
          <div key={i} style={{ marginBottom: 12 }}>
            <div style={{ fontSize: "var(--type-caption-size)", color: "var(--muted)", marginBottom: 4 }}>{dayText(c.at)} · visitor ({c.who})</div>
            <div style={{ fontWeight: 500, marginBottom: 6 }}>{c.q}</div>
            <AIPanel source="Trust Center chatbot" label={"Chatbot answer to: " + c.q}><p style={{ margin: "6px 0 0", fontSize: "var(--type-body-sm-size)", color: "var(--ink-2)" }}>{c.a}</p></AIPanel>
          </div>
        )) : <Empty compact icon="message" title="No conversations yet" />}
      </div>
    );
  }

  return (
    <Page mod="trust" acts={<>
      <button className="btn btn-secondary" data-tour="trust-preview" onClick={setPublic}><Icon name="eye" />Preview public page</button>
      {tab === "resources" ? <button className="btn btn-primary" data-tour="trust-publish" disabled={!canAct} title={noRole || undefined} onClick={() => L.openModal("Publish resource", <PublishForm L={L} />)}><Icon name="plus" />Publish resource</button> : null}
    </>}>
      <div className="card" style={{ flex: "0 1 auto", minHeight: 0 }}>
        <div className="c-head"><div className="tabs" role="tablist" aria-label="Trust Center admin" data-tour="trust-tabs">{TABS.map((t) => (
          <button key={t[0]} type="button" className="tab" role="tab" aria-selected={tab === t[0]} onClick={() => setTab(t[0])}>{t[1]}{t[0] === "access" && reqCount ? <> <span className="tag" style={{ marginLeft: 4 }}>{reqCount}</span></> : null}{t[0] === "rules" && TRUST.blocked.length ? <> <span className="tag" style={{ marginLeft: 4 }}>{TRUST.blocked.length}</span></> : null}</button>
        ))}</div></div>
        <div className="c-body scroll" id="trustAdmBody">{body}</div>
      </div>
    </Page>
  );
}

/** Production (group 8b): the anonymous public page at /trust/<company code>. */
function PublicPageCard({ canAct, noRole }: { canAct: boolean; noRole?: string | null }) {
  const L = useLayer();
  const pg = useSyncExternalStore(g4Meta.subscribe, () => g4Meta.get().trustPage, () => g4Meta.get().trustPage);
  if (!pg) return null;
  const url = typeof window !== "undefined" && pg.ref ? `${window.location.origin}/trust/${pg.ref}` : "";
  const toggle = () => attempt(L, async () => { const r = await svc.setPublicPage(!pg.on); L.toast(r.pending ? "Turning the public page on needs a different admin or owner to approve" : r.on ? "Public page on" : "Public page turned off"); bumpData(); });
  return (
    <div className="card" style={{ boxShadow: "none", background: "var(--surface-2)", borderColor: "transparent", marginBottom: 12 }}>
      <div className="c-body" style={{ display: "flex", alignItems: "center", gap: 10, padding: "12px 14px", flexWrap: "wrap" }}>
        <div style={{ flex: "1 1 320px" }}>
          <div style={{ fontWeight: 600 }}>Public page for visitors without an account</div>
          <div style={{ fontSize: "var(--type-body-sm-size)", color: "var(--muted)" }}>{pg.on ? <>On since {pg.since} (approved by {pg.by}): <a href={url} target="_blank" rel="noopener noreferrer">{url}</a></> : pg.pending ? "Turning it on is waiting for a second admin or owner (Approvals)." : "Off. When on, anyone can see the sections you publish (What visitors can see, on the Resources tab)."}
            {" The address uses your company code, which is also what people type to ask to join your workspace; a join request always needs an admin's approval."}
            {!pg.mail ? " Email is not set up for the platform, so visitors cannot verify an address to request documents or subscribe." : " Visitors confirm a work email with a code before they request a document, accept the NDA or subscribe."}</div>
        </div>
        <button className={`btn ${pg.on ? "btn-secondary" : "btn-primary"} sm`} disabled={!canAct || (!pg.on && !!pg.pending)} title={noRole || undefined} onClick={toggle}>{pg.on ? "Turn off" : "Ask to turn on"}</button>
      </div>
    </div>
  );
}

/** Phase 3c: the NDA in force (Selvara's standard wording until the company publishes its own) and its versions. */
function NdaCard({ canAct, noRole }: { canAct: boolean; noRole?: string | null }) {
  const L = useLayer();
  const nda = useSyncExternalStore(g4Meta.subscribe, () => g4Meta.get().trustNda ?? null, () => null);
  if (!nda) return null; const next = nda.next;
  return (
    <div className="card" style={{ boxShadow: "none", background: "var(--surface-2)", borderColor: "transparent", marginBottom: 12 }} data-testid="trust-nda-card">
      <div className="c-body" style={{ display: "flex", alignItems: "center", gap: 10, padding: "12px 14px", flexWrap: "wrap" }}>
        <div style={{ flex: "1 1 320px" }}>
          <div style={{ fontWeight: 600 }}>Non-disclosure agreement, version {nda.version}</div>
          <div style={{ fontSize: "var(--type-body-sm-size)", color: "var(--muted)" }}>{nda.version ? `Published ${nda.at} by ${nda.by}${nda.approvedBy ? `, approved by ${nda.approvedBy}` : ""}.` : "Selvara's standard wording, until you publish your own."}
            {" Each person accepts the version in force before opening documents under NDA, and again when it lapses (Governance settings) or a new version asks for it."}
            {nda.next ? ` Version ${nda.next.version} is approved and starts on ${nda.next.starts}; ${nda.next.again ? "current viewers accept it again" : "current acceptances stay valid"}.` : ""}
            {nda.pending ? " A new version is waiting for a different admin or owner (Publishing approvals, on the Resources tab)." : ""}
            {nda.versions.length > 1 ? ` Earlier versions: ${nda.versions.slice(1).map((x) => `${x.version} (${x.at})`).join(", ")}.` : ""}</div>
        </div>
        {next ? <button className="btn btn-secondary sm" disabled={!canAct} title={noRole || undefined} onClick={() => askReason(L, { title: `Withdraw the version that starts on ${next.starts}?`, label: "Reason", confirm: "Withdraw version", danger: true,
          intro: `It will not start, and version ${nda.version} stays in force. Whoever asked for it and approved it is told.`, run: async (why) => { const r = await svc.withdrawNda(next.sha256, why); return `NDA version ${r.version} withdrawn`; } })}>Withdraw scheduled version</button> : null}
        <button className="btn btn-secondary sm" disabled={!canAct || !!nda.pending} title={noRole || undefined} onClick={() => L.openModal("Ask for a new NDA version", <NdaPublishForm L={L} text={nda.text} next={nda.next?.starts} />)}>Ask for a new version</button>
      </div>
    </div>
  );
}

/** BP-035: the approver of a new NDA version reads the change against the version in force before deciding. */
const reviewNda = (a: Approval) => { const nda = g4Meta.get().trustNda; return a.kind === "trust.nda" && nda ? <NdaReview current={nda} payload={a.payload} /> : null; };

/** BP-022: the company's own privacy notice, shown beside the request form. A company admin sets it. */
function PrivacyCard() {
  const L = useLayer(); const admin = hasRole(useApp((s) => s.role), "admin");
  const url = useSyncExternalStore(g4Meta.subscribe, () => g4Meta.get().trustPrivacyUrl ?? "", () => "");
  return (
    <div className="card" style={{ boxShadow: "none", background: "var(--surface-2)", borderColor: "transparent", marginBottom: 12 }} data-testid="trust-privacy-card">
      <div className="c-body" style={{ display: "flex", alignItems: "center", gap: 10, padding: "12px 14px", flexWrap: "wrap" }}>
        <div style={{ flex: "1 1 320px" }}>
          <div style={{ fontWeight: 600 }}>Your privacy notice</div>
          <div style={{ fontSize: "var(--type-body-sm-size)", color: "var(--muted)", overflowWrap: "anywhere" }}>{url ? <>Shown beside the request form: <a href={url} target="_blank" rel="noopener noreferrer">{url}</a></> : "Not set. Visitors give a name, a company and an email address when they request documents; link your company's own privacy notice beside that form."}</div>
        </div>
        <button className="btn btn-secondary sm" disabled={!admin} title={admin ? undefined : "Only a company admin can change this link."} onClick={() => L.openModal("Privacy notice link", <PrivacyLinkForm L={L} url={url} />)}>{url ? "Change link" : "Add link"}</button>
      </div>
    </div>
  );
}

/** What visitors can see (security fix F1-02): the company publishes each section of its Trust Center or not, for the anonymous page and
 *  for customers and vendors in the workspace. Showing the live control status needs a different admin or owner; anything else, and
 *  hiding it, applies at once. The server enforces it and leaves a hidden section out of what it sends. */
function SectionsCard({ canAct, noRole, preview }: { canAct: boolean; noRole?: string | null; preview: () => void }) {
  const L = useLayer(); useData(); useSyncExternalStore(approvals.subscribe, approvals.get, approvals.get);
  const prodPending = useSyncExternalStore(g4Meta.subscribe, () => g4Meta.get().trustSectionsPending ?? null, () => null);
  const pending = API_ON ? prodPending : svc.sectionsPendingDemo();
  const flip = (k: TrustSection, on: boolean) => attempt(L, async () => {
    const r = await svc.setSection(k, on); const label = TRUST_SECTIONS.find((x) => x.key === k)!.label;
    if (r.pending) { wsLog("trust.section.requested", `${label} → shown`, "Policy"); L.toast("Showing the live control status needs approval from a different admin or owner"); bumpData(); return; }
    wsLog("trust.section.changed", `${label} → ${on ? "shown" : "hidden"}`, "Policy"); L.toast(`${label} ${on ? "shown to" : "hidden from"} visitors`); bumpData();
  });
  return (
    <section className="card" data-tour="trust-sections" aria-labelledby="trust-sections-h" style={{ marginBottom: 12 }}>
      <div className="c-head"><h2 id="trust-sections-h">What visitors can see</h2></div>
      <div className="c-body" title={noRole || undefined}>
        <p className="field help" style={{ margin: "0 0 8px" }}>Applies to the public page and to customers and vendors in the workspace. A hidden section is not sent to them at all. Documents under NDA are never named to anyone they were not shared with.</p>
        {TRUST_SECTIONS.map((s) => {
          const waiting = s.key === "controls" && !TRUST.sections.controls && !!pending;
          return <Switch key={s.key} id={`trust-sec-${s.key}`} label={s.label} hint={waiting ? "Waiting for a different admin or owner to approve (Publishing approvals)." : s.hint} checked={!!TRUST.sections[s.key]} disabled={!canAct || waiting} onChange={(on) => flip(s.key, on)} />;
        })}
        <button className="btn btn-ghost sm" style={{ marginTop: 6 }} onClick={preview}><Icon name="eye" />See the result in the preview</button>
      </div>
    </section>
  );
}
