/* WS3: the table's Export action (one per table, in its toolbar) and the step-up prompt for sensitive exports. The server decides who may export,
   the step-up and the rows (server/ws/exports.ts); this only shows the button to the people the server says may use it, asks for the step-up
   when the server answers STEP_UP_REQUIRED, and saves the file. Phase 3c-1c: an export refused for secret-looking values (EXPORT_FLAGGED) and
   a file that stopped at the row limit are explained in a dialog the person closes. */
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import Link from "next/link";
import type { DTExport } from "@/components/ui";
import { DemoCodeNotice } from "@/components/kit/DemoCodeNotice";
import { apiMessage } from "@/components/kit/serverRequests";
import { useLayer, LayerFoot, type LayerApi } from "@/hooks/useLayer";
import { useApp } from "@/lib/store";
import { getAssertion, passkeysSupported } from "@/lib/webauthn";
import { EXPORT_ROW_LIMIT, STEP_UP_NO_FACTOR, STEP_UP_NO_FACTOR_MSG, exportCutText } from "@/lib/exportPolicy";
import { EXPORT_FLAGGED } from "@/lib/exportFlags";
import { Chip } from "@/components/ui";
import { ApiError } from "@/services/http";
import { confirmStepUp, exportAccess, exportAccessDue, exportTable, loadExportAccess, stepUpOptions, type StepUpOptions } from "@/services/exports";

/* eslint-disable @typescript-eslint/no-explicit-any */
/** The Export action for a table showing `dataset`, or null when this person may not export it. `extra` adds the filters a page keeps
 *  outside the table (the risk register's); `mine` says which rows are the person's own (the risk register's "Only mine", demonstration);
 *  `prep` turns the table's rows into the dataset's rows where they differ (demonstration only: the server builds its own from the list). */
export function useTableExport(dataset: string, opts: { extra?: () => Record<string, string>; q?: () => string; mine?: (r: any) => boolean; prep?: (rows: readonly any[]) => any[] } = {}): DTExport<any> | null {
  const L = useLayer();
  const key = useApp((s) => `${s.role}|${s.company?.ref ?? ""}|${s.who ?? ""}`);
  const st = useSyncExternalStore(exportAccess.subscribe, exportAccess.get, exportAccess.get);
  useEffect(() => { if (exportAccessDue(st, key)) void loadExportAccess().catch(() => undefined); }, [key, st]); // a failure is not retried in a loop
  if (st.key !== key || !st.access?.datasets[dataset]?.allowed) return null;
  return {
    run: async (filter, rows) => {
      try {
        const f = { ...filter, ...(opts.q ? { q: opts.q().trim() } : {}), filters: { ...(filter.filters ?? {}), ...(opts.extra?.() ?? {}) } };
        const r = await exportTable(dataset, f, opts.prep ? opts.prep(rows) : rows, (purpose) => askStepUp(L, purpose), opts.mine);
        if (r?.truncated) showExportOutcome(L, "cut", exportCutText(r.limit ?? EXPORT_ROW_LIMIT), r.fileName); // phase 3c-1c: stays until read
        else if (r) L.toast(r.rows === null ? `Exported (${r.fileName})` : `Exported ${r.rows} row${r.rows === 1 ? "" : "s"} (${r.fileName})`);
      } catch (e) {
        if (e instanceof ApiError && e.code === EXPORT_FLAGGED) showExportOutcome(L, "flagged", e.message); // phase 3c-1c: the count and where, never a value
        else L.toast(apiMessage(e, "The export could not be made. Try again."), false);
      }
    },
  };
}

/** Phase 3c-1c: what the person must read after an export, in a dialog that stays until closed: an export refused because it held
 *  secret-looking values (sent to a company admin's review), or a file that stopped at the store's row limit. Status: icon and word. */
export function showExportOutcome(L: LayerApi, kind: "flagged" | "cut", text: string, fileName?: string) {
  L.openModal(kind === "flagged" ? "Export refused" : "Export cut short", (close) => (
    <div data-testid={kind === "flagged" ? "export-flagged" : "export-cut"}>
      <p style={{ margin: "0 0 10px" }}>{kind === "flagged" ? <Chip cls="bad" icon="x">Refused: secret-looking values</Chip> : <Chip cls="warn" icon="alert">Warning: cut at the row limit</Chip>}</p>
      <p role="alert" style={{ margin: 0, lineHeight: 1.5 }}>{text}</p>
      {fileName ? <p className="field help" style={{ margin: "8px 0 0" }}>Saved as {fileName}, with the rows up to the limit.</p> : null}
      <LayerFoot><button type="button" className="btn btn-primary" data-focus onClick={close}>OK</button></LayerFoot>
    </div>
  ));
}

/** Opens the step-up prompt; resolves with a token for `purpose`, or null when the person cancels. */
export function askStepUp(L: LayerApi, purpose: string): Promise<string | null> {
  return new Promise((resolve) => {
    let done = false; const finish = (t: string | null) => { if (!done) { done = true; resolve(t); } };
    L.openModal("Confirm it's you", (close) => <StepUpForm purpose={purpose} done={(t) => { finish(t); close(); }} gone={() => finish(null)} />);
  });
}

function StepUpForm({ purpose, done, gone }: { purpose: string; done: (token: string | null) => void; gone: () => void }) {
  const [opt, setOpt] = useState<StepUpOptions | null>(null); const [noFactor, setNoFactor] = useState(""); const [loadErr, setLoadErr] = useState("");
  const [pw, setPw] = useState(""); const [code, setCode] = useState(""); const [err, setErr] = useState(""); const [busy, setBusy] = useState(false);
  const goneRef = useRef(gone); goneRef.current = gone; // eslint-disable-line react-hooks/refs -- the latest callback for the unmount below
  useEffect(() => () => goneRef.current(), []); // closed with Escape or the close icon: the export is cancelled
  useEffect(() => {
    let on = true;
    stepUpOptions(purpose).then((o) => { if (on) setOpt(o); }, (e) => {
      if (!on) return;
      if (e instanceof ApiError && e.code === STEP_UP_NO_FACTOR) setNoFactor(e.message || STEP_UP_NO_FACTOR_MSG); else setLoadErr(apiMessage(e, "Could not start the confirmation."));
    });
    return () => { on = false; };
  }, [purpose]);
  const demo = !!opt?.demoCode;
  const withCode = async (e: React.FormEvent) => {
    e.preventDefault(); if (busy) return;
    if (!/^\d{6}$/.test(code.trim())) { setErr("Enter the 6-digit code."); return; }
    if (!demo && !pw) { setErr("Enter your password."); return; }
    setBusy(true); setErr("");
    try { done(await confirmStepUp(purpose, { method: "totp", password: pw, code: code.trim() })); }
    catch (x) { setErr(apiMessage(x, "Could not confirm. Try again.")); setBusy(false); if (demo) void stepUpOptions(purpose).then(setOpt, () => undefined); }
  };
  const withPasskey = async () => {
    if (!opt?.challenge || !opt.rpId || busy) return; setBusy(true); setErr("");
    try { const assertion = await getAssertion({ challenge: opt.challenge, rpId: opt.rpId, allow: opt.allow ?? [] }); done(await confirmStepUp(purpose, { method: "passkey", assertion })); }
    catch (x) { setErr(x instanceof ApiError ? apiMessage(x, "Your passkey could not be verified. Try again.") : "Your passkey could not be used. Try again, or use your authenticator app."); setBusy(false); void stepUpOptions(purpose).then(setOpt, () => undefined); }
  };
  if (noFactor) return (
    <div data-testid="step-up-no-factor">
      <p role="alert" style={{ margin: 0 }}>{noFactor}</p>
      <LayerFoot><Link className="btn btn-primary" href="/auth">Go to Your account</Link></LayerFoot>
    </div>
  );
  if (loadErr) return <p role="alert" style={{ color: "var(--bad-ink)", margin: 0 }}>{loadErr}</p>;
  if (!opt) return <p style={{ color: "var(--muted)", margin: 0 }}>Preparing the confirmation…</p>;
  return (
    <form onSubmit={withCode} noValidate data-testid="step-up">
      <p style={{ margin: "0 0 12px", lineHeight: 1.5 }}>Your company asks for a fresh confirmation before this export. Confirm it&apos;s you to continue: the confirmation works once, for this export only, within 5 minutes.</p>
      {demo ? <DemoCodeNotice heading="Demo account." statement="Demo accounts have no authenticator app. Your code for this export:" code={opt.demoCode!} /> : null}
      {opt.totp ? (
        <>
          {!demo ? <div className="field"><label htmlFor="su-x-pw">Password</label><input className="input" id="su-x-pw" type="password" autoComplete="current-password" value={pw} onChange={(e) => { setPw(e.target.value); setErr(""); }} /></div> : null}
          <div className="field"><label htmlFor="su-x-code">Authentication code</label><input className="input" id="su-x-code" inputMode="numeric" autoComplete="one-time-code" maxLength={6} value={code}
            onChange={(e) => { setCode(e.target.value.replace(/\D/g, "")); setErr(""); }} aria-invalid={!!err} aria-describedby="su-x-err" data-focus /></div>
        </>
      ) : null}
      <p className="field help" id="su-x-err" role="alert" style={{ color: "var(--bad-ink)", display: err ? "block" : "none" }}>{err}</p>
      <LayerFoot>
        <button type="button" className="btn btn-secondary" onClick={() => done(null)}>Cancel</button>
        {opt.passkey && passkeysSupported() ? <button type="button" className="btn btn-secondary" disabled={busy} onClick={withPasskey}>Use a passkey</button> : null}
        {opt.totp ? <button type="button" className="btn btn-primary" disabled={busy} onClick={(e) => withCode(e as unknown as React.FormEvent)}>Confirm and export</button> : null}
      </LayerFoot>
    </form>
  );
}
