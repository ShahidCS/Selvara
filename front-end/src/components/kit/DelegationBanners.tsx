/* WS1: delegation of approvals, across the app. While the signed-in person has handed their approver slot to someone, a banner says to whom
   and until when, with End delegation (a fresh step-up, as everywhere: the server refuses without it); while they cover someone else's
   approvals, a banner says whose and until when. Each banner can be dismissed for this browser session (it comes back after an extension, or
   in a new session). Display only: the server decides who may act (server/ws/delegation.ts). Status is never colour alone: an icon and a
   word ("Delegated", "Covering"). Also here: the step-up prompt's words for each delegation change, shared with Your account › Out of office
   & delegation. */
import { useEffect, useState } from "react";
import Link from "next/link";
import { Chip, Icon, When } from "@/components/ui";
import { withStepUp, type StepUpCopy } from "@/components/kit/StepUpPrompt";
import { apiMessage } from "@/components/kit/serverRequests";
import type { LayerApi } from "@/hooks/useLayer";
import { useLayer } from "@/hooks/useLayer";
import { DELEGATION_PAGE } from "@/lib/accountSections";
import { givenBy, givenTo, type Delegation } from "@/lib/delegation";
import { DELEGATION_STEP_UP } from "@/lib/rulesWs";
import { getActor } from "@/lib/sod";
import { useData } from "@/lib/store";
import { revokeDelegation } from "@/services/delegation";

/** The step-up prompt's words for each delegation change. */
export const DELEGATION_STEP_UP_COPY: Record<"create" | "extend" | "end", StepUpCopy> = {
  create: { intro: "Delegating your approvals needs a fresh confirmation. Confirm it's you to continue: the confirmation works once, for this delegation only, within 5 minutes.", demo: "Demo accounts have no authenticator app. Your code for this change:", confirm: "Confirm and delegate" },
  extend: { intro: "Extending a delegation needs a fresh confirmation. Confirm it's you to continue: the confirmation works once, for this change only, within 5 minutes.", demo: "Demo accounts have no authenticator app. Your code for this change:", confirm: "Confirm and extend" },
  end: { intro: "Ending a delegation needs a fresh confirmation. Confirm it's you to continue: the confirmation works once, for this change only, within 5 minutes.", demo: "Demo accounts have no authenticator app. Your code for this change:", confirm: "Confirm and end" },
};
/** Ends a delegation after a fresh step-up; says what happened. Resolves true when it ended. */
export async function endDelegation(L: LayerApi, id: string): Promise<boolean> {
  try {
    const d = await withStepUp(L, DELEGATION_STEP_UP.end, DELEGATION_STEP_UP_COPY.end, (token) => revokeDelegation(id, token));
    if (!d) return false;
    L.toast("Delegation ended"); return true;
  } catch (e) { L.toast(apiMessage(e, "Could not end the delegation"), false); return false; }
}

/* ---------- dismissed for this browser session (sessionStorage: this tab only, never sent anywhere) ---------- */
const KEY = "selvara.delegationBanners";
const keyOf = (kind: "out" | "in", d: Delegation) => `${kind}:${d.id}:${d.until}`; // an extension shows it again
function readDismissed(): string[] {
  try { const v = JSON.parse(sessionStorage.getItem(KEY) || "[]"); return Array.isArray(v) ? v.filter((x): x is string => typeof x === "string").slice(-50) : []; } catch { return []; }
}
function writeDismissed(list: string[]) { try { sessionStorage.setItem(KEY, JSON.stringify(list.slice(-50))); } catch { /* storage off: it shows again on the next page */ } }

/** The banners for the signed-in person (nothing when they neither gave nor received a live delegation). */
export function DelegationBanners() {
  useData(); const L = useLayer();
  const [dismissed, setDismissed] = useState<string[]>(readDismissed);
  const [, tick] = useState(0);
  useEffect(() => { const t = setInterval(() => tick((n) => n + 1), 60_000); return () => clearInterval(t); }, []); // a delegation that runs out goes away
  const me = getActor();
  const out = givenBy(me.name); const ins = givenTo(me.name);
  const hide = (k: string) => { const next = [...dismissed, k]; setDismissed(next); writeDismissed(next); };
  const showOut = out && !dismissed.includes(keyOf("out", out));
  const showIn = ins.filter((d) => !dismissed.includes(keyOf("in", d)));
  if (!showOut && !showIn.length) return null;
  return (
    <>
      {showOut ? (
        <div className="banner info deleg-banner" role="status" data-testid="delegation-banner-out">
          <Chip cls="info" icon="swap">Delegated</Chip>
          <span className="deleg-banner-text">Your approvals are delegated to <b>{out.to}</b> until <When at={out.until} />.</span>
          <span className="deleg-banner-acts">
            <Link className="btn btn-ghost sm" href={DELEGATION_PAGE}>Manage</Link>
            <button type="button" className="btn btn-secondary sm" onClick={() => void endDelegation(L, out.id)}><Icon name="x" />End delegation</button>
            <button type="button" className="icon-btn" aria-label="Dismiss the delegation banner for this session" title="Dismiss for this session" onClick={() => hide(keyOf("out", out))}><Icon name="x" /></button>
          </span>
        </div>
      ) : null}
      {showIn.map((d) => (
        <div key={d.id} className="banner info deleg-banner" role="status" data-testid="delegation-banner-in">
          <Chip cls="info" icon="user">Covering</Chip>
          <span className="deleg-banner-text">You are covering <b>{d.from}</b>&apos;s approvals until <When at={d.until} />.</span>
          <span className="deleg-banner-acts">
            <Link className="btn btn-ghost sm" href={DELEGATION_PAGE}>Details</Link>
            <button type="button" className="icon-btn" aria-label={`Dismiss the banner about ${d.from}'s approvals for this session`} title="Dismiss for this session" onClick={() => hide(keyOf("in", d))}><Icon name="x" /></button>
          </span>
        </div>
      ))}
    </>
  );
}
