import { useEffect, useRef, useState, type FormEvent } from "react";
import Link from "next/link";
import { Empty, FormActions, FormSection, Page, Switch } from "@/components/ui";
import { useLayer } from "@/hooks/useLayer";
import { useUnsavedGuard } from "@/hooks/useUnsavedGuard";
import { uiMessage } from "@/lib/grcSod";
import { INC_ID, LIMITS, PERSONAL_DATA, PERSONAL_DATA_LABEL, incPathFor, incWorkPath, opensIncidents, reportBlock, reportInputBlock, textBlock, type PersonalData } from "@/lib/incidents";
import { useGo } from "@/lib/route";
import { bumpData, useApp } from "@/lib/store";
import { useZone } from "@/lib/timeZone";
import { reportIncident } from "@/services/incidents";
import { momentMs, momentOf, sameMoment } from "../lib/moment";
import { ErrorText, MomentField, Req, TextField } from "./fields";
import type { Back } from "./IncidentPage";

/** Reporting an incident: every internal role from My Work, and "New incident" in the module. `?followUpOf=INC-n`: a follow-up of one that ended. */
export function ReportIncidentPage({ back, from }: { back: Back; from: "work" | "module" }) {
  const role = useApp((s) => s.role); const L = useLayer(); const go = useGo(); const tz = useZone();
  const [followUpOf] = useState(() => { const v = typeof window === "undefined" ? null : new URLSearchParams(window.location.search).get("followUpOf"); return v && INC_ID.test(v) ? v : null; });
  const [title, setTitle] = useState(""); const [description, setDescription] = useState(""); const [start] = useState(() => momentOf(Date.now(), tz)); const [noticed, setNoticed] = useState(start); const [personalData, setPersonalData] = useState<PersonalData>("unknown"); const [restricted, setRestricted] = useState(false);
  const [err, setErr] = useState(""); const [busy, setBusy] = useState(false); const first = useRef<HTMLFormElement>(null);
  const { allowLeave } = useUnsavedGuard(!busy && !!(title.trim() || description.trim() || restricted || personalData !== "unknown" || !sameMoment(noticed, start)), L);
  useEffect(() => { first.current?.querySelector("input")?.focus(); }, []);
  const name = followUpOf ? "Report a follow-up" : from === "module" ? "New incident" : "Report an incident"; const no = reportBlock(role);
  if (no) return <Page title={name} back={back}><Empty icon="lock" title="You cannot do this">{no}</Empty></Page>;
  const at = momentMs(noticed, tz);
  const badTitle = !!textBlock("", title, LIMITS.title), badText = !!textBlock("", description, LIMITS.description);
  const submit = async (e: FormEvent) => {
    e.preventDefault(); const body = { title: title.trim(), description: description.trim(), noticedAt: at, personalData, restricted };
    const bad = reportInputBlock(body, Date.now()); if (bad) { setErr(bad); document.getElementById(badTitle ? "rp-title" : badText ? "rp-desc" : "rp-at")?.focus(); return; }
    setErr(""); setBusy(true);
    try { const a = await reportIncident(followUpOf ? { ...body, followUpOf } : body); allowLeave(); L.toast(a.text); bumpData(); go(from === "module" && opensIncidents(role) ? incPathFor(role, a.id) : incWorkPath(a.id)); } catch (x) { setBusy(false); setErr(uiMessage(x)); }
  };
  return (
    <Page title={name} back={back} sub="Report it as soon as you can. You do not have to be sure.">
      <div className="scroll rec-scroll">
        <form ref={first} className="rec-form" onSubmit={submit} noValidate>
          {followUpOf ? <div className="banner info" role="note">This follows up <Link href={from === "module" ? incPathFor(role, followUpOf) : incWorkPath(followUpOf)}>{followUpOf}</Link>, which has ended. The two stay connected.</div> : null}
          <ErrorText id="rp-err" text={err} />
          <FormSection n={1} title="What happened" note="In your own words.">
            <TextField id="rp-title" label="Title" oneLine required limit={LIMITS.title} placeholder="e.g. Laptop left on a train" value={title} onChange={(v) => { setTitle(v); setErr(""); }} invalid={!!err && badTitle} errorId="rp-err" />
            <TextField id="rp-desc" label="What happened" required rows={6} limit={LIMITS.description} value={description} onChange={(v) => { setDescription(v); setErr(""); }} invalid={!!err && !badTitle && badText} errorId="rp-err" help="What you saw, what was affected and what you already did. Leave out passwords and the names of people affected." />
            <MomentField id="rp-at" label="When did you notice it?" required value={noticed} onChange={(m) => { setNoticed(m); setErr(""); }} invalid={!!err && !badTitle && !badText} errorId="rp-err" />
          </FormSection>
          <FormSection n={2} title="Who could be affected" note="A first guess is enough.">
            <fieldset style={{ border: 0, padding: 0, margin: 0, minWidth: 0 }}>
              <legend className="flab" style={{ padding: 0, marginBottom: 4 }}>Could personal data be involved?<Req /></legend>
              <div style={{ display: "flex", flexWrap: "wrap", gap: "4px 20px" }}>{PERSONAL_DATA.map((v) => <label key={v} style={{ display: "flex", gap: 8, alignItems: "center", minHeight: 32, cursor: "pointer" }}><input type="radio" name="rp-pd" checked={personalData === v} onChange={() => setPersonalData(v)} /><span>{PERSONAL_DATA_LABEL[v]}</span></label>)}</div>
              <p className="field help" style={{ margin: "4px 0 0" }}>Personal data is anything about a person: a name, an email address, a photo, a customer number.</p>
            </fieldset>
            <Switch id="rp-conf" label="Keep this confidential" hint="Only Company Admins see it at first. Use it when it concerns a colleague." checked={restricted} onChange={setRestricted} />
          </FormSection>
          <FormActions>
            <button type="button" className="btn btn-secondary" onClick={() => go(back.href)}>Cancel</button>
            <button type="submit" className="btn btn-primary" disabled={busy} aria-busy={busy || undefined}>{from === "module" && !followUpOf ? "Create incident" : "Send report"}</button>
          </FormActions>
        </form>
      </div>
    </Page>
  );
}
