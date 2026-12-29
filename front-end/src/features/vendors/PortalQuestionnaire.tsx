import { useState } from "react";
import { Chip, Icon, StatusChip, Empty, SelectList } from "@/components/ui";
import { LayerFoot } from "@/components/shell/LayerProvider";
import { apiMessage } from "@/components/kit/serverRequests";
import { useLayer } from "@/hooks/useLayer";
import { MAIL_FIRST, NO_OTHER_MEMBER, PRESET_LABEL, SHORT_QUESTIONS, answerDayChoices, answerDaysInput, presetFor, presetText } from "@/lib/vendorPolicy";
import type { WsVendorQ } from "@/services/ws";
import * as svc from "@/features/vendors/services/vendors";
import { vFind } from "@/features/vendors/lib/vendors";
import { evidenceGap } from "@/lib/vendorEvidence";
import { AttachmentActions } from "@/components/kit/Attachment";
import { memberFile } from "@/services/files";

/* Production (group 8b): the vendor assessment sent by email and answered in the standalone vendor portal, as the company sees it: answers,
   evidence viewed and downloaded through the server (WS2), a new link, and a clarification on chosen questions (only those reopen).
   Owner decision of 2026-12-06: each questionnaire carries its own copy of the questions it was sent with (its tier's preset then); one sent
   before the presets answers the short set. */
const questionsOf = (q: WsVendorQ) => (q.portal?.questions?.length ? q.portal.questions : SHORT_QUESTIONS);
const LABEL: Record<string, string> = { Y: "Yes", P: "Partially", N: "No", NA: "Not applicable" };

/** "Send questionnaire": by email to the vendor portal (when email is set up), or, where one still has the Vendor role, to a member. The answer
 *  dates offered end with the link (`linkDays`, the company's setting), as the server's rule. */
export function SendQuestionnaire({ vendorId, mail, linkDays, contacts, close }: { vendorId: string; mail: boolean; linkDays: number; contacts: { id: string; name: string }[]; close: () => void }) {
  const L = useLayer(); const [how, setHow] = useState<"email" | "member">(mail ? "email" : "member");
  const tier = String(vFind(vendorId)?.tier ?? ""); const preset = PRESET_LABEL[presetFor(tier)].toLowerCase();
  const [email, setEmail] = useState(""); const usual = answerDaysInput("", linkDays); const [due, setDue] = useState(String("days" in usual ? usual.days : linkDays)); const [contact, setContact] = useState(contacts[0]?.id ?? "");
  const [err, setErr] = useState(""); const [busy, setBusy] = useState(false);
  const go = async () => {
    if (busy) return; setBusy(true); setErr("");
    try {
      if (how === "email") { const r = await svc.sendQuestionnaireByEmail(vendorId, email.trim(), Number(due)); close(); L.toast(r.emailed ? `Questionnaire emailed to ${email.trim()}` : "Questionnaire created, but the email could not be sent. Use Send a new link."); }
      else { const r = await svc.sendQuestionnaire(vendorId, contact); if (r.ok === false) throw new Error(r.msg); close(); L.toast(`Security questionnaire sent to ${r.name}`); }
    } catch (x) { setErr(apiMessage(x, x instanceof Error && x.message ? x.message : "Could not send the questionnaire")); setBusy(false); }
  };
  return (
    <>
      <p className="field help" style={{ margin: "0 0 10px" }}>{tier ? `${tier} tier: ${presetText(tier)}.` : presetText(tier)} The questionnaire keeps these questions even if the tier changes later.</p>
      {contacts.length ? <fieldset style={{ border: 0, padding: 0, margin: "0 0 10px" }}><legend className="sectitle" style={{ marginTop: 0 }}>Send to</legend>
        <label style={{ display: "flex", gap: 8, alignItems: "flex-start", marginBottom: 6 }}><input type="radio" name="sq-how" checked={how === "email"} disabled={!mail} onChange={() => setHow("email")} />
          <span>The vendor&apos;s contact by email<span className="field help" style={{ display: "block", margin: 0 }}>{mail ? `They answer the ${preset}, with evidence, in the vendor portal after confirming their address with a code.` : "Not available: email is not set up for this platform yet."}</span></span></label>
        <label style={{ display: "flex", gap: 8, alignItems: "flex-start" }}><input type="radio" name="sq-how" checked={how === "member"} onChange={() => setHow("member")} />
          <span>A member with the Vendor role<span className="field help" style={{ display: "block", margin: 0 }}>They answer the {preset} in their own Selvara workspace.</span></span></label>
      </fieldset> : mail ? <p className="field help" style={{ margin: "0 0 10px" }}>The vendor&apos;s contact gets a link by email. They answer in the vendor portal, with evidence, after confirming their address with a code.</p> : null}
      {how === "email" ? (
        <div style={{ display: "grid", gridTemplateColumns: "2fr 1fr", gap: 10 }}>
          <div className="field"><label htmlFor="sq-email">Contact&apos;s work email</label><input className="input" id="sq-email" data-focus type="email" maxLength={254} autoComplete="off" value={email} onChange={(e) => { setEmail(e.target.value); setErr(""); }} /></div>
          <div className="field"><label htmlFor="sq-due">Due in</label><SelectList className="select" id="sq-due" value={due} onChange={(e) => setDue(e.target.value)}>{answerDayChoices(linkDays).map((x) => <option key={x} value={String(x)}>{x} days</option>)}</SelectList>
            <span className="field help">The link works for {linkDays} days.</span></div>
        </div>
      ) : contacts.length ? (
        <div className="field"><label htmlFor="sq-contact">Vendor contact</label><SelectList className="select" id="sq-contact" value={contact} onChange={(e) => setContact(e.target.value)}>{contacts.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</SelectList></div>
      ) : <Empty compact icon="alert" title="Email is not set up yet">{MAIL_FIRST}</Empty>}
      <p className="field help errmsg" role="alert" style={{ display: err ? "flex" : "none" }}><Icon name="alert" /><span>{err}</span></p>
      <LayerFoot><button className="btn btn-secondary" onClick={close}>Cancel</button><button className="btn btn-primary" disabled={busy || (how === "member" && !contacts.length)} onClick={go}>Send</button></LayerFoot>
    </>
  );
}

/** GAP-047: another contact for a questionnaire still waiting for answers. By email: a new work address gets a new link and the earlier link
 *  stops working, and so does the access of the colleagues the earlier contact added; to a member: another member with the Vendor role. The way
 *  it was sent stays. */
export function ChangeContact({ q, mail, contacts, close }: { q: WsVendorQ; mail: boolean; contacts: { id: string; name: string }[]; close: () => void }) {
  const L = useLayer(); const others = contacts.filter((c) => c.id !== q.contactId);
  const [email, setEmail] = useState(""); const [contact, setContact] = useState(others[0]?.id ?? ""); const [err, setErr] = useState(""); const [busy, setBusy] = useState(false);
  const go = async () => {
    if (busy) return; setBusy(true); setErr("");
    try {
      const r = await svc.changeVendorQuestionnaireContact(q.id, q.portal ? { email: email.trim() } : { contactId: contact }); close();
      L.toast(q.portal ? (r.emailed ? `${r.contact} was emailed a new link; the earlier link no longer works` : "Contact changed, but the email could not be sent. Use Send a new link.") : `${r.contact} is now the contact`);
    } catch (x) { setErr(apiMessage(x, "Could not change the contact")); setBusy(false); }
  };
  return (
    <>
      <p style={{ margin: "0 0 10px" }}><strong>{q.id}</strong> for {q.vendor} is waiting for answers from {q.contact}.</p>
      {q.portal ? (
        <div className="field"><label htmlFor="cc-email">New contact&apos;s work email</label><input className="input" id="cc-email" data-focus type="email" maxLength={254} autoComplete="off" value={email} onChange={(e) => { setEmail(e.target.value); setErr(""); }} />
          <span className="field help">They get a new link and confirm their address with a code. The earlier link stops working, and the earlier contact is told by email, without the new contact&apos;s address. The answers saved so far stay.</span>
          <span className="field help">{q.portal.colleagues ? `${q.portal.colleagues === 1 ? "The colleague" : `The ${q.portal.colleagues} colleagues`} the earlier contact added ${q.portal.colleagues === 1 ? "loses" : "lose"} access too.` : "Any colleague the earlier contact added loses access too."} The new contact can add colleagues again.</span></div>
      ) : others.length ? (
        <div className="field"><label htmlFor="cc-contact">New contact</label><SelectList className="select" id="cc-contact" value={contact} onChange={(e) => setContact(e.target.value)}>{others.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</SelectList>
          <span className="field help">The earlier contact no longer sees the questionnaire.</span></div>
      ) : <Empty compact icon="team" title="No other member to choose">{NO_OTHER_MEMBER(mail)}</Empty>}
      <p className="field help errmsg" role="alert" style={{ display: err ? "flex" : "none" }}><Icon name="alert" /><span>{err}</span></p>
      <LayerFoot><button className="btn btn-secondary" onClick={close}>Cancel</button><button className="btn btn-primary" disabled={busy || (!q.portal && !others.length)} onClick={go}>Change contact</button></LayerFoot>
    </>
  );
}

/** A portal questionnaire's answers, evidence and actions on the vendor's page. */
export function PortalAnswers({ q, can, canAssess }: { q: WsVendorQ; can: boolean; canAssess: boolean }) {
  const L = useLayer(); const p = q.portal!; const QS = questionsOf(q); const bare = QS.filter((x) => p.items[x.id]?.noFile).length;
  const relink = async () => { try { await svc.portalRelink(q.id); L.toast(`A new link was emailed to ${p.email}`); } catch (x) { L.toast(apiMessage(x, "Could not send a new link"), false); } };
  return (
    <div style={{ marginTop: 8, display: "flex", flexDirection: "column", gap: 8 }}>
      <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center", fontSize: "var(--type-body-sm-size)", color: "var(--muted)" }}>
        <span>Vendor portal, due {p.due}{p.version ? `, version ${p.version}` : ""}; {PRESET_LABEL[p.preset ?? "short"]}.</span>
        {q.status === "Sent" || q.status === "Reopened" ? (p.linkLive ? <Chip cls="info" icon="clock">Link active</Chip> : <Chip cls="bad" icon="alert">Link ended</Chip>) : null}
        {(q.status === "Sent" || q.status === "Reopened") && p.colleagues ? <span>{p.colleagues} colleague{p.colleagues === 1 ? "" : "s"} of the contact helping.</span> : null}
        {(q.status === "Sent" || q.status === "Reopened") && canAssess ? <button className="btn btn-ghost sm" onClick={relink}><Icon name="ext" />Send a new link</button> : null}
        {q.status === "Submitted" && can ? <button className="btn btn-ghost sm" onClick={() => L.openModal("Ask for clarification", (close) => <Clarify q={q} close={close} />)}><Icon name="refresh" />Ask for clarification</button> : null}
      </div>
      {(q.status === "Sent" || q.status === "Cancelled") && !p.version ? <p className="field help" style={{ margin: 0 }}>{q.status === "Cancelled" ? "Cancelled before the vendor submitted any answers." : `Waiting for the answers: ${QS.length - p.readiness.unanswered} of ${QS.length} answered so far.`}</p> : (
        <>{bare ? <p className="field help" style={{ margin: 0 }}>{bare} answer{bare === 1 ? " says" : "s say"} Yes without the evidence attached, because files could not be accepted when it was sent. Ask for a clarification to get the file once files are accepted.</p> : null}
        <div className="tbl-wrap"><table className="tbl"><thead><tr><th scope="col">Question</th><th scope="col">Answer</th><th scope="col">Evidence</th></tr></thead><tbody>
          {QS.map((x) => { const it = p.items[x.id]; return (
            <tr key={x.id}>
              <td style={{ fontSize: "var(--type-body-sm-size)" }}><span className="strong">{x.id}</span> {x.text}{x.critical ? " (required)" : ""}{p.clarify.includes(x.id) ? <> <Chip cls="warn" icon="clock">Reopened</Chip></> : null}</td>
              <td style={{ fontSize: "var(--type-body-sm-size)" }}>{it?.answer ? <><StatusChip s={it.answer === "Y" ? "Pass" : it.answer === "N" ? "Fail" : it.answer === "P" ? "Partially met" : "Not applicable"} /> <span className="vh">{LABEL[it.answer]}</span>{it.comment ? <div style={{ marginTop: 4 }}>{it.comment}</div> : null}</> : "—"}</td>
              <td>{it?.file ? <><span className="strong" style={{ overflowWrap: "anywhere" }}>{it.file.name}</span><br /><AttachmentActions file={{ name: it.file.name, base: memberFile("vendor-q", q.id, x.id), can: it.file.can }} /></> : x.critical && it?.answer === "Y" && !it.noFile ? <Chip cls="warn" icon="alert">Missing</Chip> : it?.noFile ? null : "—"}{it?.noFile ? <> <Chip cls="warn" icon="alert">{evidenceGap(!!it.file)}</Chip></> : null}</td>
            </tr>); })}
        </tbody></table></div></>
      )}
    </div>
  );
}

function Clarify({ q, close }: { q: WsVendorQ; close: () => void }) {
  const L = useLayer(); const [ids, setIds] = useState<string[]>([]); const [note, setNote] = useState(""); const [err, setErr] = useState(""); const [busy, setBusy] = useState(false); const QS = questionsOf(q);
  const go = async () => {
    if (busy) return; if (!ids.length) { setErr("Choose the questions that need a clarification."); return; }
    setBusy(true);
    try { const r = await svc.reopenVendorQuestionnaire(q.id, note, ids); close(); L.toast(r.emailed ? `Clarification asked; ${q.portal!.email} was emailed a new link` : "Clarification asked, but the email could not be sent. Use Send a new link."); }
    catch (x) { setErr(apiMessage(x, "Could not ask for clarification")); setBusy(false); }
  };
  return (
    <>
      <p style={{ margin: "0 0 10px" }}><strong>{q.vendor}</strong> submitted their answers{q.portal?.version ? ` (version ${q.portal.version})` : ""}.</p>
      <fieldset style={{ border: 0, padding: 0, margin: 0 }}><legend className="sectitle" style={{ marginTop: 0 }}>Questions to reopen</legend>
        {QS.map((x) => <label key={x.id} style={{ display: "flex", gap: 8, alignItems: "flex-start", fontSize: "var(--type-body-sm-size)", marginBottom: 4 }}><input type="checkbox" checked={ids.includes(x.id)} onChange={(e) => { setIds(e.target.checked ? [...ids, x.id] : ids.filter((y) => y !== x.id)); setErr(""); }} /><span><b>{x.id}</b> {x.text}</span></label>)}
      </fieldset>
      <div className="field"><label htmlFor="cl-note">What needs clarifying (at least 10 characters)</label><textarea className="input" id="cl-note" rows={3} maxLength={500} value={note} onChange={(e) => { setNote(e.target.value); setErr(""); }} /></div>
      <p className="field help">The vendor can change only these answers; each needs a new comment, and a &quot;Yes&quot; new evidence (a comment stands in while your company cannot accept files). Their answers become a new version.</p>
      <p className="field help errmsg" role="alert" style={{ display: err ? "flex" : "none" }}><Icon name="alert" /><span>{err}</span></p>
      <LayerFoot><button className="btn btn-secondary" onClick={close}>Cancel</button><button className="btn btn-primary" disabled={busy} onClick={go}>Reopen and email</button></LayerFoot>
    </>
  );
}
