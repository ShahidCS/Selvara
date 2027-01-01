import { useCallback, useEffect, useState } from "react";
import Head from "next/head";
import Link from "next/link";
import { Chip, Icon, StatusChip, Empty, Skeleton } from "@/components/ui";
import { ApiError, apiFetch, API_MODE } from "@/services/http";
import { canAskDocs, ndaAsked, ndaCountText, statedIdentity } from "@/lib/trustSections";
import { EMPTY_IDENTITY, IdentityFields, PrivacyNotice, type IdentityDraft } from "@/components/kit/IdentityFields";
import { LegalLinks } from "@/components/kit/LegalLinks";
import { sessionEnded } from "@/components/kit/Attachment";
import { TrustDocActions, type TrustDoc } from "@/components/kit/TrustDocActions";
import { publicTrustFile } from "@/services/files";
import { NOT_OPEN_TEXT, whyNotOpen, type NotOpen } from "@/lib/outsiderPage";
import { unlessTyped } from "@/lib/unlessTyped";

/* The public Trust Center for visitors without an account (production programme group 8b; server/trustpublic.ts). Anyone sees what the
   company publishes and opens public documents; to request the others, accept the NDA or subscribe, a visitor confirms a work email with a
   code sent to it. The server decides everything; this page shows it. Security fix F1-02: a section the company does not publish is not in
   the answer at all, and documents under NDA come only as a count until they are shared with the visitor. */
interface View {
  company: string; ref: string; chatbot: boolean; mail: boolean; /** the company's own privacy notice (BP-022) */ privacyUrl?: string; faq?: { q: string; a: string }[]; subprocessors?: { name: string; purpose: string }[]; updates?: { at: string; title: string }[];
  controls?: [string, string][]; documents?: TrustDoc[]; ndaCount?: number;
  visitor: { email: string; ndaTerms?: { version: number; text: string }; account: { company: string; nda: string; access: string[]; /** the day their documents end */ until?: string } | null; requests: { resource: string; status: string; at: string }[]; subscribed: boolean } | null;
}
const post = <T,>(path: string, body: unknown) => apiFetch<T>(path, { method: "POST", body: JSON.stringify(body) });
const msg = (e: unknown, f = "Something went wrong. Please try again.") => (e instanceof ApiError && e.status > 0 && e.status < 500 ? e.message : f);
const notOpen = (e: unknown): NotOpen => whyNotOpen(e instanceof ApiError ? e.status : 0);

export default function PublicTrustPage({ code }: { code: string }) {
  const [v, setV] = useState<View | null>(null); const [state, setState] = useState<"loading" | "ok" | NotOpen>("loading");
  const [note, setNote] = useState<{ text: string; ok: boolean } | null>(null);
  const [draft, setDraft] = useState<Draft>(NO_DRAFT); // a request being written: this tab's memory only, gone when the visitor signs out
  const base = `/trust-public/${encodeURIComponent(code)}`;
  // a page already open stays when only the connection failed
  const reload = useCallback(() => apiFetch<View>(base).then((x) => { setV(x); setState("ok"); }, (e: unknown) => { const why = notOpen(e); setState((s) => (s === "ok" && why === "retry" ? s : why)); }), [base]);
  useEffect(() => {
    if (API_MODE !== "http") return;
    let on = true;
    apiFetch<View>(base).then((x) => { if (on) { setV(x); setState("ok"); } }, (e: unknown) => { if (on) setState(notOpen(e)); });
    return () => { on = false; };
  }, [base]);
  // one-click unsubscribe from an update email (the token is in the address fragment, never sent to a server log). The token is used once, so its
  // answer is shown whenever it comes, whatever the page itself could load
  useEffect(() => {
    const tok = API_MODE === "http" ? /(?:^|[#&])unsubscribe=([A-Za-z0-9_-]{20,64})/.exec(window.location.hash)?.[1] : undefined; if (!tok) return;
    window.history.replaceState(null, "", window.location.pathname);
    post(`${base}/unsubscribe`, { token: tok }).then(() => { setNote({ text: "You are unsubscribed from Trust Center updates.", ok: true }); void reload(); }, (e) => setNote({ text: msg(e), ok: false }));
  }, [base, reload]);
  const say = (text: string, ok = true) => setNote({ text, ok });
  // the visitor's session ended (15 minutes without a request): the page says so and asks for the address again; what is typed stays
  const ended = () => { say("Your session ended. Confirm your email address again.", false); void reload(); };
  const failed = (e: unknown) => { if (sessionEnded(e)) ended(); else say(msg(e), false); };
  const act = async (fn: () => Promise<unknown>, done: string) => { try { await fn(); say(done); await reload(); } catch (e) { failed(e); } };
  if (API_MODE !== "http") return <Shell title="Trust Center"><Card title="Public Trust Center"><p style={{ margin: 0 }}>This page is part of the production build. In this demonstration, preview the public page from Trust Center in the workspace.</p><p style={{ margin: 0, display: "flex", gap: 8, flexWrap: "wrap" }}><Link className="btn btn-primary sm" href="/ws/trust">Open Trust Center in the workspace</Link><Link className="btn btn-secondary sm" href="/login">Sign in</Link></p></Card></Shell>;
  if (state === "loading") return <Shell title="Trust Center"><Skeleton /></Shell>;
  const banner = note ? <div className={`banner ${note.ok ? "info" : "warn"}`} role="status" style={{ display: "flex", gap: 8, alignItems: "center" }}><Icon name={note.ok ? "check" : "alert"} /><span style={{ flex: 1 }}>{note.text}</span><button className="btn btn-ghost sm" aria-label="Dismiss" onClick={() => setNote(null)}><Icon name="x" /></button></div> : null;
  if (state === "notnow" || state === "retry") return <Shell title="Trust Center">{banner}<Card title={NOT_OPEN_TEXT[state].title}><p style={{ margin: 0 }}>{NOT_OPEN_TEXT[state].text}</p><div><button className="btn btn-primary sm" onClick={() => { setState("loading"); void reload(); }}><Icon name="refresh" />Try again</button></div></Card></Shell>;
  if (state !== "ok" || !v) return <Shell title="Trust Center">{banner}<Card title="This Trust Center is not public">Check the address, or ask your contact at the company for their Trust Center link.</Card></Shell>;
  const asked = ndaAsked(v.visitor?.requests ?? []); const holds = !!v.documents && !!v.visitor?.account?.access.length;
  const sendRequest = async (reason: string, who: IdentityDraft) => { try { const r = await post<{ queued: boolean; why?: string }>(`${base}/requests`, { reason, ...who }); say(r.queued ? "Request sent. You get an email when it is decided." : r.why ?? "Your request was not queued.", r.queued); await reload(); return true; } catch (e) { failed(e); return false; } };
  const acceptNda = async () => { try { const r = await post<{ copied?: boolean }>(`${base}/nda`, { version: v.visitor?.ndaTerms?.version }); say(r.copied ? "NDA accepted. A copy of the terms was emailed to you." : "NDA accepted."); await reload(); } catch (e) { failed(e); } };
  return (
    <Shell title={`${v.company} Trust Center`} right={v.visitor ? <span style={{ fontSize: "var(--type-body-sm-size)", color: "var(--muted)" }}>Verified as {v.visitor.email} <button className="btn btn-ghost sm" onClick={() => { setDraft(NO_DRAFT); void act(() => post(`${base}/sign-out`, {}), "Signed out."); }}>Sign out</button></span> : null}>
      {banner}
      <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(min(340px, 100%), 1fr))", gap: 16, alignItems: "start" }}>
        <div style={{ display: "flex", flexDirection: "column", gap: 16 }}>
          {v.documents ? <Card title="Documents">
            {v.documents.map((d) => (
              <div key={d.id} style={{ display: "flex", gap: 10, alignItems: "center", padding: "8px 0", borderTop: "1px solid var(--line)", flexWrap: "wrap" }}>
                <span style={{ flex: "1 1 200px" }} className="strong">{d.name}</span>
                {d.access === "Public" ? <Chip cls="ok" icon="check">Public</Chip> : <Chip cls="neutral" icon="access">Shared with you, NDA</Chip>}
                <TrustDocActions d={d} base={publicTrustFile(code, d.id)} onEnded={ended} />
              </div>
            ))}
            {v.ndaCount ? (
              <div style={{ display: "flex", gap: 10, alignItems: "center", padding: "8px 0", borderTop: "1px solid var(--line)", flexWrap: "wrap" }} data-testid="trust-nda-count">
                <span style={{ flex: "1 1 200px" }} className="strong"><Icon name="access" /> {ndaCountText(v.ndaCount)}</span>
                <Chip cls="neutral" icon="access">On request, NDA</Chip>
                {asked ? <Chip cls="warn" icon="clock">Requested</Chip> : v.visitor ? <RequestButton draft={draft} setDraft={setDraft} place="list" onSend={sendRequest} privacyUrl={v.privacyUrl} /> : <span className="field help" style={{ margin: 0 }}>Confirm your email to request them</span>}
              </div>
            ) : null}
            {!v.documents.length && !v.ndaCount ? <Empty compact icon="evidence" title="No documents are published yet" /> : null}
          </Card> : null}
          {v.controls?.length ? <Card title="Control status">{v.controls.map(([k, s]) => <div key={k} style={{ display: "flex", justifyContent: "space-between", padding: "6px 0", borderTop: "1px solid var(--line)" }}><span>{k}</span><StatusChip s={s} /></div>)}</Card> : null}
          {v.subprocessors?.length ? <Card title="Sub-processors">{v.subprocessors.map((s) => <div key={s.name} style={{ padding: "6px 0", borderTop: "1px solid var(--line)" }}><span className="strong">{s.name}</span> <span style={{ color: "var(--muted)" }}>· {s.purpose}</span></div>)}</Card> : null}
          {v.updates?.length ? <Card title="Updates">{v.updates.map((u) => <div key={u.at + u.title} style={{ padding: "6px 0", borderTop: "1px solid var(--line)" }}><span className="num" style={{ color: "var(--muted)" }}>{u.at}</span> {u.title}</div>)}</Card> : null}
        </div>
        <div style={{ display: "flex", flexDirection: "column", gap: 16 }}>
          {v.visitor ? (
            <Card title="Your access">
              {v.visitor.account ? <>
                <p style={{ margin: 0 }}>Shared with you: {v.visitor.account.access.join(", ") || "no documents yet"}.{v.visitor.account.until ? ` Your access ends on ${v.visitor.account.until}.` : ""}</p>
                {v.visitor.account.nda === "Accepted" ? <p style={{ margin: 0, display: "flex", gap: 6, alignItems: "center" }}><Icon name="check" />You accepted the NDA.</p>
                  : <div>
                    <p style={{ margin: "0 0 8px" }}>{v.visitor.account.nda === "Again" ? "Your acceptance lapsed, or the company published a new version. Read it and accept it again to open the documents shared with you." : "Read and accept the NDA to open the documents shared with you. Your acceptance is yours only: each colleague accepts it for themselves."}</p>
                    {v.visitor.ndaTerms ? <details style={{ margin: "0 0 8px" }} data-testid="trust-nda-text"><summary>Read the NDA (version {v.visitor.ndaTerms.version})</summary>
                      <div tabIndex={0} style={{ whiteSpace: "pre-wrap", maxHeight: 280, overflow: "auto", border: "1px solid var(--line)", borderRadius: 8, padding: 12, marginTop: 8 }}>{v.visitor.ndaTerms.text}</div></details> : null}
                    <button className="btn btn-primary sm" onClick={acceptNda}>I accept the NDA{v.visitor.ndaTerms ? ` (version ${v.visitor.ndaTerms.version})` : ""}</button></div>}
                {holds ? asked ? <span><Chip cls="warn" icon="clock">Requested</Chip></span> : <RequestButton draft={draft} setDraft={setDraft} place="access" onSend={sendRequest} privacyUrl={v.privacyUrl} /> : null}
              </> : v.documents ? <p style={{ margin: 0, color: "var(--ink-2)" }}>Request documents under NDA; when the request is approved, you see their names, accept the NDA here and open them.</p> : null}
              {v.visitor.requests.length ? <p className="field help" style={{ margin: 0 }}>Your requests: {v.visitor.requests.map((r) => `${r.resource} (${r.status})`).join("; ")}</p> : null}
              {v.visitor.subscribed ? <p className="field help" style={{ margin: 0 }}>{v.documents ? "You get an email when a document is published." : "You are subscribed. Documents are not shown here at the moment, so no update emails are sent."}</p>
                : <button className="btn btn-secondary sm" style={{ alignSelf: "flex-start" }} onClick={() => act(() => post(`${base}/subscribe`, {}), "Subscribed. Each email has an unsubscribe link.")}><Icon name="bell" />Subscribe to updates</button>}
            </Card>
          ) : <Verify base={base} mail={v.mail} documents={!!v.documents} onDone={async () => { say("Email confirmed."); await reload(); }} onError={(t) => say(t, false)} />}
          {v.faq?.length ? <Card title="Frequently asked">{v.faq.map((f) => <details key={f.q} style={{ borderTop: "1px solid var(--line)", padding: "6px 0" }}><summary className="strong" style={{ cursor: "pointer" }}>{f.q}</summary><p style={{ margin: "6px 0 0", color: "var(--ink-2)" }}>{f.a}</p></details>)}</Card> : null}
          {v.chatbot ? <Ask base={base} documents={canAskDocs({ shown: !!v.documents, nda: !!v.ndaCount || holds, known: !!v.visitor, mail: v.mail })} /> : null}
        </div>
      </div>
    </Shell>
  );
}

function Shell({ title, right, children }: { title: string; right?: React.ReactNode; children: React.ReactNode }) {
  return (
    <div style={{ minHeight: "100%", background: "var(--bg)", color: "var(--ink)" }}>
      <Head><title>{title}</title></Head>
      <header style={{ background: "var(--surface)", borderBottom: "1px solid var(--line)", padding: "14px 24px", display: "flex", gap: 12, justifyContent: "space-between", alignItems: "center", flexWrap: "wrap" }}>
        <div style={{ display: "flex", alignItems: "center", gap: 10 }}><div aria-hidden="true" style={{ width: 32, height: 32, borderRadius: 8, background: "var(--accent)", color: "var(--text-inverse)", display: "flex", alignItems: "center", justifyContent: "center" }}><Icon name="shieldcheck" /></div><h1 style={{ fontSize: "var(--type-title-lg-size)", margin: 0 }}>{title}</h1></div>
        {right}
      </header>
      <main style={{ maxWidth: 1100, margin: "0 auto", padding: "24px 16px 48px", display: "flex", flexDirection: "column", gap: 16 }}>{children}<LegalLinks /></main>
    </div>
  );
}
function Card({ title, children }: { title: string; children: React.ReactNode }) {
  return <section className="card" style={{ padding: "16px 20px", gap: 8 }} aria-label={title}><h2 style={{ fontSize: "var(--type-body-lg-size)", margin: 0 }}>{title}</h2>{children}</section>;
}
/** A request for documents under NDA names none (their names are not shown before they are shared); who is asking and a reason are required. */
/** `open`: where the form is open, the list of documents or the access card. */
interface Draft { open: "" | "list" | "access"; reason: string; who: IdentityDraft }
const NO_DRAFT: Draft = { open: "", reason: "", who: EMPTY_IDENTITY };
function RequestButton({ draft, setDraft, place, onSend, privacyUrl }: { /** kept by the page, so it is still there after the address is confirmed again */ draft: Draft; setDraft: (x: Draft) => void; place: "list" | "access"; onSend: (reason: string, who: IdentityDraft) => Promise<boolean>; privacyUrl?: string }) {
  const { reason, who } = draft; const [err, setErr] = useState(""); const [busy, setBusy] = useState(false);
  if (draft.open !== place) return place === "list" ? <button className="btn btn-ghost sm" aria-label="Request documents under NDA" onClick={() => setDraft({ ...draft, open: place })}>Request</button>
    : <button className="btn btn-secondary sm" style={{ alignSelf: "flex-start" }} onClick={() => setDraft({ ...draft, open: place })}><Icon name="refresh" />Ask again to keep access</button>;
  const SHORT = "Give a reason of at least 10 characters.";
  const submit = async (e: React.FormEvent) => {
    e.preventDefault(); if (busy) return;
    const x = statedIdentity(who); if ("error" in x) { setErr(x.error); return; } if (reason.trim().length < 10) { setErr(SHORT); return; }
    setBusy(true); if (await onSend(reason, who)) setDraft(NO_DRAFT); setBusy(false);
  };
  return (
    <form noValidate style={{ display: "flex", flexDirection: "column", gap: 8, flexBasis: "100%" }} aria-label="Request documents under NDA" onSubmit={submit}>
      <IdentityFields id="rq" value={who} onChange={(x) => { setDraft({ ...draft, who: x }); setErr(""); }} err={err} errId="rq-err" />
      <div className="field"><label htmlFor="rq-nda">Why you need the documents <span style={{ color: "var(--bad-ink)" }}>*</span></label>
        <input className="input" id="rq-nda" maxLength={300} value={reason} onChange={(e) => { setDraft({ ...draft, reason: e.target.value }); setErr(""); }} aria-invalid={err === SHORT} aria-describedby={err === SHORT ? "rq-err" : undefined} /></div>
      <PrivacyNotice href={privacyUrl} />
      {err ? <p className="errmsg errmsg-inherit" id="rq-err" role="alert" style={{ margin: 0 }}><Icon name="alert" /><span>{err}</span></p> : null}
      <div style={{ display: "flex", gap: 6 }}><button type="submit" className="btn btn-primary sm" disabled={busy}>Send request</button><button type="button" className="btn btn-ghost sm" onClick={() => setDraft({ ...draft, open: "" })}>Cancel</button></div>
    </form>
  );
}
function Verify({ base, mail, documents, onDone, onError }: { base: string; mail: boolean; /** the page shows its documents, so they can be asked for */ documents: boolean; onDone: () => Promise<void>; onError: (t: string) => void }) {
  const [email, setEmail] = useState(""); const [code, setCode] = useState(""); const [to, setTo] = useState(""); const [busy, setBusy] = useState(false); const [again, setAgain] = useState(false);
  const title = documents ? "Request access" : "Confirm your email";
  if (!mail) return documents ? <Card title={title}>This Trust Center cannot verify email addresses yet, so documents on request cannot be asked for here. Ask your contact at the company.</Card> : null;
  const send = async (e?: React.FormEvent) => { e?.preventDefault(); if (busy) return; setBusy(true); setAgain(false); try { const r = await post<{ to: string }>(`${base}/code`, { email }); setTo(r.to); setEmail(email); /* the address the code went to, also when the field was changed meanwhile */ if (!e) { setCode(unlessTyped(code, "")); setAgain(true); } } catch (x) { onError(msg(x)); } setBusy(false); };
  const check = async (e: React.FormEvent) => { e.preventDefault(); if (busy) return; setBusy(true); try { await post(`${base}/verify`, { email, code }); await onDone(); } catch (x) { onError(msg(x)); setCode(unlessTyped(code, "")); } setBusy(false); };
  return (
    <Card title={title}>
      {!to ? (
        <form onSubmit={send} style={{ display: "flex", flexDirection: "column", gap: 8 }}>
          <p style={{ margin: 0, color: "var(--ink-2)" }}>Confirm your work email to {documents ? "request documents, accept the NDA or subscribe to updates" : "subscribe to updates"}. We send a one-time code.</p>
          <div className="field" style={{ margin: 0 }}><label htmlFor="tp-email">Work email</label><input className="input" id="tp-email" type="email" autoComplete="email" maxLength={254} value={email} onChange={(e) => setEmail(e.target.value)} /></div>
          <div><button type="submit" className="btn btn-primary sm" disabled={busy}>Send code</button></div>
        </form>
      ) : (
        <form onSubmit={check} style={{ display: "flex", flexDirection: "column", gap: 8 }}>
          <p style={{ margin: 0, color: "var(--ink-2)" }}>We sent a 6-digit code to {to}. It works once, for 10 minutes. If no code arrives, check your junk folder and the address you typed.</p>
          <p role="status" style={{ margin: 0 }}>{again ? "We sent a new code. Earlier codes no longer work." : ""}</p>
          <div className="field" style={{ margin: 0 }}><label htmlFor="tp-code">Code</label><input className="input num" id="tp-code" inputMode="numeric" autoComplete="one-time-code" maxLength={6} value={code} onChange={(e) => setCode(e.target.value.replace(/\D/g, ""))} /></div>
          <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}><button type="submit" className="btn btn-primary sm" disabled={busy || code.length !== 6}>Confirm</button><button type="button" className="btn btn-secondary sm" disabled={busy} onClick={() => void send()}>Send a new code</button><button type="button" className="btn btn-ghost sm" onClick={() => { setTo(""); setCode(""); setAgain(false); }}>Use another address</button></div>
        </form>
      )}
    </Card>
  );
}
function Ask({ base, documents }: { base: string; /** documents under NDA can be asked for here */ documents: boolean }) {
  const [q, setQ] = useState(""); const [a, setA] = useState<{ ans: boolean; reply: string } | null>(null); const [err, setErr] = useState("");
  const go = async (e: React.FormEvent) => { e.preventDefault(); setErr(""); try { const r = await post<{ ans: string | null; reply: string }>(`${base}/questions`, { q }); setA({ ans: !!r.ans, reply: r.reply }); } catch (x) { setErr(msg(x)); } };
  return (
    <Card title="Ask a question">
      <form onSubmit={go} style={{ display: "flex", flexDirection: "column", gap: 8 }}>
        <label className="vh" htmlFor="tp-q">Your question</label>
        <textarea className="input" id="tp-q" rows={3} maxLength={1000} value={q} onChange={(e) => setQ(e.target.value)} placeholder="For example: do you encrypt data at rest?" />
        <div><button type="submit" className="btn btn-secondary sm" disabled={!q.trim()}>Ask</button></div>
      </form>
      {err ? <p className="errmsg errmsg-inherit" role="alert" style={{ margin: 0 }}><Icon name="alert" /><span>{err}</span></p> : null}
      {a ? <div role="status" style={{ background: "var(--surface-2)", borderRadius: 10, padding: "10px 12px" }}><div className="strong" style={{ marginBottom: 4 }}>{a.ans ? "Answer from published material" : "No published answer"}</div><p style={{ margin: 0 }}>{a.reply}</p>{a.ans && documents ? <p className="field help" style={{ margin: "6px 0 0" }}>For anything binding, request the documents under NDA.</p> : null}</div> : null}
    </Card>
  );
}
