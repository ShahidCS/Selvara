import { useEffect, useState } from "react";
import * as auth from "@/services/authApi";
import { LOST } from "./authCopy";

/** What to do, shown in place. The contact is the operator's own, or the one in the company's agreement when none is published. */
export function LostHelp({ email }: { email: string | null }) {
  return (
    <>
      <p className="field help" style={{ margin: "0 0 6px" }}>{LOST.member}</p>
      <p className="field help" style={{ margin: "0 0 6px" }}>{LOST.admin} {email ? <>{LOST.at} <a href={`mailto:${email}`}>{email}</a></> : LOST.agreement}. {LOST.next}</p>
    </>
  );
}
/** "Lost your authenticator and recovery codes?" under a form that asks for one of them. */
export function LostSecondStep() {
  const [open, setOpen] = useState(false); const [email, setEmail] = useState<string | null>(null);
  useEffect(() => { let on = true; if (open) void auth.supportContact().then((x) => { if (on) setEmail(x); }); return () => { on = false; }; }, [open]);
  return (
    <>
      <div className="auth-links"><button type="button" className="linkbtn inline" aria-expanded={open} aria-controls="lost-help" onClick={() => setOpen((v) => !v)}>{LOST.ask}</button></div>
      <section id="lost-help" aria-label={LOST.h} aria-live="polite" hidden={!open} style={{ marginTop: 8 }}>{open ? <LostHelp email={email} /> : null}</section>
    </>
  );
}
