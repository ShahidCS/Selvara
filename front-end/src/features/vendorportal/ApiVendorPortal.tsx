import { useCallback, useEffect, useRef, useState } from "react";
import { AttachmentActions } from "@/components/kit/Attachment";
import { vendorPortalFile } from "@/services/files";
import { LegalLinks } from "@/components/kit/LegalLinks";
import { Icon, Stepper } from "@/components/ui";
import { ApiError, apiFetch, API_BASE } from "@/services/http";
import VerifyEmail, { type StepOutcome } from "./VerifyEmail";
import OtpStep from "./OtpStep";
import MfaStep, { RecoveryCodesStep } from "./MfaStep";
import * as svc from "@/features/vendorportal/services/vendorPortal";
import { SecurityPanel, Toast, type VpToast, type VpTone } from "./parts";
import { UploadHint, uploadAccept, uploadProblem } from "@/components/kit/UploadHint";
import { UPLOAD_MAX_BYTES } from "@/lib/uploadPolicy";
import { PRESET_LABEL, type VendorPreset } from "@/lib/vendorPolicy";

/* The standalone vendor assessment portal in production (programme group 8b): the vendor contact opens the link from their email, confirms
   the invited address, enters the code emailed to it, gives the code of their authenticator app (added at the first sign-in, GAP-055), and
   answers in a short session of their own (server/vendorportal.ts). Everything is
   checked and kept on the server; this page only shows it. The link's token is read from the address fragment (never sent to a server log)
   and removed from the address bar at once. */
type Answer = "" | "Y" | "P" | "N" | "NA";
interface Question { domain: string; id: string; text: string; critical: boolean; evidence: string }
interface Item { answer: Answer; comment: string; file: { name: string } | null }
interface Portal { id: string; customer: string; vendor: string; due: string; status: "Sent" | "Submitted" | "Reopened"; version: number; clarify: string[]; clarifyNote: string; questions: Question[]; /** the preset it was sent with (owner decision of 2026-12-06) */ preset?: VendorPreset; items: Record<string, Item>; readiness: { unanswered: number; noEvidence: number; clar: number; ready: boolean }; /** WS5: the company's upload limit (bytes), sent with the questionnaire */ uploadMax?: number;
  /** phase 3c: the invited contact (submits, adds colleagues) or a colleague helping; the colleagues helping now (lead only) */ lead?: boolean; collaborators?: { email: string; addedAt: number }[] }
type Step = "loading" | "verify" | "otp" | "mfa" | "codes" | "portal" | "done" | "dead" | "nomail";
const ANSWERS: [Answer, string][] = [["Y", "Yes"], ["P", "Partially"], ["N", "No"], ["NA", "Not applicable"]];
const STAGES = [{ key: "verify", label: "Confirm email" }, { key: "otp", label: "Enter code" }, { key: "mfa", label: "Authenticator app" }, { key: "portal", label: "Questionnaire" }, { key: "done", label: "Submitted" }];
const AT: Partial<Record<Step, number>> = { verify: 0, otp: 1, mfa: 2, codes: 2, portal: 3, done: STAGES.length }; // submitted: every stage reads Done
const CONTROLS = [
  "A random link token, valid 30 days; a new link from your contact replaces it",
  "The email must match the invited contact; three other addresses end the link",
  "Personal and temporary email domains are refused",
  "A 6-digit code by email: once, for 10 minutes, 5 tries",
  "Then an authenticator app (added at your first sign-in) or a single-use recovery code; 5 wrong codes end the session",
  "You see only this questionnaire; every request is checked on the server",
  "Files: documents, spreadsheets, presentations and emails (no pictures), within your customer's size limit (at most 4 MB); type and content checked, scanned for malware when your customer has a scanner set up, stored privately",
  "Comments are plain text, up to 2,000 characters",
  "Session cookie HttpOnly, Secure, SameSite=Strict; 15 minutes idle, 8 hours at most",
  "Colleagues you add (same email domain, at most 5) sign in the same way, never submit, and lose access when you submit",
  "Sign-in, uploads and submissions are recorded in your customer's audit log",
];
const post = <T,>(path: string, body: unknown) => apiFetch<T>(path, { method: "POST", body: JSON.stringify(body) });
const msg = (e: unknown, f: string) => (e instanceof ApiError && e.status > 0 && e.status < 500 ? e.message : f);

export default function ApiVendorPortal() {
  const [step, setStepS] = useState<Step>("loading"); const [toast, setToastS] = useState<VpToast | null>(null);
  const setToast = useCallback((m: string, tone: VpTone = "info") => setToastS(m ? { msg: m, tone } : null), []);
  /** A new step starts clean: the message from the step before is dropped unless this move brings its own (set after the move). */
  const setStep = useCallback((s: Step) => { setStepS(s); setToastS(null); }, []);
  // the link's token, from the address fragment (read once; removed from the address bar below)
  const [token] = useState(() => (typeof window === "undefined" ? "" : /(?:^|[#&])t=([A-Za-z0-9_-]{20,100})/.exec(window.location.hash)?.[1] ?? "")); const [email, setEmail] = useState(""); const [masked, setMasked] = useState("");
  const [info, setInfo] = useState<{ customer: string; vendor: string; due: string } | null>(null);
  const [p, setP] = useState<Portal | null>(null); const [busy, setBusy] = useState(false);
  const [mfa, setMfa] = useState<{ mode: svc.SecondStep; setup: { secret: string; uri: string } | null }>({ mode: "challenge", setup: null }); const [codes, setCodes] = useState<string[]>([]);
  const loadPortal = useCallback(async () => { const x = await apiFetch<Portal>("/vendor-portal/questionnaire"); setP(x); setInfo({ customer: x.customer, vendor: x.vendor, due: x.due }); setStep(x.status === "Submitted" ? "done" : "portal"); }, [setStep]);
  useEffect(() => {
    if (token) window.history.replaceState(null, "", window.location.pathname);
    // a session from earlier (a reload) opens the questionnaire; otherwise the link starts the sign-in
    let on = true;
    apiFetch<Portal>("/vendor-portal/questionnaire").then((x) => { if (on) { setP(x); setInfo({ customer: x.customer, vendor: x.vendor, due: x.due }); setStep(x.status === "Submitted" ? "done" : "portal"); } },
      () => (token ? post<{ customer: string; vendor: string; due: string; mail: boolean }>("/vendor-portal/open", { token }) : Promise.reject(new Error("no link")))
        .then((o) => { if (on) { setInfo(o); setStep(o.mail ? "verify" : "nomail"); } }, () => { if (on) setStep("dead"); }));
    return () => { on = false; };
  }, [token, setStep]);
  const onEmail = async (e: string): Promise<StepOutcome> => {
    try { const r = await post<{ to: string }>("/vendor-portal/verify-email", { token, email: e }); setEmail(e.trim().toLowerCase()); setMasked(r.to); setStep("otp"); return { kind: "ok" }; }
    catch (x) { if (x instanceof ApiError && x.status === 404) { setStep("dead"); return { kind: "dead" }; } return { kind: "error", message: msg(x, "Something went wrong. Try again.") }; }
  };
  const onCode = async (c: string): Promise<StepOutcome> => {
    try {
      // GAP-055: the emailed code opens nothing yet; the authenticator app comes next (added now when the contact has none)
      const r = await post<{ mfa?: svc.SecondStep }>("/vendor-portal/verify-code", { token, email, code: c });
      setMfa({ mode: r.mfa === "challenge" ? "challenge" : "enroll", setup: r.mfa === "challenge" ? null : await svc.mfaEnroll() }); setStep("mfa"); return { kind: "ok" };
    }
    catch (x) { if (x instanceof ApiError && x.status === 404) { setStep("dead"); return { kind: "dead" }; } return { kind: "error", message: msg(x, "That code did not work.") }; }
  };
  /** The second step on the server: a refusal comes back as a message; 401 means the session ended (five wrong codes). */
  const second = async (c: string, recovery: boolean): Promise<svc.MfaResult> => {
    try { return await (mfa.mode === "enroll" ? svc.mfaConfirm(c) : svc.mfaVerify(c, recovery)); }
    catch (x) { return { ok: false, error: msg(x, "That code did not work."), ended: x instanceof ApiError && x.status === 401 }; }
  };
  const afterSecond = async (r: { recoveryCodes?: string[]; recoveryLeft?: number }) => {
    if (r.recoveryCodes?.length) { setCodes(r.recoveryCodes); setStep("codes"); return; }
    await loadPortal(); setToast(r.recoveryLeft !== undefined ? `Signed in with a recovery code. ${r.recoveryLeft} left.` : "Signed in. Your answers are saved as you go.", "ok");
  };
  const signOut = useCallback(async (why: string) => { try { await post("/vendor-portal/sign-out", {}); } catch { /* the session ends by itself */ } setP(null); setStep(token ? "verify" : "dead"); setToast(why, "info"); }, [token, setStep, setToast]);
  const authed = step === "portal" || step === "done";
  useEffect(() => {
    if (!authed) return;
    let t = 0; const arm = () => { window.clearTimeout(t); t = window.setTimeout(() => signOut("Session ended after 15 minutes idle. Your answers were saved."), 15 * 60_000); };
    const evs = ["keydown", "pointerdown", "touchstart", "scroll"]; arm(); evs.forEach((e) => window.addEventListener(e, arm, { passive: true, capture: true }));
    return () => { window.clearTimeout(t); evs.forEach((e) => window.removeEventListener(e, arm, { capture: true })); };
  }, [authed, signOut]);
  const submit = async () => {
    if (busy) return; setBusy(true);
    try { const x = await post<Portal>("/vendor-portal/submit", {}); setP(x); setStep("done"); setToast(x.version > 1 ? `Clarification sent as version ${x.version}.` : "Thank you. Your answers were submitted.", "ok"); }
    catch (e) { setToast(msg(e, "Could not submit. Try again."), "bad"); }
    setBusy(false);
  };
  return (
    <div style={{ minHeight: "100%", background: "var(--bg)", color: "var(--ink)" }}>
      <header style={{ background: "var(--surface)", borderBottom: "1px solid var(--line)", padding: "14px 24px", display: "flex", flexWrap: "wrap", gap: 12, justifyContent: "space-between", alignItems: "center" }}>
        <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
          <div aria-hidden="true" style={{ width: 32, height: 32, borderRadius: 8, background: "var(--accent)", color: "var(--text-inverse)", display: "flex", alignItems: "center", justifyContent: "center" }}><Icon name="shieldcheck" /></div>
          <div><div style={{ fontWeight: 600 }}>Vendor assessment portal</div><div style={{ fontSize: "var(--type-caption-size)", color: "var(--muted)" }}>Selvara{info ? ` · requested by ${info.customer} for ${info.vendor}` : ""}</div></div>
        </div>
        {authed ? (
          <div style={{ display: "flex", gap: 10, alignItems: "center", fontSize: "var(--type-body-sm-size)", flexWrap: "wrap" }}>
            <span style={{ color: "var(--muted)" }}>Signed in{masked ? ` as ${masked}` : ""} · ends after 15 minutes idle</span>
            <button type="button" className="btn btn-secondary sm" onClick={() => signOut("Signed out. Your answers were saved.")}>Sign out</button>
          </div>
        ) : null}
      </header>
      <div style={{ padding: "28px 16px 48px", display: "flex", justifyContent: "center" }}>
        <div style={{ width: "100%", maxWidth: 1240, display: "flex", flexWrap: "wrap", gap: 20, alignItems: "flex-start" }}>
          <main style={{ flex: "999 1 640px", minWidth: 0, display: "flex", flexDirection: "column", gap: 16 }}>
            {step in AT ? <Stepper label="Progress through the assessment" steps={STAGES} current={AT[step] ?? 0} futureLabel="Next" /> : null}
            {toast ? <Toast msg={toast.msg} tone={toast.tone} onClose={() => setToastS(null)} /> : null}
            {step === "loading" ? <p style={{ color: "var(--muted)" }}>Opening…</p> : null}
            {step === "verify" ? <VerifyEmail onVerify={onEmail} /> : null}
            {step === "otp" ? <OtpStep masked={masked} onVerify={onCode} /> : null}
            {step === "mfa" ? <MfaStep mode={mfa.mode} setup={mfa.setup} account={email} submit={second} onDone={(r) => { void afterSecond(r); }} onEnded={(why) => { setStep(token ? "verify" : "dead"); setToast(why, "bad"); }} /> : null}
            {step === "codes" ? <RecoveryCodesStep codes={codes} onContinue={() => { setCodes([]); loadPortal().then(() => setToast("Authenticator app added. Your answers are saved as you go.", "ok"), () => setStep("dead")); }} /> : null}
            {step === "nomail" ? <Notice title="This portal is not open yet">Your customer has not set up email yet, so the portal cannot send you a code. Ask your contact there to send the questionnaire again later.</Notice> : null}
            {step === "dead" ? <Notice title="This link does not work">It may have expired, been replaced by a newer one, or been used with another address too often. Ask your contact at the company to send a new link. If you were signed in, open the link from your latest email again.</Notice> : null}
            {step === "portal" && p && p.lead !== false ? <Collaborators p={p} setP={setP} onToast={setToast} /> : null}
            {step === "portal" && p ? <Answers p={p} setP={setP} onSubmit={submit} busy={busy} onToast={setToast} /> : null}
            {step === "done" && p ? <Notice title={p.version > 1 ? `Clarification received (version ${p.version})` : "Thank you, your answers were submitted"}>Reference {p.id}. {p.customer} reviews them and may ask for a clarification on some answers, by email. Your answers can no longer be changed unless they do.</Notice> : null}
          </main>
          <aside aria-label="Access and security" style={{ flex: "1 1 300px", minWidth: 0, display: "flex", flexDirection: "column", gap: 14 }}>
            <div className="card" style={{ padding: "16px 18px", gap: 8 }}>
              <div style={{ fontWeight: 600 }}>What you can see</div>
              <div style={{ fontSize: "var(--type-body-sm-size)", color: "var(--ink-2)" }}>Only this questionnaire and the files you add. You cannot see {info?.customer ?? "your customer"}&apos;s data, other vendors or your risk rating.</div>
            </div>
            <SecurityPanel controls={CONTROLS} />
            <LegalLinks />
          </aside>
        </div>
      </div>
    </div>
  );
}

function Notice({ title, children }: { title: string; children: React.ReactNode }) {
  return <section className="card" style={{ padding: "20px 22px", gap: 8 }}><h2 style={{ fontSize: "var(--type-title-lg-size)", margin: 0 }}>{title}</h2><p style={{ margin: 0, color: "var(--ink-2)", lineHeight: "var(--type-body-md-lh)" }}>{children}</p></section>;
}

/** Phase 3c: the invited contact adds colleagues at the same email domain to help answer (at most 5); each gets their own link by email. */
function Collaborators({ p, setP, onToast }: { p: Portal; setP: (x: Portal) => void; onToast: (m: string, tone?: VpTone) => void }) {
  const [email, setEmail] = useState(""); const [busy, setBusy] = useState(false); const list = p.collaborators ?? [];
  const add = async (e: React.FormEvent) => {
    e.preventDefault(); if (busy || !email.trim()) return; setBusy(true);
    try { const x = await post<Portal & { sent: boolean }>("/vendor-portal/collaborators", { email }); setP(x); setEmail(""); onToast(x.sent ? "Colleague added. They get a link by email." : "Colleague added, but the email did not go out. Try removing and adding them again.", x.sent ? "ok" : "bad"); }
    catch (x) { onToast(msg(x, "Could not add this colleague."), "bad"); }
    setBusy(false);
  };
  const remove = async (em: string) => { try { setP(await post<Portal>("/vendor-portal/collaborators/remove", { email: em })); onToast("Colleague removed. Their link no longer works.", "ok"); } catch (x) { onToast(msg(x, "Could not remove this colleague."), "bad"); } };
  return (
    <section className="card" style={{ padding: "16px 20px", gap: 10 }} aria-labelledby="vp-collab">
      <h2 id="vp-collab" style={{ fontSize: "var(--type-title-lg-size)", margin: 0 }}>Colleagues helping</h2>
      <p style={{ margin: 0, color: "var(--ink-2)", fontSize: "var(--type-body-sm-size)" }}>Add up to 5 colleagues with an address at your company. They can save answers and add evidence; only you submit, and their access ends when you do.</p>
      {list.length ? <ul style={{ margin: 0, paddingLeft: 18 }}>{list.map((c) => <li key={c.email} style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}><span>{c.email}</span><button type="button" className="btn btn-ghost sm" onClick={() => remove(c.email)} aria-label={`Remove ${c.email}`}>Remove</button></li>)}</ul>
        : <p style={{ margin: 0, color: "var(--muted)", fontSize: "var(--type-body-sm-size)" }}>Nobody added yet.</p>}
      <form onSubmit={add} style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
        <label className="vh" htmlFor="vp-collab-email">Colleague&apos;s work email</label>
        <input className="input" id="vp-collab-email" type="email" maxLength={254} placeholder="colleague@your-company.example" value={email} onChange={(e) => setEmail(e.target.value)} style={{ flex: "1 1 240px" }} />
        <button type="submit" className="btn btn-secondary sm" disabled={busy || !email.trim() || list.length >= 5}><Icon name="plus" />Add colleague</button>
      </form>
    </section>
  );
}

function Answers({ p, setP, onSubmit, busy, onToast }: { p: Portal; setP: (x: Portal) => void; onSubmit: () => void; busy: boolean; onToast: (m: string, tone?: VpTone) => void }) {
  const editable = p.status === "Reopened" ? p.clarify : p.questions.map((q) => q.id);
  const [limit] = useState(() => p.uploadMax || UPLOAD_MAX_BYTES);
  const [items, setItems] = useState(p.items); const timer = useRef(0); const [saving, setSaving] = useState<"" | "saving" | "saved">("");
  const save = (next: Record<string, Item>) => {
    setItems(next); setSaving("saving"); window.clearTimeout(timer.current);
    timer.current = window.setTimeout(async () => {
      try { const x = await post<Portal>("/vendor-portal/draft", { items: Object.fromEntries(editable.map((id) => [id, { answer: next[id].answer, comment: next[id].comment }])) }); setP(x); setSaving("saved"); }
      catch (e) { setSaving(""); onToast(msg(e, "Your last change was not saved. Check your connection."), "bad"); }
    }, 700);
  };
  useEffect(() => () => window.clearTimeout(timer.current), []);
  const upload = async (id: string, f: File | undefined) => {
    if (!f) return;
    const bad = uploadProblem(f, "vendor-portal", limit); if (bad) { onToast(`${f.name}: ${bad}`, "bad"); return; }
    try {
      const res = await fetch(`${API_BASE}/vendor-portal/files/${encodeURIComponent(id)}?name=${encodeURIComponent(f.name)}`, { method: "POST", credentials: "same-origin", headers: { "content-type": "application/octet-stream" }, body: f });
      const j = await res.json().catch(() => ({})); if (!res.ok) { onToast(j.error || "The file could not be added.", "bad"); return; }
      setP(j as Portal); setItems((cur) => ({ ...cur, [id]: { ...cur[id], file: (j as Portal).items[id].file } })); onToast(`${f.name} added.`, "ok");
    } catch { onToast("The file could not be added. Check your connection.", "bad"); }
  };
  const r = p.readiness; const domains = [...new Set(p.questions.map((q) => q.domain))];
  const note = r.unanswered ? `${r.unanswered} question${r.unanswered === 1 ? " still needs" : "s still need"} an answer.` : r.noEvidence ? (r.noEvidence === 1 ? '1 "Yes" answer on a required item still needs evidence.' : `${r.noEvidence} "Yes" answers on required items still need evidence.`) : r.clar ? 'Add a new clarification for each reopened answer, and new evidence for any "Yes".' : "Ready to submit. You cannot change your answers afterwards.";
  return (
    <>
      <section className="card" style={{ padding: "18px 20px", gap: 6 }}>
        <h2 style={{ fontSize: "var(--type-title-lg-size)", margin: 0 }}>{p.status === "Reopened" ? "Clarification requested" : "Security questionnaire"}</h2>
        <p style={{ margin: 0, color: "var(--ink-2)" }}>{p.customer} asks {p.vendor} to answer the {PRESET_LABEL[p.preset ?? "short"].toLowerCase()}{p.due ? ` by ${p.due}` : ""}. Required items are marked; a &ldquo;Yes&rdquo; on them needs evidence. Answers are saved as you go{saving === "saving" ? " (saving…)" : saving === "saved" ? " (saved)" : ""}.</p>
        <UploadHint surface="vendor-portal" maxBytes={limit} id="vp-upload-hint" note="Evidence files are checked before they are stored." />
        {p.status === "Reopened" ? <div className="banner warn" role="status" style={{ marginTop: 6 }}><b>Note from {p.customer}:</b> {p.clarifyNote} Only the {p.clarify.length} questions marked below can change.</div> : null}
      </section>
      {domains.map((dom) => (
        <section key={dom} className="card" style={{ padding: "16px 20px", gap: 12 }} aria-labelledby={`dom-${dom}`}>
          <h3 id={`dom-${dom}`} style={{ margin: 0, fontSize: "var(--type-body-lg-size)" }}>{dom}</h3>
          {p.questions.filter((q) => q.domain === dom).map((q) => {
            const it = items[q.id]; const can = editable.includes(q.id);
            return (
              <fieldset key={q.id} disabled={!can} style={{ border: "1px solid var(--line)", borderRadius: 10, padding: "12px 14px", margin: 0, opacity: can ? 1 : 0.7 }}>
                <legend style={{ fontWeight: 600, fontSize: "var(--type-label-md-size)", padding: "0 4px" }}>{q.id}. {q.text}{q.critical ? " (required)" : ""}{p.status === "Reopened" && can ? " · reopened" : ""}</legend>
                <div role="radiogroup" aria-label={`Answer to ${q.id}`} style={{ display: "flex", gap: 14, flexWrap: "wrap", margin: "6px 0 8px" }}>
                  {ANSWERS.map(([v, l]) => <label key={v} style={{ display: "flex", gap: 6, alignItems: "center", fontSize: "var(--type-body-sm-size)" }}><input type="radio" name={`a-${q.id}`} checked={it.answer === v} onChange={() => save({ ...items, [q.id]: { ...it, answer: v } })} />{l}</label>)}
                </div>
                <label className="vh" htmlFor={`c-${q.id}`}>Comment on {q.id}</label>
                <textarea className="input" id={`c-${q.id}`} rows={2} maxLength={2000} placeholder="Comment (optional)" value={it.comment} onChange={(e) => save({ ...items, [q.id]: { ...it, comment: e.target.value } })} />
                <div style={{ display: "flex", gap: 10, alignItems: "center", flexWrap: "wrap", marginTop: 8, fontSize: "var(--type-body-sm-size)" }}>
                  <span style={{ color: "var(--muted)" }}>Evidence: {q.evidence}</span>
                  {it.file ? <><span className="chip ok"><Icon name="check" />{it.file.name}</span><AttachmentActions compact file={{ name: it.file.name, base: vendorPortalFile(q.id) }} /></> : q.critical && it.answer === "Y" ? <span className="chip warn"><Icon name="alert" />Evidence needed</span> : null}
                  {can ? <label className="btn btn-ghost sm" style={{ cursor: "pointer" }}><Icon name="plus" />{it.file ? "Replace file" : "Add file"}<input type="file" className="vh" {...uploadAccept("vendor-portal")} aria-label={`Evidence for ${q.id}`} aria-describedby="vp-upload-hint" onChange={(e) => { upload(q.id, e.target.files?.[0]); e.target.value = ""; }} /></label> : null}
                </div>
              </fieldset>
            );
          })}
        </section>
      ))}
      <section className="card" style={{ padding: "16px 20px", gap: 10, position: "sticky", bottom: 12 }}>
        <p role="status" style={{ margin: 0, display: "flex", gap: 8, alignItems: "center", color: r.ready ? "var(--ok-ink)" : "var(--ink-2)" }}><Icon name={r.ready ? "check" : "alert"} />{note}</p>
        {p.lead === false ? <p style={{ margin: 0, color: "var(--ink-2)" }}>You are helping a colleague. They submit the answers; your access ends then.</p>
          : <div><button type="button" className="btn btn-primary" disabled={busy || saving === "saving" || !r.ready} onClick={onSubmit}>{p.status === "Reopened" ? "Send clarification" : `Submit to ${p.customer}`}</button></div>}
      </section>
    </>
  );
}
