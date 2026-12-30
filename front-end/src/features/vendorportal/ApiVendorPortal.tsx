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
import { AnswerConflict } from "@/components/kit/AnswerConflict";
import { afterSave, chooseAnswer, conflictIds, newerItems, revOf, shownValue, someIds, unsaved, withEdit, type Edits } from "@/lib/answerRevisions";
import { formatInstantDay } from "@/lib/format";
import { browserZone } from "@/lib/timeZone";
import { MFA_SETUP_EXPIRED, OTHER_QUESTIONNAIRE, VENDOR_PAGE_HEADER } from "@/lib/vendorPage";
import { clarificationMissing, evidenceMissing, NO_FILES } from "@/lib/vendorEvidence";
import { clearAnswers, keepAnswers, pageMark, setPageMark, takeAnswers } from "./lib/keptAnswers";
import { answerTabs, closeOtherTabs, saveOtherTabs } from "./lib/portalTabs";
import { sessionSeen, watchIdle } from "./lib/idle";
import { NOT_OPEN_TEXT, whyNotOpen, type NotOpen } from "@/lib/outsiderPage";
import { unlessTyped } from "@/lib/unlessTyped";

/* The standalone vendor assessment portal in production (programme group 8b): the vendor contact opens the link from their email, confirms
   the invited address, enters the code emailed to it, gives the code of their authenticator app (added at the first sign-in, GAP-055), and
   answers in a short session of their own (server/vendorportal.ts). Everything is
   checked and kept on the server; this page only shows it. The link's token is read from the address fragment (never sent to a server log)
   and removed from the address bar at once.
   The contact and their colleagues may answer at the same time: a save sends only the answers changed here, each with the revision it was
   based on; the others take the server's newest. An answer someone else changed meanwhile is shown next to the person's own, to choose; a file
   someone else attached meanwhile stays until the person, seeing it, replaces it. Signing out saves first, and names what could not be saved.
   A link to another questionnaire, opened while this one is, is asked about: the answers here are saved, in every tab, then this session ends
   and the sign-in for the link starts. When a save finds that the session has ended, the answers wait in this tab for the same contact on the
   same questionnaire (lib/keptAnswers.ts). The page signs out when the session does: 15 minutes after the last request the server answered,
   so reading or typing without a save does not renew it (lib/idle.ts).
   While the company cannot accept files (`files`), no file is asked for: a comment describes the evidence, and the company sees that no file is
   attached (lib/vendorEvidence.ts). */
type Answer = "" | "Y" | "P" | "N" | "NA";
interface Question { domain: string; id: string; text: string; critical: boolean; evidence: string }
interface Item { answer: Answer; comment: string; /** raised by every change of the answer or comment */ rev?: number; file: { name: string; /** names this file to the server, when it is replaced */ id?: string } | null }
/** What the open questionnaire can say before its page closes: saves what can be saved, and names the questions that are still not saved. */
type Leave = { save: () => Promise<string[]>; /** what is still not saved waits in this tab for the next sign-in; names those questions */ keep: () => string[] };
interface Portal { id: string; /** names this contact on this questionnaire to the server (lib/vendorPage.ts) */ page?: string; customer: string; vendor: string; due: string; status: "Sent" | "Submitted" | "Reopened"; version: number; clarify: string[]; clarifyNote: string; questions: Question[]; /** the preset it was sent with (owner decision of 2026-12-06) */ preset?: VendorPreset; items: Record<string, Item>; readiness: { unanswered: number; noEvidence: number; clar: number; ready: boolean }; /** WS5: the company's upload limit (bytes), sent with the questionnaire */ uploadMax?: number; /** the company can accept files now */ files?: boolean; /** when the link stops working */ expiresAt?: number;
  /** phase 3c: the invited contact (submits, adds colleagues) or a colleague helping; the colleagues helping now (lead only) */ lead?: boolean; collaborators?: { email: string; addedAt: number }[] }
type Step = "loading" | "switch" | "closed" | "verify" | "otp" | "mfa" | "codes" | "portal" | "done" | "dead" | "nomail" | "notnow" | "retry";
const ANSWERS: [Answer, string][] = [["Y", "Yes"], ["P", "Partially"], ["N", "No"], ["NA", "Not applicable"]];
const STAGES = [{ key: "verify", label: "Confirm email" }, { key: "otp", label: "Enter code" }, { key: "mfa", label: "Authenticator app" }, { key: "portal", label: "Questionnaire" }, { key: "done", label: "Submitted" }];
const AT: Partial<Record<Step, number>> = { verify: 0, otp: 1, mfa: 2, codes: 2, portal: 3, done: STAGES.length }; // submitted: every stage reads Done
const CONTROLS = [
  "A random link token, valid until its last day (at most 30 days) or until the answers are submitted; a new link from your contact replaces it",
  "The email must match the invited contact; three other addresses end the link",
  "Personal and temporary email domains are refused",
  "A 6-digit code by email: once, for 10 minutes, 5 tries",
  "Then an authenticator app (added at your first sign-in) or a single-use recovery code; 5 wrong codes end the session",
  "You see only this questionnaire; every request is checked on the server",
  "Files: documents, spreadsheets, presentations and emails (no pictures), within your customer's size limit (at most 4 MB); checked before they are stored privately",
  "Comments are plain text, up to 2,000 characters",
  "Session cookie HttpOnly, Secure, SameSite=Strict; ends 15 minutes after your last saved change, 8 hours at most",
  "Colleagues you add (same email domain, at most 5) sign in the same way, never submit, and lose access when you submit or your customer changes the contact",
  "Sign-in, uploads and submissions are recorded in your customer's audit log",
];
/** A request the server answered (also with a refusal, but not with "your session ended") renews the session's 15 minutes. */
const answered = <T,>(p: Promise<T>): Promise<T> => p.then((x) => { sessionSeen(); return x; }, (e: unknown) => { if (e instanceof ApiError && e.status > 0 && e.status !== 401) sessionSeen(); throw e; });
const post = <T,>(path: string, body: unknown) => answered(apiFetch<T>(path, { method: "POST", body: JSON.stringify(body), headers: { [VENDOR_PAGE_HEADER]: pageMark() } }));
/** The link's token, from the address fragment ("" for none). */
const tokenHere = () => (typeof window === "undefined" ? "" : /(?:^|[#&])t=([A-Za-z0-9_-]{20,100})/.exec(window.location.hash)?.[1] ?? "");
const editableOf = (p: Portal) => (p.status === "Submitted" ? [] : p.status === "Reopened" ? p.clarify : p.questions.map((q) => q.id));
const LINK_ENDED = "The link you opened no longer works. This page shows the questionnaire you are signed in to. Ask your contact at the company for a new link.";
/** The last day of a link, for people. */
const lastDay = (at: number) => formatInstantDay(at, browserZone());
/** A refusal that means this page's session is over: it ended, or the browser is signed in to another questionnaire. */
const isOver = (e: unknown) => e instanceof ApiError && (e.status === 401 || e.code === OTHER_QUESTIONNAIRE);
/** The server refused what the page allowed: the page may be out of date. */
const refusedNow = (e: unknown) => e instanceof ApiError && (e.status === 400 || e.status === 409 || e.status === 422);
/** The page for a questionnaire that did not open: only a link or session that ended asks for a new link. */
const STEP_FOR: Record<NotOpen, Step> = { gone: "dead", notnow: "notnow", retry: "retry" };
const stepFor = (e: unknown): Step => STEP_FOR[e instanceof ApiError ? whyNotOpen(e.status, e.code) : "retry"];
const answersTo = (ids: string[]) => `${ids.length === 1 ? "answer" : "answers"} to ${someIds(ids)}`;
/** The questionnaire as the server has it now, from a save that met newer answers (409 with `conflicts`); null for any other refusal. */
const conflictOf = (e: unknown): (Portal & { conflicts: string[]; error: string }) | null => {
  const b = e instanceof ApiError && e.status === 409 ? (e.body as (Portal & { conflicts?: unknown; error: string }) | undefined) : undefined;
  return b && Array.isArray(b.conflicts) && b.items ? { ...b, conflicts: b.conflicts.map(String) } : null;
};
const msg = (e: unknown, f: string) => (e instanceof ApiError && e.status > 0 && e.status < 500 ? e.message : f);

export default function ApiVendorPortal() {
  const [step, setStepS] = useState<Step>("loading"); const [toast, setToastS] = useState<VpToast | null>(null);
  const setToast = useCallback((m: string, tone: VpTone = "info") => setToastS(m ? { msg: m, tone } : null), []);
  /** A new step starts clean: the message from the step before is dropped unless this move brings its own (set after the move). */
  const setStep = useCallback((s: Step) => { setStepS(s); setToastS(null); }, []);
  // the link's token, from the address fragment (removed from the address bar below)
  const [token, setToken] = useState(tokenHere); const [email, setEmail] = useState(""); const [masked, setMasked] = useState("");
  const [info, setInfo] = useState<{ customer: string; vendor: string; due: string; expiresAt?: number } | null>(null);
  const [p, setP] = useState<Portal | null>(null);
  /** The server's answer to a change; answers that crossed on the way keep the newer revision. */
  const take = useCallback((x: Portal) => setP((cur) => (cur ? { ...x, uploadMax: x.uploadMax ?? cur.uploadMax, items: newerItems(cur.items, x.items, (older, newer) => ({ ...older, answer: newer.answer, comment: newer.comment, rev: newer.rev })) } : x)), []);
  const [busy, setBusy] = useState(false);
  const [mfa, setMfa] = useState<{ mode: svc.SecondStep; setup: { secret: string; uri: string } | null }>({ mode: "challenge", setup: null }); const [codes, setCodes] = useState<string[]>([]);
  /** The other questionnaire's link, while the person decides whether to leave the open one; `left`: answers that could not be saved. */
  const [other, setOther] = useState<{ token: string; mail: boolean; left: string[] } | null>(null);
  /** Answers typed before the session ended, back on the page to be saved. */
  const [kept, setKept] = useState<Edits<Value>>({});
  /** Opens the session's questionnaire; gives the questions whose unsaved answers came back. */
  const loadPortal = useCallback(async () => {
    const x = await answered(apiFetch<Portal>("/vendor-portal/questionnaire")); setPageMark(x.page ?? ""); const back = takeAnswers<Value>(x.page ?? "", editableOf(x));
    setKept(back); setP(x); setInfo({ customer: x.customer, vendor: x.vendor, due: x.due, expiresAt: x.expiresAt }); setStep(x.status === "Submitted" ? "done" : "portal"); return Object.keys(back);
  }, [setStep]);
  /** A link was opened. A session for the same questionnaire opens it; one for another questionnaire stays until the person chooses, and
   *  nothing about the link's questionnaire is shown before its own sign-in. */
  const on = useRef({ run: 0, authed: false, codes: false }); const leave = useRef<Leave | null>(null);
  const start = useCallback(async (t: string) => {
    const run = ++on.current.run; const gone = () => run !== on.current.run; // the page closed, or a newer link was opened
    const l = t ? await post<{ session: "none" | "same" | "other"; works: boolean; mail: boolean }>("/vendor-portal/link", { token: t }).catch(() => null) : null; if (gone()) return;
    if (on.current.authed || (on.current.codes && l?.session !== "none")) { // the recovery codes are shown once: they stay on screen too
      if (!l) { setToast("The link could not be checked. Check your connection, then open it again.", "bad"); return; }
      if (l.session === "same") { setToken(t); return; }
      if (l.session === "other") { if (l.works) setOther({ token: t, mail: l.mail, left: [] }); else setToast(LINK_ENDED, "bad"); return; }
      leave.current?.keep(); setPageMark(""); setKept({}); setP(null); setInfo(null); setStep("loading"); // the session had ended: what is not saved waits in this tab
    } else if (l?.session === "other" && l.works) { setOther({ token: t, mail: l.mail, left: [] }); setStep("switch"); return; }
    else if (!t || (l && l.session !== "none")) {
      const failed: { at?: Step } = {}; const back = await loadPortal().catch((e: unknown) => { failed.at = stepFor(e); return null; }); if (gone()) return;
      if (!back && !t) { setStep(failed.at ?? "dead"); return; }
      if (back) { if (l?.session === "other") { setToken(""); setToast(LINK_ENDED, "bad"); } return; }
    }
    setToken(t);
    try { const o = await post<{ customer: string; vendor: string; due: string; expiresAt: number; mail: boolean }>("/vendor-portal/open", { token: t }); if (!gone()) { setInfo(o); setStep(o.mail ? "verify" : "nomail"); } }
    catch (e) { if (!gone()) setStep(stepFor(e)); }
  }, [loadPortal, setStep, setToast]);
  useEffect(() => {
    const now = on.current; const clean = () => window.history.replaceState(null, "", window.location.pathname);
    if (token) clean();
    const first = window.setTimeout(() => void start(token), 0); // a session from earlier (a reload) opens the questionnaire; otherwise the link starts the sign-in
    // a link pasted over the open page changes only the address's fragment
    const again = () => { const t = tokenHere(); if (t) { clean(); void start(t); } };
    window.addEventListener("hashchange", again); return () => { now.run += 1; window.clearTimeout(first); window.removeEventListener("hashchange", again); };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps -- once, on arrival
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
    catch (x) { return { ok: false, error: msg(x, "That code did not work."), ended: x instanceof ApiError && x.status === 401, expired: x instanceof ApiError && x.code === MFA_SETUP_EXPIRED }; }
  };
  const afterSecond = async (r: { recoveryCodes?: string[]; recoveryLeft?: number }) => {
    if (r.recoveryCodes?.length) { setCodes(r.recoveryCodes); setStep("codes"); return; }
    const back = await loadPortal(); setToast(`${r.recoveryLeft !== undefined ? `Signed in with a recovery code. ${r.recoveryLeft} left.` : "Signed in."} ${back.length ? `Your unsaved ${answersTo(back)} ${back.length === 1 ? "is" : "are"} back.` : r.recoveryLeft !== undefined ? "" : "Your answers are saved as you go."}`.trim(), "ok");
  };
  const [leaving, setLeaving] = useState(false); /** asked before a sign-out that would lose these answers */ const [lost, setLost] = useState<string[] | null>(null);
  /** Nothing of this questionnaire stays on the page. */
  const close = useCallback((next: Step) => { setPageMark(""); on.current.authed = false; setLeaving(false); setLost(null); setOther(null); setKept({}); setP(null); setStep(next); }, [setStep]);
  /** What happens to answers that could not be saved when the session ends. */
  const waits = useCallback((left: string[]) => (left.length ? ` Your ${answersTo(left)} ${left.length === 1 ? "is" : "are"} not saved. ${left.length === 1 ? "It comes" : "They come"} back when you sign in again in this tab${token ? "" : ": paste the link from your email into its address bar"}.` : ""), [token]);
  /** The server no longer takes this page's changes: what is not saved waits in this tab (the caller keeps it), and the sign-in starts again. */
  const over = useCallback((e: unknown, left: string[]) => {
    const another = e instanceof ApiError && e.code === OTHER_QUESTIONNAIRE; close(another ? "closed" : token ? "verify" : "dead");
    setToast(`${another ? "This browser is now signed in to another questionnaire." : "Your session ended."}${waits(left)}`, "bad");
  }, [token, close, waits, setToast]);
  /** Saves what can be saved, then signs out. `ask`: the person is asked first when something is still not saved; without it (nobody is there)
   *  that waits in this tab. */
  const signOut = useCallback(async (why: string, ask = false, sure = false) => {
    setLeaving(true); const left = (await leave.current?.save()) ?? []; if (!on.current.authed) return; // the save found the session ended
    if (left.length && ask) { setLeaving(false); setLost(left); return; }
    if (left.length && !sure) leave.current?.keep(); else clearAnswers();
    try { await post("/vendor-portal/sign-out", {}); } catch { /* the session ends by itself */ }
    close(token ? "verify" : "dead");
    setToast(!left.length ? `${why} Your answers were saved.` : sure ? `${why} Your ${answersTo(left)} ${left.length === 1 ? "was" : "were"} not saved.` : `${why}${waits(left)}`, left.length ? "bad" : "info");
  }, [token, close, waits, setToast]);
  /** Leaves the open questionnaire for the one the link is for: the answers are saved first, here and in the browser's other tabs. */
  const switchTo = async (anyway: boolean) => {
    if (!other) return; const { token: next, mail } = other;
    if (!anyway) {
      setLeaving(true); const here = (await leave.current?.save()) ?? []; if (step === "portal" && !on.current.authed) return; // the save found the session ended
      const tabs = await saveOtherTabs(); const left = [...new Set([...here, ...tabs.left])];
      if (left.length || !tabs.sure) { setLeaving(false); setOther((o) => o && { ...o, left: left.length ? left : ["another tab"] }); return; }
    }
    setLeaving(true); clearAnswers(); try { await post("/vendor-portal/sign-out", {}); } catch { /* the next sign-in replaces it */ }
    closeOtherTabs(); close(mail ? "verify" : "nomail"); setToken(next); setInfo(null); setEmail(""); setMasked("");
    setToast(anyway ? "You left the other questionnaire. Confirm your email to open this one." : "Your answers in the other questionnaire were saved. Confirm your email to open this one.", "info");
  };
  const stay = () => { setOther(null); if (step === "switch") { setToken(""); void loadPortal().catch((e: unknown) => setStep(stepFor(e))); } };
  const authed = step === "portal" || step === "done"; useEffect(() => { on.current.authed = authed; on.current.codes = step === "codes"; }, [authed, step]);
  useEffect(() => {
    if (!authed) return;
    return answerTabs({ save: async () => (await leave.current?.save()) ?? [], closed: () => close("closed") });
  }, [authed, close]);
  useEffect(() => {
    if (!authed) return;
    return watchIdle(() => void signOut("Session ended after 15 minutes without a saved change."));
  }, [authed, signOut]);
  /** The questionnaire as it is now, after a refusal: whether files can be added may have changed since the page was opened. */
  const refresh = useCallback(async () => { try { take(await answered(apiFetch<Portal>("/vendor-portal/questionnaire"))); } catch { /* the message about the refusal stays */ } }, [take]);
  const submit = async () => {
    if (busy) return; setBusy(true);
    try { const x = await post<Portal>("/vendor-portal/submit", {}); setP(x); setStep("done"); setToast(x.version > 1 ? `Clarification sent as version ${x.version}.` : "Thank you. Your answers were submitted.", "ok"); }
    catch (e) { if (isOver(e)) over(e, leave.current?.keep() ?? []); else { setToast(msg(e, "Could not submit. Try again."), "bad"); if (refusedNow(e)) await refresh(); } }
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
            <span style={{ color: "var(--muted)" }}>Signed in{masked ? ` as ${masked}` : ""} · ends 15 minutes after your last saved change</span>
            <button type="button" className="btn btn-secondary sm" disabled={leaving} onClick={() => signOut("Signed out.", true)}>Sign out</button>
          </div>
        ) : null}
      </header>
      <div style={{ padding: "28px 16px 48px", display: "flex", justifyContent: "center" }}>
        <div style={{ width: "100%", maxWidth: 1240, display: "flex", flexWrap: "wrap", gap: 20, alignItems: "flex-start" }}>
          <main style={{ flex: "999 1 640px", minWidth: 0, display: "flex", flexDirection: "column", gap: 16 }}>
            {step in AT ? <Stepper label="Progress through the assessment" steps={STAGES} current={AT[step] ?? 0} futureLabel="Next" /> : null}
            {toast ? <Toast msg={toast.msg} tone={toast.tone} onClose={() => setToastS(null)} /> : null}
            {step === "portal" && lost ? <LeavePrompt ids={lost} busy={leaving} onStay={() => setLost(null)} onLeave={() => signOut("Signed out.", false, true)} /> : null}
            {other ? <SwitchPrompt left={other.left} codes={step === "codes"} busy={leaving} onStay={stay} onSwitch={() => void switchTo(other.left.length > 0)} /> : null}
            {step === "loading" ? <p style={{ color: "var(--muted)" }}>Opening…</p> : null}
            {step === "verify" ? <VerifyEmail customer={info?.customer ?? "Your customer"} until={info?.expiresAt ? lastDay(info.expiresAt) : undefined} first={email} onVerify={onEmail} /> : null}
            {step === "otp" ? <OtpStep masked={masked} onVerify={onCode} onResend={() => onEmail(email)} onBack={() => setStep("verify")} /> : null}
            {step === "mfa" ? <MfaStep mode={mfa.mode} setup={mfa.setup} account={email} submit={second} onDone={(r) => { void afterSecond(r).catch((e: unknown) => setStep(stepFor(e))); }} onEnded={(why) => { setStep(token ? "verify" : "dead"); setToast(why, "bad"); }} onRestart={async () => setMfa({ mode: "enroll", setup: await svc.mfaEnroll() })} /> : null}
            {step === "codes" ? <RecoveryCodesStep codes={codes} onContinue={() => { setCodes([]); loadPortal().then((back) => setToast(back.length ? `Authenticator app added. Your unsaved ${answersTo(back)} ${back.length === 1 ? "is" : "are"} back.` : "Authenticator app added. Your answers are saved as you go.", "ok"), (e: unknown) => setStep(stepFor(e))); }} /> : null}
            {step === "nomail" ? <Notice title="This portal is not open yet">Your customer has not set up email yet, so the portal cannot send you a code. Ask your contact there to send the questionnaire again later.</Notice> : null}
            {step === "closed" ? <Notice title="This questionnaire is closed in this tab">You opened another questionnaire in this browser, and it has one open at a time. To go on with this one later, open its link from your email again.</Notice> : null}
            {step === "notnow" || step === "retry" ? <Notice title={NOT_OPEN_TEXT[step].title} action={<button type="button" className="btn btn-primary sm" onClick={() => { setStep("loading"); void start(token); }}><Icon name="refresh" />Try again</button>}>{NOT_OPEN_TEXT[step].text} The answers you saved stay as they are.</Notice> : null}
            {step === "dead" ? token ? <Notice title="This link does not work">Open the link in your latest email again. If it still does not work, it may have expired, been replaced by a newer one, or been used with another address too often: ask your contact at the company to send a new link.</Notice>
              : <Notice title="Open the link in your email again">This page opens from the link in your email. Open it again to go on; the answers you saved are still there. If the link does not work, ask your contact at the company to send a new one.</Notice> : null}
            {step === "portal" && p && p.lead !== false ? <Collaborators p={p} setP={take} onToast={setToast} onOver={over} leave={leave} /> : null}
            {step === "portal" && p ? <Answers p={p} take={take} onSubmit={submit} busy={busy} onToast={setToast} leave={leave} kept={kept} onOver={over} refresh={refresh} /> : null}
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

function Notice({ title, action, children }: { title: string; action?: React.ReactNode; children: React.ReactNode }) {
  return <section className="card" style={{ padding: "20px 22px", gap: 8 }}><h2 style={{ fontSize: "var(--type-title-lg-size)", margin: 0 }}>{title}</h2><p style={{ margin: 0, color: "var(--ink-2)", lineHeight: "var(--type-body-md-lh)" }}>{children}</p>{action ? <div>{action}</div> : null}</section>;
}

/** Asked before a sign-out that would lose answers (waiting for a choice, or not saved because the save failed). The focus moves here. */
function LeavePrompt({ ids, busy, onStay, onLeave }: { ids: string[]; busy: boolean; onStay: () => void; onLeave: () => void }) {
  const stay = useRef<HTMLButtonElement>(null); useEffect(() => { stay.current?.focus(); }, []); const one = ids.length === 1;
  return (
    <section className="card" style={{ padding: "16px 20px", gap: 10 }} aria-labelledby="vp-leave-t">
      <h2 id="vp-leave-t" style={{ fontSize: "var(--type-title-lg-size)", margin: 0, display: "flex", gap: 8, alignItems: "center" }}><Icon name="alert" />Sign out without saving?</h2>
      <p id="vp-leave-d" style={{ margin: 0, color: "var(--ink-2)" }}>Your answer{one ? "" : "s"} to {someIds(ids)} {one ? "is" : "are"} not saved and will be lost if you sign out now.</p>
      <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
        <button type="button" className="btn btn-primary sm" ref={stay} aria-describedby="vp-leave-d" onClick={onStay}>Stay signed in</button>
        <button type="button" className="btn btn-secondary sm" disabled={busy} onClick={onLeave}>Sign out without saving</button>
      </div>
    </section>
  );
}

/** Asked when a link to another questionnaire was opened while this one is: nothing about the other one is shown before its own sign-in. */
function SwitchPrompt({ left, codes, busy, onStay, onSwitch }: { left: string[]; /** the recovery codes are on screen, once */ codes: boolean; busy: boolean; onStay: () => void; onSwitch: () => void }) {
  const first = useRef<HTMLButtonElement>(null); useEffect(() => { first.current?.focus(); }, [left.length]);
  return (
    <section className="card" style={{ padding: "16px 20px", gap: 10 }} aria-labelledby="vp-switch-t">
      <h2 id="vp-switch-t" style={{ fontSize: "var(--type-title-lg-size)", margin: 0, display: "flex", gap: 8, alignItems: "center" }}><Icon name={left.length ? "alert" : "info"} />{left.length ? "Leave without saving?" : "You are signed in to another questionnaire"}</h2>
      <p id="vp-switch-d" role={left.length ? "alert" : undefined} style={{ margin: 0, color: "var(--ink-2)" }}>{left.length ? (left[0] === "another tab" ? "Another tab with this questionnaire has not finished saving. Look at that tab first, or leave without the answers it has not saved." : `Your ${answersTo(left)} could not be saved. Stay and save again, or leave without ${left.length === 1 ? "it" : "them"}.`)
        : `The link you opened is for a different questionnaire. To open it, you sign out of this one and sign in for the link. ${codes ? "Store the recovery codes below first: they are not shown again." : "Your answers here are saved first."}`}</p>
      <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
        {left.length ? <button type="button" className="btn btn-primary sm" ref={first} aria-describedby="vp-switch-d" onClick={onStay}>Stay with this questionnaire</button>
          : <button type="button" className="btn btn-primary sm" ref={first} disabled={busy} aria-describedby="vp-switch-d" onClick={onSwitch}>{busy ? "Saving…" : "Save and open the other one"}</button>}
        {left.length ? <button type="button" className="btn btn-secondary sm" disabled={busy} onClick={onSwitch}>Leave without saving</button>
          : <button type="button" className="btn btn-secondary sm" disabled={busy} onClick={onStay}>Stay with this questionnaire</button>}
      </div>
    </section>
  );
}

/** Phase 3c: the invited contact adds colleagues at the same email domain to help answer (at most 5); each gets their own link by email. */
function Collaborators({ p, setP, onToast, onOver, leave }: { p: Portal; setP: (x: Portal) => void; onToast: (m: string, tone?: VpTone) => void; onOver: (e: unknown, left: string[]) => void; leave: { current: Leave | null } }) {
  const [email, setEmail] = useState(""); const [busy, setBusy] = useState(false); const list = p.collaborators ?? [];
  const add = async (e: React.FormEvent) => {
    e.preventDefault(); if (busy || !email.trim()) return; setBusy(true);
    try { const x = await post<Portal & { sent: boolean }>("/vendor-portal/collaborators", { email }); setP(x); setEmail(unlessTyped(email, "")); onToast(x.sent ? "Colleague added. They get a link by email." : "Colleague added, but the email did not go out. Try removing and adding them again.", x.sent ? "ok" : "bad"); }
    catch (x) { if (isOver(x)) { onOver(x, leave.current?.keep() ?? []); return; } onToast(msg(x, "Could not add this colleague."), "bad"); }
    setBusy(false);
  };
  const remove = async (em: string) => { try { setP(await post<Portal>("/vendor-portal/collaborators/remove", { email: em })); onToast("Colleague removed. Their link no longer works.", "ok"); } catch (x) { if (isOver(x)) onOver(x, leave.current?.keep() ?? []); else onToast(msg(x, "Could not remove this colleague."), "bad"); } };
  return (
    <section className="card" style={{ padding: "16px 20px", gap: 10 }} aria-labelledby="vp-collab">
      <h2 id="vp-collab" style={{ fontSize: "var(--type-title-lg-size)", margin: 0 }}>Colleagues helping</h2>
      <p style={{ margin: 0, color: "var(--ink-2)", fontSize: "var(--type-body-sm-size)" }}>Add up to 5 colleagues with an address at your company. They can save answers and add evidence; only you submit, and their access ends when you do, or when your customer gives the questionnaire to another contact.</p>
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

const answerText = (a: Value) => (a.answer || a.comment ? `${ANSWERS.find(([v]) => v === a.answer)?.[1] ?? "No answer chosen"}${a.comment ? `. ${a.comment}` : ""}` : "No answer");
type Value = Pick<Item, "answer" | "comment">;
function Answers({ p, take, onSubmit, busy, onToast, leave, kept, onOver, refresh }: { p: Portal; refresh: () => Promise<void>; take: (x: Portal) => void; onSubmit: () => void; busy: boolean; onToast: (m: string, tone?: VpTone) => void; leave: { current: Leave | null }; kept: Edits<Value>; onOver: (e: unknown, left: string[]) => void }) {
  const editable = editableOf(p);
  const [limit] = useState(() => p.uploadMax || UPLOAD_MAX_BYTES);
  const timer = useRef(0); const [saving, setSaving] = useState<"" | "saving" | "saved" | "failed">("");
  /** What was changed on this page, on top of what the server holds (lib/answerRevisions.ts). */
  const [edits, setEditsS] = useState<Edits<Value>>(kept); const latest = useRef<Edits<Value>>(kept); const flying = useRef<Promise<void> | null>(null);
  const notSaved = () => Object.entries(latest.current).filter(([, e]) => e.dirty).map(([id]) => id);
  const setEdits = (e: Edits<Value>) => { latest.current = e; setEditsS(e); };
  /** Saves what is unsaved, one request at a time: what is typed meanwhile goes in the next one, on the revision this one made. */
  const save = (): Promise<void> => {
    window.clearTimeout(timer.current); if (flying.current) return flying.current; // the request under way goes on with what was typed since
    const job = saveAll().finally(() => { flying.current = null; }); flying.current = job; return job;
  };
  /** What is not saved waits in this tab; names those questions. */
  const keep = () => { keepAnswers(p.page ?? "", latest.current); return notSaved(); };
  const saveAll = async () => {
    for (;;) {
      const sent = unsaved(latest.current); if (!sent.length) { setSaving((x) => (x === "saving" ? "" : x)); return; }
      setSaving("saving");
      try {
        const body = { items: Object.fromEntries(sent.map(([id, e]) => [id, { answer: e.value.answer, comment: e.value.comment, rev: e.rev }])) };
        const x = await post<Portal>("/vendor-portal/draft", body).catch((e: unknown) => { const c = conflictOf(e); if (!c) throw e; return c; });
        const kept = "conflicts" in x ? x.conflicts : []; take(x); setEdits(afterSave(latest.current, sent, (id) => revOf(x.items[id]), kept));
        if ("conflicts" in x) onToast(x.error, "bad");
        if (!unsaved(latest.current).length) { setSaving(kept.length ? "" : "saved"); return; }
      } catch (e) {
        if (isOver(e)) { onOver(e, keep()); return; }
        setSaving("failed"); onToast(msg(e, "Your last change was not saved. Check your connection."), "bad"); return; }
    }
  };
  useEffect(() => { leave.current = { save: async () => { await save(); return notSaved(); }, keep }; return () => { leave.current = null; }; });
  const change = (id: string, value: Value) => { setEdits(withEdit(latest.current, id, value, revOf(p.items[id]))); setSaving("saving"); window.clearTimeout(timer.current); timer.current = window.setTimeout(() => void save(), 700); };
  /** The person's choice between the saved answer and their own. */
  const choose = (id: string, mine: boolean) => {
    setEdits(chooseAnswer(latest.current, id, mine, revOf(p.items[id]))); if (mine) void save();
    window.setTimeout(() => document.getElementById(`c-${id}`)?.focus(), 0); // the choice is gone from the page: on with the same question
  };
  const conflicts = conflictIds(edits); const pending = Object.values(edits).some((e) => e.dirty);
  useEffect(() => { if (unsaved(latest.current).length) void save(); return () => window.clearTimeout(timer.current); }, []); // eslint-disable-line react-hooks/exhaustive-deps -- answers kept from before are saved once, on arrival
  const upload = async (id: string, f: File | undefined) => {
    if (!f) return;
    const bad = uploadProblem(f, "vendor-portal", limit); if (bad) { onToast(`${f.name}: ${bad}`, "bad"); return; }
    try {
      const res = await fetch(`${API_BASE}/vendor-portal/files/${encodeURIComponent(id)}?name=${encodeURIComponent(f.name)}&had=${encodeURIComponent(p.items[id]?.file?.id ?? "")}`, { method: "POST", credentials: "same-origin", headers: { "content-type": "application/octet-stream", [VENDOR_PAGE_HEADER]: pageMark() }, body: f });
      const j = await res.json().catch(() => ({})); const refused = new ApiError(res.status, String(j.error ?? ""), j.code);
      if (!res.ok && isOver(refused)) { onOver(refused, keep()); return; } sessionSeen();
      if (res.status === 409 && j.items) take(j as Portal); // another file was attached meanwhile: it is shown now, to replace or to keep
      if (!res.ok) { onToast(j.error || "The file could not be added.", "bad"); if (refusedNow(refused) && !j.items) await refresh(); return; }
      take(j as Portal); onToast(`${f.name} added.`, "ok");
    } catch { onToast("The file could not be added. Check your connection.", "bad"); }
  };
  const files = p.files !== false; const r = p.readiness; const domains = [...new Set(p.questions.map((q) => q.domain))];
  const note = conflicts.length ? `Choose which answer to keep for ${conflicts.join(", ")}.` : saving === "failed" ? "Your last change is not saved." : r.unanswered ? `${r.unanswered} question${r.unanswered === 1 ? " still needs" : "s still need"} an answer.` : r.noEvidence ? evidenceMissing(r.noEvidence, files) : r.clar ? clarificationMissing(files) : "Ready to submit. You cannot change your answers afterwards.";
  return (
    <>
      <section className="card" style={{ padding: "18px 20px", gap: 6 }}>
        <h2 style={{ fontSize: "var(--type-title-lg-size)", margin: 0 }}>{p.status === "Reopened" ? "Clarification requested" : "Security questionnaire"}</h2>
        <p style={{ margin: 0, color: "var(--ink-2)" }}>{p.customer} asks {p.vendor} to answer the {PRESET_LABEL[p.preset ?? "short"].toLowerCase()}{p.due ? ` by ${p.due}` : ""}. Required items are marked; a &ldquo;Yes&rdquo; on them needs {files ? "evidence" : "a comment that describes the evidence"}. {p.expiresAt ? `The link works until ${lastDay(p.expiresAt)}. ` : ""}Answers are saved as you go{saving === "saving" ? " (saving…)" : saving === "saved" ? " (saved)" : saving === "failed" ? " (your last change is not saved)" : ""}.</p>
        {files ? <UploadHint surface="vendor-portal" maxBytes={limit} id="vp-upload-hint" note="Evidence files are checked before they are stored." />
          : <div className="banner info" role="note" id="vp-upload-hint" style={{ marginTop: 6, display: "flex", gap: 8 }}><Icon name="info" /><span>{NO_FILES}</span></div>}
        {p.status === "Reopened" ? <div className="banner warn" role="status" style={{ marginTop: 6 }}><b>Note from {p.customer}:</b> {p.clarifyNote} {p.clarify.length === 1 ? "Only the question marked below can change." : `Only the ${p.clarify.length} questions marked below can change.`} You can still read the others and open their files.</div> : null}
      </section>
      {domains.map((dom) => (
        <section key={dom} className="card" style={{ padding: "16px 20px", gap: 12 }} aria-labelledby={`dom-${dom}`}>
          <h3 id={`dom-${dom}`} style={{ margin: 0, fontSize: "var(--type-body-lg-size)" }}>{dom}</h3>
          {p.questions.filter((q) => q.domain === dom).map((q) => {
            const on = p.items[q.id]; const e = edits[q.id]; const it = { ...on, ...shownValue<Value>(e, { answer: on.answer, comment: on.comment }, revOf(on)) }; const can = editable.includes(q.id);
            return (
              <fieldset key={q.id} style={{ border: "1px solid var(--line)", borderRadius: 10, padding: "12px 14px", margin: 0 }}>
                <legend style={{ fontWeight: 600, fontSize: "var(--type-label-md-size)", padding: "0 4px" }}>{q.id}. {q.text}{q.critical ? " (required)" : ""}{p.status === "Reopened" ? can ? " · reopened" : " · read-only" : ""}</legend>
                {e?.conflict ? <fieldset disabled={!can || busy} style={{ border: 0, padding: 0, margin: 0 }}><AnswerConflict name={q.id} saved={answerText(on)} mine={answerText(e.value)} onSaved={() => choose(q.id, false)} onMine={() => choose(q.id, true)} /></fieldset> : <>
                <div role="radiogroup" aria-label={`Answer to ${q.id}`} style={{ display: "flex", gap: 14, flexWrap: "wrap", margin: "6px 0 8px", opacity: can ? 1 : 0.7 }}>
                  {ANSWERS.map(([v, l]) => <label key={v} style={{ display: "flex", gap: 6, alignItems: "center", fontSize: "var(--type-body-sm-size)" }}><input type="radio" name={`a-${q.id}`} disabled={!can || busy} checked={it.answer === v} onChange={() => change(q.id, { answer: v, comment: it.comment })} />{l}</label>)}
                </div>
                <label className="vh" htmlFor={`c-${q.id}`}>Comment on {q.id}</label>
                <textarea className="input" id={`c-${q.id}`} rows={2} maxLength={2000} disabled={!can || busy} placeholder={!files && q.critical && it.answer === "Y" ? "Describe the evidence" : "Comment (optional)"} value={it.comment} onChange={(ev) => change(q.id, { answer: it.answer, comment: ev.target.value })} /></>}
                <div style={{ display: "flex", gap: 10, alignItems: "center", flexWrap: "wrap", marginTop: 8, fontSize: "var(--type-body-sm-size)" }}>
                  <span style={{ color: "var(--muted)" }}>Evidence: {q.evidence}</span>
                  {it.file ? <><span className="chip ok"><Icon name="check" />{it.file.name}</span><AttachmentActions compact file={{ name: it.file.name, base: vendorPortalFile(q.id), onEnded: () => onOver(new ApiError(401, ""), keep()) }} /></> : q.critical && it.answer === "Y" ? (files ? <span className="chip warn"><Icon name="alert" />Evidence needed</span> : it.comment.trim() ? <span className="chip"><Icon name="info" />Described in the comment, no file</span> : <span className="chip warn"><Icon name="alert" />Describe the evidence in the comment</span>) : null}
                  {can && files ? <label className="btn btn-ghost sm" style={{ cursor: "pointer" }}><Icon name="plus" />{it.file ? "Replace file" : "Add file"}<input type="file" className="vh" disabled={busy} {...uploadAccept("vendor-portal")} aria-label={`Evidence for ${q.id}`} aria-describedby="vp-upload-hint" onChange={(e) => { upload(q.id, e.target.files?.[0]); e.target.value = ""; }} /></label> : null}
                </div>
              </fieldset>
            );
          })}
        </section>
      ))}
      <section className="card" style={{ padding: "16px 20px", gap: 10, position: "sticky", bottom: 12 }}>
        <p role="status" style={{ margin: 0, display: "flex", gap: 8, alignItems: "center", color: r.ready && !pending ? "var(--ok-ink)" : "var(--ink-2)" }}><Icon name={r.ready && !pending ? "check" : "alert"} />{note}</p>
        {saving === "failed" ? <div><button type="button" className="btn btn-secondary sm" onClick={() => void save()}><Icon name="refresh" />Save again</button></div> : null}
        {p.lead === false ? <p style={{ margin: 0, color: "var(--ink-2)" }}>You are helping a colleague. They submit the answers; your access ends then, or when the customer gives the questionnaire to another contact.</p>
          : <div><button type="button" className="btn btn-primary" disabled={busy || saving === "saving" || pending || !r.ready} onClick={onSubmit}>{p.status === "Reopened" ? "Send clarification" : `Submit to ${p.customer}`}</button></div>}
      </section>
    </>
  );
}
