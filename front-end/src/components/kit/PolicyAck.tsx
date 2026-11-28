/* Acknowledging a policy (B2-14): the published text opens first and the acknowledgement is recorded only from under it, so the evidence says the
   person had the text in front of them. A version with no text cannot be acknowledged, and the dialog says why. Used by My Work (Published
   policies) and the policy page; `run` records the acknowledgement (the service checks it again) and returns the toast. */
import { useState } from "react";
import type { LayerApi } from "@/components/shell/LayerProvider";
import { LayerFoot, useLayer } from "@/components/shell/LayerProvider";
import { uiMessage } from "@/lib/grcSod";
import { bumpData } from "@/lib/store";

interface AckOpts { name: string; ver: string; text: string; owner?: string; run: () => Promise<string> }

function AckBody(o: AckOpts) {
  const L = useLayer(); const [err, setErr] = useState(""); const [busy, setBusy] = useState(false);
  const text = o.text.trim();
  const why = text ? "" : `No text has been written for v${o.ver}, so it cannot be acknowledged yet.${o.owner ? ` Ask the policy owner, ${o.owner}.` : ""}`;
  const go = async () => {
    if (why || busy) return;
    setBusy(true);
    try { const msg = await o.run(); L.closeLayer(); L.toast(msg); bumpData(); }
    catch (e) { setErr(uiMessage(e)); setBusy(false); }
  };
  return (
    <>
      {text ? (
        // the text takes the first focus, so a keyboard or screen-reader user starts with it (and can scroll it) before reaching Acknowledge
        <div role="document" aria-label={`${o.name}, v${o.ver}`} tabIndex={0} data-focus style={{ whiteSpace: "pre-wrap", lineHeight: 1.55, maxWidth: "75ch" }}>{text}</div>
      ) : <p className="field help" id="pa-why" style={{ margin: 0 }}>{why}</p>}
      {text ? <p className="field help" style={{ margin: "14px 0 0" }}>Acknowledging records, with today&apos;s date, that you have read and understood v{o.ver}.</p> : null}
      <p className="field help" id="pa-err" role="alert" style={{ color: "var(--bad-ink)", display: err ? "block" : "none" }}>{err}</p>
      <LayerFoot>
        <button className="btn btn-secondary" data-focus={text ? undefined : ""} onClick={() => L.closeLayer()}>Cancel</button>
        <button className="btn btn-primary" disabled={!!why || busy} aria-describedby={why ? "pa-why" : undefined} onClick={go}>Acknowledge</button>
      </LayerFoot>
    </>
  );
}

/** Opens the policy text with Acknowledge under it. */
export function openPolicyAck(L: LayerApi, o: AckOpts) {
  L.openModal(`Acknowledge ${o.name} v${o.ver}?`, <AckBody {...o} />, undefined, { wide: true });
}
