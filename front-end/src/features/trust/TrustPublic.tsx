import { useState } from "react";
import { TrustDocActions } from "@/components/kit/TrustDocActions";
import { memberFile } from "@/services/files";
import { AIPanel, Chip, FormMessage, Icon, Page, StatusChip, Table, Empty } from "@/components/ui";
import type { LayerApi } from "@/components/shell/LayerProvider";
import { DATA } from "@/lib/data";
import { getMe, wsLog } from "@/lib/audit";
import { bumpData, useData } from "@/lib/store";
import { clampText } from "@/lib/security";
import { TRUST, TRUST_SUBPROC } from "@/lib/trustData";
import { canAskDocs, ndaAsked, ndaCountText, visibleDocs } from "@/lib/trustSections";
import * as svc from "@/features/trust/services/trust";
import { NdaAcceptForm, RequestAccessForm, SubscribeForm } from "./TrustModals";
import { useSyncExternalStore } from "react";
import { API_ON } from "@/lib/rbac";
import { uiMessage } from "@/lib/grcSod";
import { unlessTyped } from "@/lib/unlessTyped";
import { g4Meta } from "@/services/ws";

const FAIL = "Something went wrong. Please try again.";
const LIVE_CTRLS: [string, string][] = [["Access control", "Pass"], ["Encryption", "Pass"], ["Availability", "Pass"], ["Vulnerability management", "In review"]];

/** Public Trust Center page (source trustPublicView, lines 3411-3426). Visitors/vendors always land here; internal roles can preview it.
 *  Security fix F1-02: only the sections the company publishes are shown (in production the server does not even send the others), and
 *  documents under NDA are counted, not named, until they are shared with the person looking. An admin's preview is what someone
 *  without access sees. */
export default function TrustPublic({ L, manage, back }: { L: LayerApi; manage: boolean; back: () => void }) {
  useData();
  const [q, setQ] = useState(""); const [qErr, setQErr] = useState("");
  const [shown, setShown] = useState<{ ans: boolean; reply: string } | null>(null);
  const pub = useSyncExternalStore(g4Meta.subscribe, () => g4Meta.get().trustPublic, () => g4Meta.get().trustPublic);
  /* production: the company's own name, control status and access from the server; the demonstration's fixed texts otherwise */
  const company = API_ON ? pub?.company || "Trust Center" : "Northwind Payments";
  const show = TRUST.sections; const faq = svc.faqEntries();
  const ctrls: [string, string][] = API_ON ? pub?.controls ?? [] : LIVE_CTRLS;
  const acct = API_ON ? pub?.account ?? null : null;
  // production: the documents the server shows this person; the demonstration: public ones, and documents under NDA only counted
  const demoDocs = visibleDocs(DATA.trust.map((t) => ({ id: String(t.id ?? t.name), name: String(t.name), access: String(t.access), file: !t.needsFile, open: t.access === "Public" })), () => false);
  const docs = API_ON ? pub?.documents ?? [] : demoDocs.listed; const ndaCount = API_ON ? pub?.ndaCount ?? 0 : demoDocs.ndaHidden;
  const updates = show.documents ? svc.publicUpdates() : []; // they name documents, so there are none while documents are hidden (the server sends none)
  const asked = ndaAsked(pub?.myRequests ?? []); const holds = API_ON && show.documents && !!acct?.access.length;
  const canAsk = canAskDocs({ shown: show.documents, nda: !!ndaCount || holds, known: true, mail: false });
  const requestNda = () => L.openModal("Request documents under NDA", <RequestAccessForm L={L} privacyUrl={pub?.privacyUrl} />);
  // GAP-062: a member who subscribed stops the in-app notices themselves
  const unsubscribe = async () => { try { await svc.unsubscribeUpdates(); L.toast("Unsubscribed from Trust Center updates"); bumpData(); } catch (e) { L.toast(uiMessage(e), false); } };
  // phase 3c: the person reads the version in force, then accepts that version
  const nda = () => { if (!API_ON || !pub?.ndaTerms) { L.toast("NDA accepted (demo)"); return; } L.openModal("Non-disclosure agreement", <NdaAcceptForm L={L} version={pub.ndaTerms.version} text={pub.ndaTerms.text} />); };

  const ask = async () => {
    const text = clampText(q, 1000);
    if (!text) { setQErr("Enter a question first."); document.getElementById("tq")?.focus(); return; }
    // source: ME.email was never set on the personas, so the domain is "anonymous"
    const em = (getMe() as { email?: string }).email;
    const dom = (em && em.split("@")[1]) || "anonymous";
    wsLog("trust.question.asked", text.slice(0, 60), "Policy");
    try {
      const { ans, reply } = await svc.askQuestion(text, dom);
      setShown({ ans: !!ans, reply });
      setQ(unlessTyped(q, "")); bumpData();
    } catch (e) { L.toast(API_ON ? uiMessage(e) : FAIL, false); }
  };

  return (
    <Page mod="trust" title={`${company} Trust Center`} sub="Security, privacy and compliance, in one place">
      <div className="scroll" style={{ overflow: "auto" }}><div style={{ maxWidth: 860, margin: "0 auto" }}>
        {/* D2-23: a pinned notice says this is a preview, with the way back */}
        {manage ? <div className="banner info" role="status" style={{ position: "sticky", top: 0, zIndex: 2, marginBottom: 14, display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
          <Icon name="eye" /><span>You are previewing what customers see.</span>
          <button type="button" className="linkbtn" onClick={back}>Back to admin</button>
        </div> : null}
        <div className="split" style={{ gridTemplateColumns: show.controls ? "1fr 1fr" : "1fr", marginBottom: 14 }}>
          <div className="card" data-tour="trust-pub-access"><div className="c-head"><h2>Your access</h2></div><div className="c-body">
            <p className="field help" style={{ margin: "0 0 10px" }}>{acct ? `Shared with you: ${acct.access.join(", ") || "no documents yet"}.${acct.until ? ` Your access ends on ${acct.until}.` : ""} Your NDA: ${acct.nda}.`
              : "You are viewing the public page. Request documents under NDA; once a request is approved, you accept the NDA yourself to open them."}</p>
            {API_ON && pub?.myRequests.length ? <p className="field help" style={{ margin: "0 0 10px" }}>Your requests: {pub.myRequests.map((r) => `${r.resource} (${r.status})`).join(", ")}</p> : null}
            <div className="btngrp">
              {acct && !acct.nda.startsWith("Accepted") ? <button className="btn btn-primary sm" onClick={nda}><Icon name="check" />{acct.nda.startsWith("Pending") ? "Read and accept the NDA" : "Accept the NDA again"}</button> : null}
              {holds && !asked ? <button className="btn btn-secondary sm" onClick={requestNda}><Icon name="refresh" />Ask again to keep access</button> : null}
              {svc.isSubscribed(pub?.subscribed)
                ? <><span className="sub"><Icon name="check" />Subscribed to updates</span><button className="btn btn-secondary sm" onClick={unsubscribe}>Unsubscribe</button></>
                : <button className="btn btn-secondary sm" onClick={() => L.openModal("Subscribe to updates", <SubscribeForm L={L} />)}><Icon name="bell" />Subscribe to updates</button>}
            </div>
          </div></div>
          {show.controls ? <div className="card" data-tour="trust-pub-controls"><div className="c-head"><h2>Live control status</h2></div><div className="c-body" style={{ padding: 0 }}>
            <Table cols={[{ t: "Category" }, { t: "Status" }]}>
              {!ctrls.length ? <tr><td colSpan={2} style={{ color: "var(--muted)" }}>No controls published yet.</td></tr> : null}
              {ctrls.map((c) => <tr key={c[0]}><td className="strong">{c[0]}</td><td><StatusChip s={c[1] === "Pass" ? "Pass" : "In review"} /></td></tr>)}
            </Table>
          </div></div> : null}
        </div>
        {show.documents ? <div className="card" data-tour="trust-pub-docs" style={{ marginBottom: 14 }}><div className="c-head"><h2>Documents</h2></div><div className="c-body" style={{ padding: 0 }}>
          <Table cols={[{ t: "Document" }, { t: "Access" }, { t: "" }]}>
            {!docs.length && !ndaCount ? <tr><td colSpan={3} style={{ color: "var(--muted)" }}>No documents published yet.</td></tr> : null}
            {docs.map((t) => (
              <tr key={t.id}>
                <td className="strong">{t.name}</td>
                <td>{t.access === "Public" ? <Chip cls="ok" icon="check">Public</Chip> : <Chip cls="neutral" icon="access">Shared with you, NDA</Chip>}</td>
                <td className="r"><TrustDocActions d={t} base={API_ON ? memberFile("trust", t.id, t.id) : undefined} /></td>
              </tr>
            ))}
            {ndaCount ? (
              <tr data-testid="trust-nda-count">
                <td className="strong"><Icon name="access" /> {ndaCountText(ndaCount)}</td>
                <td><Chip cls="neutral" icon="access">On request, NDA</Chip></td>
                <td className="r">{asked ? <Chip cls="warn" icon="clock">Requested</Chip> : <button className="btn btn-ghost sm" aria-label="Request documents under NDA" onClick={requestNda}><Icon name="access" />Request</button>}</td>
              </tr>
            ) : null}
          </Table>
        </div></div> : null}
        {show.subprocessors || show.updates ? <div className="split" style={{ gridTemplateColumns: show.subprocessors && show.updates ? "1fr 1fr" : "1fr", marginBottom: 14 }}>
          {show.subprocessors ? <div className="card"><div className="c-head"><h2>Sub-processors</h2></div><div className="c-body" style={{ padding: 0 }}>
            <Table cols={[{ t: "Provider" }, { t: "Purpose" }, { t: "Region" }]}>
              {!TRUST_SUBPROC.length ? <tr><td colSpan={3} style={{ color: "var(--muted)" }}>None listed.</td></tr> : null}
              {TRUST_SUBPROC.map((s) => <tr key={s.name}><td className="strong">{s.name}</td><td>{s.purpose}</td><td>{s.region}</td></tr>)}
            </Table>
          </div></div> : null}
          {show.updates ? <div className="card"><div className="c-head"><h2>Updates</h2></div><div className="c-body"><div className="feed">
            {!updates.length ? <Empty compact icon="bell" title="No updates yet" /> : null}
            {updates.map((u, i) => <div className="feed-item" key={i}><span className="dot" style={{ marginTop: 5, background: "var(--accent)" }}></span><div className="fi"><div className="ft">{u.title}</div><div className="fm">{u.at}</div></div></div>)}
          </div></div></div> : null}
        </div> : null}
        {show.faq ? <div className="card" style={{ marginBottom: 14 }}><div className="c-head"><h2>Frequently asked questions</h2></div><div className="c-body">
          {!faq.length ? <Empty compact icon="message" title="No answers published yet">{manage ? "Make a verified answer public from Questionnaires, Answer library." : null}</Empty> : null}
          {faq.map((f, i) => <details key={i} style={{ marginBottom: 8 }}><summary style={{ cursor: "pointer", fontWeight: 500 }}>{f.q}</summary><p className="field help" style={{ margin: "6px 0 0" }}>{f.a}</p></details>)}
        </div></div> : null}
        <div className="card" data-tour="trust-pub-ask"><div className="c-head"><h2>Ask a question</h2></div><div className="c-body">
          {TRUST.chatbot ? <p className="field help" style={{ margin: "0 0 8px" }}>Answered at once from our published FAQ. Nobody replies to questions here: for anything else, {canAsk ? "request documents under NDA or " : ""}ask your contact at the company.</p> : null}
          <div className="field"><label htmlFor="tq">Your question</label><textarea className="input" id="tq" rows={2} maxLength={1000} style={{ resize: "vertical" }} placeholder="Ask about our security posture…" value={q} onChange={(e) => { setQ(e.target.value); setQErr(""); }} aria-invalid={!!qErr} aria-describedby={qErr ? "tq-err" : undefined} />{qErr ? <FormMessage id="tq-err">{qErr}</FormMessage> : null}</div>
          <button className="btn btn-primary sm" onClick={ask}><Icon name="assistant" />{TRUST.chatbot ? "Ask the assistant" : "Ask"}</button>
          <div id="tq-ans" style={{ marginTop: 12 }} aria-live="polite">
            {shown ? (shown.ans ? (
              <AIPanel source="Trust Center assistant" meta="From published material" label="Assistant answer">
                <p style={{ margin: "6px 0 0", fontSize: "var(--type-body-sm-size)" }}>{shown.reply}</p>
                {canAsk ? <p style={{ margin: "6px 0 0", fontSize: "var(--type-body-sm-size)", color: "var(--muted)" }}>For anything binding, request documents under NDA.</p> : null}
              </AIPanel>
            ) : (
              <div className="card" style={{ boxShadow: "none", background: "var(--surface-2)" }}><div className="c-body" style={{ padding: "12px 14px" }}>
                <div style={{ fontSize: "var(--type-caption-size)", color: "var(--muted)", marginBottom: 5 }}>No published answer</div>
                <div style={{ fontSize: "var(--type-body-sm-size)" }}>{shown.reply}</div>
              </div></div>
            )) : null}
          </div>
        </div></div>
      </div></div>
    </Page>
  );
}
