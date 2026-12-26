import { useEffect, useState } from "react";
import { Chip, Icon, Skeleton, Table } from "@/components/ui";
import { apiMessage, utcMin } from "@/components/kit/serverRequests";
import type { RunResult } from "@/lib/schedulerRun";
import { ELEVATE_TEXT, type ElevationState } from "@/components/kit/admin/ServerElevation";
import { LayerFoot } from "@/components/shell/LayerProvider";
import { useLayer } from "@/hooks/useLayer";
import { bumpData, useData } from "@/lib/store";
import { apiFetch } from "@/services/http";

/* BP-011: the scheduler's last completed runs and their result (server/scheduler.ts, migration 0047). Read only: job names and counts. */
interface JobsView { status: RunResult; finishedAt: number | null; dailyAt: number | null; companies: number; ran: number; failed: { name: string; failed: number }[]; left?: { name: string; left: number }[]; chains?: Chain[] }
/** BP-032: an audit chain the daily check found broken, until two super admins record its repair (server/auditChainJob.ts). */
interface Chain { scope: string; companyRef: string; n: number; reason: string; at: number; pending: boolean }
const MIN = 15;
const CHIP: Record<RunResult, [string, string, string]> = { ok: ["ok", "check", "Completed"], failed: ["bad", "alert", "Failed or incomplete"], late: ["bad", "clock", "Late"], "never run": ["neutral", "dot", "Never run"] };

export function ApiJobs({ s }: { s: ElevationState }) {
  const v = useData(); const L = useLayer(); const lock = s.locked ? ELEVATE_TEXT : undefined;
  const [j, setJ] = useState<JobsView | null>(null); const [err, setErr] = useState("");
  useEffect(() => { let on = true; apiFetch<JobsView>("/admin/jobs").then((x) => { if (on) { setJ(x); setErr(""); } }, (e) => { if (on) setErr(apiMessage(e, "Could not load the scheduled jobs")); }); return () => { on = false; }; }, [v]);
  const [cls, icon, label] = CHIP[j?.status ?? "never run"];
  return (
    <section className="card" aria-labelledby="jobs-h">
      <div className="c-head"><h2 id="jobs-h">Scheduled jobs</h2></div>
      <div className="c-body" style={{ display: "flex", flexDirection: "column", gap: 10 }}>
        <p className="field help" style={{ margin: 0 }}>Reminders, expiries and reviews in every company run on a schedule, and every audit chain is verified each day and in full each week. When a job fails, or a run has no time for every company, every platform super admin is told by email and in the app. The daily jobs are late when they have not completed in the last 26 hours.</p>
        {err ? <p className="errmsg errmsg-inherit" role="alert" style={{ margin: 0 }}><Icon name="alert" /><span>{err}</span></p> : !j ? <Skeleton /> : (
          <>
            <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center" }}>
              <Chip cls={cls} icon={icon}>{label}</Chip>
              <span className="field help" style={{ margin: 0 }}>{j.finishedAt === null ? "No run has completed yet." : `Last run completed ${utcMin(j.finishedAt)}: ${j.ran} job${j.ran === 1 ? "" : "s"}, ${j.companies} compan${j.companies === 1 ? "y" : "ies"}.${j.dailyAt === null ? " The daily jobs have not completed a run yet." : j.dailyAt === j.finishedAt ? "" : ` Daily jobs last completed ${utcMin(j.dailyAt)}.`}`}</span>
            </div>
            {(j.left ?? []).map((x) => <p key={x.name} className="field help" style={{ margin: 0 }}><Icon name="clock" /> {x.name}: {x.left} not finished within the time limit. A later run continues them.</p>)}
            {j.failed.length ? (
              <div style={{ margin: "0 -16px" }}>
                <Table cols={[{ t: "Failed job" }, { t: "Failures", r: true }]}>
                  {j.failed.map((x) => <tr key={x.name}><td className="strong">{x.name}</td><td className="num r">{x.failed}</td></tr>)}
                </Table>
              </div>
            ) : null}
            {j.chains?.length ? (
              <>
                <p className="field help" style={{ margin: 0 }}>These audit chains do not verify. They stay failed until one super admin records the repair and a second one approves it, even if they verify again. An altered or missing entry that cannot be restored keeps the job failed until the platform&apos;s owner decides how to treat it.</p>
                <div style={{ margin: "0 -16px" }}>
                  <Table cols={[{ t: "Broken audit chain" }, { t: "Entry", r: true }, { t: "Reason" }, { t: "First found" }, { t: "" }]}>
                    {j.chains.map((x) => (
                      <tr key={x.scope}>
                        <td className="strong">{x.companyRef}</td><td className="num r">{x.n}</td><td>{x.reason}</td><td className="num">{utcMin(x.at)}</td>
                        <td className="r">{x.pending ? <Chip cls="warn" icon="clock">Awaiting approval</Chip> : s.canElevate
                          ? <button className="btn btn-secondary sm" disabled={!!lock} title={lock} aria-label={`Record repair: ${x.companyRef}`} onClick={() => L.openModal("Record audit chain repair", (close) => <Repair x={x} close={close} />)}><Icon name="check" />Record repair</button> : null}</td>
                      </tr>
                    ))}
                  </Table>
                </div>
              </>
            ) : null}
          </>
        )}
      </div>
    </section>
  );
}

export function Repair({ x, close }: { x: Chain; close: () => void }) {
  const L = useLayer(); const [reason, setReason] = useState(""); const [ticket, setTicket] = useState(""); const [err, setErr] = useState(""); const [busy, setBusy] = useState(false);
  const go = async () => {
    if (busy) return; if (reason.trim().length < MIN) { setErr(`Give a reason of at least ${MIN} characters.`); return; }
    setBusy(true);
    try { await apiFetch(`/admin/audit-chains/${encodeURIComponent(x.scope)}/clear`, { method: "POST", body: JSON.stringify({ reason, ticket }) }); bumpData(); close(); L.toast("Requested. A second platform super admin approves it in Platform requests"); }
    catch (e) { setErr(apiMessage(e, "Could not ask to record the repair")); setBusy(false); }
  };
  return (
    <>
      <p style={{ margin: "0 0 10px" }}>The audit chain of <strong>{x.companyRef}</strong> does not verify at entry <span className="num">{x.n}</span>.</p>
      <div className="field"><label htmlFor="ch-reason">What was found and how it was repaired (at least {MIN} characters)</label><textarea className="input" id="ch-reason" data-focus rows={3} maxLength={300} style={{ resize: "vertical" }} placeholder="For example: entry restored from the backup of the day before" value={reason} onChange={(e) => { setReason(e.target.value); setErr(""); }} aria-invalid={!!err} aria-describedby={err ? "ch-err" : undefined} /></div>
      <div className="field"><label htmlFor="ch-ticket">Ticket</label><input className="input num" id="ch-ticket" maxLength={12} placeholder="SEC-123" value={ticket} onChange={(e) => { setTicket(e.target.value); setErr(""); }} /></div>
      <p className="field help errmsg" id="ch-err" role="alert" style={{ display: err ? "flex" : "none" }}><Icon name="alert" /><span>{err}</span></p>
      <p className="field help">Once a second super admin approves, the next daily run verifies the whole chain again. Record a repair only once the entry is restored: a chain that still has the altered or missing entry is recorded as broken again. If the entry cannot be restored, the job stays failed until the platform&apos;s owner decides how to treat it.</p>
      <LayerFoot><button className="btn btn-secondary" onClick={close}>Cancel</button><button className="btn btn-primary" disabled={busy} onClick={go}>Ask to record the repair</button></LayerFoot>
    </>
  );
}
