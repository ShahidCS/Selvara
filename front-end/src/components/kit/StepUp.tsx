/* Production step-up: when the server asks for a recently confirmed password (MFA resets, offboarding), this prompt asks for it, confirms it
   with the server (POST /api/me/reauth) and lets the change go through once. The password is sent only to the server, never kept. */
import { useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { Icon } from "@/components/ui";
import { ACCESS_STEP_UP_COPY, APPROVE_STEP_UP_COPY, StepUpForm } from "@/components/kit/StepUpPrompt";
import { onStepUpNeeded } from "@/services/http";
import { reauthenticate } from "@/services/authApi";
import { apiMessage } from "@/components/kit/serverRequests";
import { stepUp } from "@/services/ws";

/** The overlay scrolls, and the box is centred by its margins, not by the grid: a box taller than a short or zoomed window then starts at the
 *  top and its last button can be reached. */
export const OVER = { position: "fixed", inset: 0, background: "rgba(0,0,0,.45)", display: "grid", overflow: "auto", overscrollBehavior: "contain", zIndex: 1000, padding: 16 } as const;
export const BOX = { margin: "auto", padding: 20 } as const;
const InlineFoot = ({ children }: { children: ReactNode }) => <div className="btngrp" style={{ display: "flex", flexWrap: "wrap", justifyContent: "flex-end", gap: 8, marginTop: 12 }}>{children}</div>;
/** BP-029: "Confirm it's you" for a privileged approval or a role or duty change, over whatever dialog sent it, so what was written there
 *  stays. The API client (services/http.ts) opens it when the server asks; the demonstration opens it through services/identity.ts. */
export function IdentityHost() {
  const [ask, setAsk] = useState<{ purpose: string; answer: (token: string | null) => void } | null>(null);
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    onStepUpNeeded((purpose) => new Promise((resolve) => setAsk((was) => { was?.answer(null); return { purpose, answer: resolve }; })));
    return () => onStepUpNeeded(null);
  }, []);
  useEffect(() => {
    if (!ask) return;
    const before = document.activeElement as HTMLElement | null;
    // the form's first field appears once the ways to confirm are known; until then the dialog itself holds the focus
    box.current?.focus();
    const seen = new MutationObserver(() => { const f = box.current?.querySelector<HTMLElement>("input,[data-focus]"); if (f && (document.activeElement === box.current || document.activeElement === document.body)) f.focus(); });
    if (box.current) seen.observe(box.current, { childList: true, subtree: true });
    // before the dialog underneath (LayerProvider) sees them: Escape cancels only this prompt, and Tab stays in it
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") { e.preventDefault(); e.stopImmediatePropagation(); ask.answer(null); setAsk(null); return; }
      if (e.key !== "Tab" || !box.current) return;
      const items = [...box.current.querySelectorAll<HTMLElement>("a[href],button:not([disabled]),input:not([disabled])")]; const at = items.indexOf(document.activeElement as HTMLElement);
      e.stopImmediatePropagation();
      if (!items.length || (e.shiftKey ? at <= 0 : at === items.length - 1 || at < 0)) { e.preventDefault(); items[e.shiftKey ? items.length - 1 : 0]?.focus(); }
    };
    window.addEventListener("keydown", onKey, true);
    return () => { seen.disconnect(); window.removeEventListener("keydown", onKey, true); before?.focus?.(); };
  }, [ask]);
  if (!ask) return null;
  const done = (token: string | null) => { ask.answer(token); setAsk(null); };
  return (
    <div style={OVER}>
      <div ref={box} tabIndex={-1} role="dialog" aria-modal="true" aria-labelledby="ih-title" className="card" style={{ ...BOX, width: "min(440px, 100%)" }}>
        <h3 id="ih-title" style={{ margin: "0 0 8px" }}>Confirm it&apos;s you</h3>
        <StepUpForm key={ask.purpose} purpose={ask.purpose} copy={ask.purpose.startsWith("approve:") ? APPROVE_STEP_UP_COPY : ACCESS_STEP_UP_COPY} done={done} gone={() => ask.answer(null)} Foot={InlineFoot} />
      </div>
    </div>
  );
}

export function StepUpHost() {
  const answer = useSyncExternalStore(stepUp.subscribe, () => stepUp.get().answer, () => null);
  const [pw, setPw] = useState(""); const [err, setErr] = useState(""); const [busy, setBusy] = useState(false);
  if (!answer) return null;
  const done = (ok: boolean) => { setPw(""); setErr(""); setBusy(false); answer(ok); };
  const confirm = async (e: React.FormEvent) => {
    e.preventDefault(); if (busy) return; setBusy(true); setErr("");
    try { await reauthenticate(pw); done(true); } catch (x) { setErr(apiMessage(x, "Could not confirm your password.")); setBusy(false); }
  };
  return (
    <div style={OVER}>
      <form role="dialog" aria-modal="true" aria-labelledby="su-title" onSubmit={confirm} className="card" style={{ ...BOX, width: "min(420px, 100%)" }}>
        <h3 id="su-title" style={{ margin: "0 0 8px" }}>Confirm your password</h3>
        <p style={{ margin: "0 0 12px", lineHeight: "var(--type-body-md-lh)" }}>This change affects someone&apos;s access. Confirm your password to continue; it stays confirmed for a few minutes.</p>
        <div className="field"><label htmlFor="su-pw">Password</label><input className="input" id="su-pw" type="password" autoComplete="current-password" autoFocus value={pw} onChange={(e) => { setPw(e.target.value); setErr(""); }} aria-invalid={!!err} aria-describedby="su-err" /></div>
        <p className="field help errmsg" id="su-err" role="alert" style={{ display: err ? "flex" : "none" }}><Icon name="alert" /><span>{err}</span></p>
        <div className="btngrp" style={{ display: "flex", justifyContent: "flex-end", gap: 8, marginTop: 12 }}>
          <button type="button" className="btn btn-secondary" onClick={() => done(false)}>Cancel</button>
          <button type="submit" className="btn btn-primary" disabled={busy || !pw}>Confirm</button>
        </div>
      </form>
    </div>
  );
}
