import { useEffect, useState } from "react";
import { Chip, Icon, Skeleton, Table } from "@/components/ui";
import { apiMessage, utcMin } from "@/components/kit/serverRequests";
import type { RunResult } from "@/lib/schedulerRun";
import { useData } from "@/lib/store";
import { apiFetch } from "@/services/http";

/* BP-011: the scheduler's last completed runs and their result (server/scheduler.ts, migration 0047). Read only: job names and counts. */
interface JobsView { status: RunResult; finishedAt: number | null; dailyAt: number | null; companies: number; ran: number; failed: { name: string; failed: number }[]; left?: { name: string; left: number }[] }
const CHIP: Record<RunResult, [string, string, string]> = { ok: ["ok", "check", "Completed"], failed: ["bad", "alert", "Failed jobs"], late: ["bad", "clock", "Late"], "never run": ["neutral", "dot", "Never run"] };

export function ApiJobs() {
  const v = useData();
  const [j, setJ] = useState<JobsView | null>(null); const [err, setErr] = useState("");
  useEffect(() => { let on = true; apiFetch<JobsView>("/admin/jobs").then((x) => { if (on) { setJ(x); setErr(""); } }, (e) => { if (on) setErr(apiMessage(e, "Could not load the scheduled jobs")); }); return () => { on = false; }; }, [v]);
  const [cls, icon, label] = CHIP[j?.status ?? "never run"];
  return (
    <section className="card" aria-labelledby="jobs-h">
      <div className="c-head"><h2 id="jobs-h">Scheduled jobs</h2></div>
      <div className="c-body" style={{ display: "flex", flexDirection: "column", gap: 10 }}>
        <p className="field help" style={{ margin: 0 }}>Reminders, expiries and reviews in every company run on a schedule, and every audit chain is verified each day and in full each week. When a job fails, every platform super admin is told by email and in the app. The daily jobs are late when they have not completed in the last 26 hours.</p>
        {err ? <p className="errmsg errmsg-inherit" role="alert" style={{ margin: 0 }}><Icon name="alert" /><span>{err}</span></p> : !j ? <Skeleton /> : (
          <>
            <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center" }}>
              <Chip cls={cls} icon={icon}>{label}</Chip>
              <span className="field help" style={{ margin: 0 }}>{j.finishedAt === null ? "No run has completed yet." : `Last run completed ${utcMin(j.finishedAt)}: ${j.ran} job${j.ran === 1 ? "" : "s"}, ${j.companies} compan${j.companies === 1 ? "y" : "ies"}.${j.dailyAt === null ? " The daily jobs have not completed a run yet." : j.dailyAt === j.finishedAt ? "" : ` Daily jobs last completed ${utcMin(j.dailyAt)}.`}`}</span>
            </div>
            {(j.left ?? []).map((x) => <p key={x.name} className="field help" style={{ margin: 0 }}><Icon name="clock" /> {x.name}: {x.left} not finished within its time limit. The next daily run continues them.</p>)}
            {j.failed.length ? (
              <div style={{ margin: "0 -16px" }}>
                <Table cols={[{ t: "Failed job" }, { t: "Failures", r: true }]}>
                  {j.failed.map((x) => <tr key={x.name}><td className="strong">{x.name}</td><td className="num r">{x.failed}</td></tr>)}
                </Table>
              </div>
            ) : null}
          </>
        )}
      </div>
    </section>
  );
}
