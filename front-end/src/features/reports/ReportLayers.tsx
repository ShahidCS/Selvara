import { FormMessage, SelectList } from "@/components/ui";
import { useRef, useState } from "react";
import { LayerFoot } from "@/hooks/useLayer";
import type { LayerApi } from "@/components/shell/LayerProvider";
import { DATA } from "@/lib/data";
import { bumpData } from "@/lib/store";
import { clampText } from "@/lib/security";
import { REPORT_FREQ, SCHED_PACKS } from "@/lib/trustData";
import { API_ON } from "@/lib/rbac";
import { companyDomainBlock, normalDomain, recipientsBlock } from "@/lib/rulesWs";
import * as svc from "@/features/reports/services/reports";
import { attempt } from "@/components/kit/sodKit";
import { runPack } from "@/components/kit/TableExport";
import { packOf } from "@/lib/reportPacks";


/* ---- schedule a report (source reportSchedule / reportDoSchedule) ---- */
interface ScheduleDraft { freq: string; day: string; custom: string; recip: string; reason: string }
export function ScheduleForm({ L, initial, draft }: { L: LayerApi; /** Preselects this stored report. */ initial?: string; /** What was typed before the confirmation took the form's place. */ draft?: ScheduleDraft }) {
  const [name, setName] = useState(initial && DATA.reports.some((r) => r.name === initial) ? initial : DATA.reports[0]?.name ?? "");
  const [freq, setFreq] = useState(draft?.freq ?? "Monthly");
  const [day, setDay] = useState(draft?.day ?? ""); const [custom, setCustom] = useState(draft?.custom ?? ""); const [recip, setRecip] = useState(draft?.recip ?? ""); const [reason, setReason] = useState(draft?.reason ?? "");
  const [recipErr, setRecipErr] = useState(""); const recipRef = useRef<HTMLInputElement>(null);
  const ext = svc.externalRecipients(recip);
  const replacesExternal = API_ON && !!SCHED_PACKS.find((p) => p.name === name)?.external && !ext.length;
  const block = svc.reportBlock(name);
  const submit = () => attempt(L, async () => {
    // enum checks: pack must be a stored report, frequency one of REPORT_FREQ
    const pack = packOf(name); if (!pack || !DATA.reports.some((r) => r.name === name) || !REPORT_FREQ.includes(freq)) return;
    const noRecip = recipientsBlock(recip); if (noRecip) { setRecipErr(noRecip); recipRef.current?.focus(); return; } // the service checks it again
    const detail = freq === "Custom" ? clampText(custom, 120) : freq === "On demand" ? "" : clampText(day, 120);
    const rec = { name, freq, detail, recip: clampText(recip, 300), next: freq === "On demand" ? "—" : "Scheduled" };
    // the confirmation takes the form's place: cancelled, or refused after it, the form comes back as it was
    const again = () => L.openModal("Schedule a report", <ScheduleForm L={L} initial={name} draft={{ freq, day, custom, recip, reason }} />); let confirmed = false;
    const out = await runPack(L, pack, (token) => { confirmed = !!token; return svc.saveSchedule(rec, reason, token); }).catch((e) => { if (confirmed) again(); throw e; });
    if (!out) { again(); return; }
    if (out.pending) { L.closeLayer(); L.toast("External distribution needs approval from a different admin"); bumpData(); return; }
    L.closeLayer(); L.toast("Report schedule saved"); bumpData();
  });
  return (
    <>
      <div>
        <div className="field"><label htmlFor="rs-name">Report pack</label><SelectList className="select" id="rs-name" aria-describedby={block ? "rs-name-err" : undefined} value={name} onChange={(e) => setName(e.target.value)}>{DATA.reports.map((r) => <option key={r.name}>{r.name}</option>)}</SelectList></div>
        {block ? <FormMessage id="rs-name-err">{block}</FormMessage> : null}
        <div className="grid2" style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 10 }}>
          <div className="field"><label htmlFor="rs-freq">Frequency</label><SelectList className="select" id="rs-freq" value={freq} onChange={(e) => setFreq(e.target.value)}>{REPORT_FREQ.map((f) => <option key={f}>{f}</option>)}</SelectList></div>
          {/* one field for when it is sent: "Send on" for a fixed frequency, "Custom schedule" for Custom, none for On demand */}
          {freq === "Custom" ? <div className="field" id="rs-custom-wrap"><label htmlFor="rs-custom">Custom schedule</label><input className="input" id="rs-custom" maxLength={120} placeholder="e.g. Every 6 weeks" value={custom} onChange={(e) => setCustom(e.target.value)} /></div>
            : freq === "On demand" ? null
            : <div className="field" id="rs-day-wrap"><label htmlFor="rs-day">Send on</label><input className="input" id="rs-day" maxLength={120} placeholder="e.g. 1st of month, Monday 09:00" value={day} onChange={(e) => setDay(e.target.value)} /></div>}
        </div>
        <div className="field"><label htmlFor="rs-recip">Recipients <span style={{ color: "var(--bad-ink)" }} aria-hidden="true">*</span></label><input ref={recipRef} className="input" id="rs-recip" maxLength={300} placeholder="e.g. Board, Risk Committee, auditor@firm.example" value={recip} onChange={(e) => { setRecip(e.target.value); setRecipErr(""); }} aria-required="true" aria-invalid={!!recipErr || undefined} aria-describedby={recipErr ? "rs-recip-err" : undefined} />
          {recipErr ? <FormMessage id="rs-recip-err">{recipErr}</FormMessage> : null}</div>
        <p className="field help">Packs are generated as draft and require review before distribution.</p>
        {ext.length ? <p className="field help" role="status">{API_ON ? `Recipients outside your company's verified email domains (${ext.join(", ")}) need a different admin's approval before the schedule starts.` : `External recipient${ext.length > 1 ? "s" : ""} (${ext.join(", ")}): this schedule starts only after a different admin approves it.`}</p> : null}
        {replacesExternal ? <div className="field"><label htmlFor="rs-reason">Reason for replacing the external distribution (at least 10 characters)</label><input className="input" id="rs-reason" maxLength={300} value={reason} onChange={(e) => setReason(e.target.value)} /></div> : null}
        {API_ON ? <p className="field help">Email delivery starts once your administrator sets up email; until then generate packs here and share them yourself.</p> : null}
      </div>
      <LayerFoot><button className="btn btn-secondary" onClick={() => L.closeLayer()}>Cancel</button><button className="btn btn-primary" disabled={!!block} title={block ?? undefined} onClick={submit}>Save schedule</button></LayerFoot>
    </>
  );
}

/* ---- GAP-092: ask to verify a company email domain (a different Company Admin approves it) ---- */
export function DomainRequestForm({ L }: { L: LayerApi }) {
  const [domain, setDomain] = useState(""); const [err, setErr] = useState(""); const ref = useRef<HTMLInputElement>(null);
  const submit = () => attempt(L, async () => {
    const no = companyDomainBlock(normalDomain(domain)); if (no) { setErr(no); ref.current?.focus(); return; } // the service and the server check it again
    const out = await svc.requestDomain(domain);
    L.closeLayer(); L.toast(`${out.domain} needs approval from a different Company Admin`); bumpData();
  });
  return (
    <>
      <div>
        <div className="field"><label htmlFor="rd-domain">Domain <span style={{ color: "var(--bad-ink)" }} aria-hidden="true">*</span></label><input ref={ref} className="input" id="rd-domain" data-focus maxLength={253} placeholder="e.g. example.com" value={domain} onChange={(e) => { setDomain(e.target.value); setErr(""); }} aria-invalid={!!err} aria-describedby={err ? "rd-err" : "rd-help"} />
          {err ? <FormMessage id="rd-err">{err}</FormMessage> : <p className="field help" id="rd-help">Only a domain your company controls. Public mail providers are never a company domain.</p>}</div>
        <p className="field help">Once a different Company Admin approves it, a pack sent only to addresses on this domain (or to groups such as Board) starts without a second approval.</p>
      </div>
      <LayerFoot><button className="btn btn-secondary" onClick={() => L.closeLayer()}>Cancel</button><button className="btn btn-primary" onClick={submit}>Request verification</button></LayerFoot>
    </>
  );
}

/* ---- GAP-092: remove a verified company email domain (immediate; schedules sent there are held) ---- */
export function DomainRemoveForm({ L, domain }: { L: LayerApi; domain: string }) {
  const [reason, setReason] = useState(""); const [err, setErr] = useState("");
  const submit = () => attempt(L, async () => {
    if (reason.trim().length < 10) { setErr("Give a reason of at least 10 characters."); document.getElementById("rd-rm-reason")?.focus(); return; }
    const out = await svc.removeDomain(domain, reason);
    L.closeLayer(); L.toast(out.held.length ? `${domain} removed; ${out.held.length} schedule${out.held.length === 1 ? " is" : "s are"} held until scheduled again` : `${domain} removed`); bumpData();
  });
  return (
    <>
      <div>
        <p className="field help">Addresses on {domain} will count as outside the company. Schedules sending there are held, and not sent, until they are scheduled again with a different admin&apos;s approval. Removing it is recorded with your reason.</p>
        <div className="field"><label htmlFor="rd-rm-reason">Reason <span style={{ color: "var(--bad-ink)" }} aria-hidden="true">*</span></label><input className="input" id="rd-rm-reason" data-focus maxLength={300} value={reason} onChange={(e) => { setReason(e.target.value); setErr(""); }} aria-invalid={!!err} aria-describedby={err ? "rd-rm-err" : undefined} />
          {err ? <FormMessage id="rd-rm-err">{err}</FormMessage> : null}</div>
      </div>
      <LayerFoot><button className="btn btn-secondary" onClick={() => L.closeLayer()}>Cancel</button><button className="btn btn-danger" onClick={submit}>Remove domain</button></LayerFoot>
    </>
  );
}

/* ---- confirm before removing an internal schedule (removal cannot be undone from here) ---- */
export function ConfirmRemoveSchedule({ L, i, run }: { L: LayerApi; i: number; run: () => void }) {
  const r = SCHED_PACKS[i];
  return (
    <>
      <div><p style={{ margin: 0 }}>Remove the {r?.freq.toLowerCase()} schedule for <strong>{r?.name}</strong>{r?.recip && r.recip !== "—" ? <> sent to {r.recip}</> : null}? It will no longer be generated or sent. You can schedule it again later.</p></div>
      <LayerFoot><button className="btn btn-secondary" onClick={() => L.closeLayer()}>Cancel</button><button className="btn btn-danger" data-focus onClick={() => { L.closeLayer(); run(); }}>Remove schedule</button></LayerFoot>
    </>
  );
}

/* ---- remove a schedule that sends outside the company (production): a reason is recorded ---- */
export function RemoveScheduleForm({ L, i }: { L: LayerApi; i: number }) {
  const [reason, setReason] = useState("");
  const r = SCHED_PACKS[i];
  const submit = () => attempt(L, async () => {
    await svc.removeSchedule(i, reason); L.closeLayer(); L.toast("Schedule removed"); bumpData();
  });
  return (
    <>
      <div>
        <p className="field help">{r?.name} is sent to {r?.recip}. Removing it is recorded with your reason.</p>
        <div className="field"><label htmlFor="rs-rm-reason">Reason (at least 10 characters)</label><input className="input" id="rs-rm-reason" data-focus maxLength={300} value={reason} onChange={(e) => setReason(e.target.value)} /></div>
      </div>
      <LayerFoot><button className="btn btn-secondary" onClick={() => L.closeLayer()}>Cancel</button><button className="btn btn-danger" onClick={submit}>Remove schedule</button></LayerFoot>
    </>
  );
}
