/* R8: the single most urgent item, chosen by rules (no AI): an audit due in the next 60 days, else the oldest overdue High or Critical
   issue, else the next open audit. Only modules the role can open are considered. Hidden when nothing qualifies. */
import { DATA } from "@/lib/data";
import { auditsByDate } from "@/lib/metrics";
import { Person, SeverityBars } from "@/components/ui";
import { useGo } from "@/lib/route";

const dayCount = (n: number) => `${n} day${n === 1 ? "" : "s"}`;
const overdueDays = (due: string) => { const m = /Overdue (\d+)d/.exec(due || ""); return m ? Number(m[1]) : 0; };
const AUDIT_STAGES = ["Planned", "Fieldwork", "Reporting", "Complete"];
const ISSUE_STAGES = ["Open", "In progress", "Closed"];

type Row = Record<string, unknown>;
const str = (v: unknown) => (v === undefined || v === null ? "" : String(v));
type Focus =
  | { kind: "audit"; a: Row; days: number | null; answered: number; total: number }
  | { kind: "issue"; i: Row; overdue: number };

export function pickFocus(can: (mod: string) => boolean): Focus | null {
  // the same dated list as the Overview's "next in N days" caption (lib/metrics.ts)
  const withDays: { a: Row; days: number | null }[] = can("audits") ? auditsByDate() : [];
  const pbc = (a: Row) => { const l = (Array.isArray(a.pbc) ? a.pbc : []) as Row[]; return { answered: l.filter((p) => /Provided|Accepted|Answered|Closed/i.test(str(p.status))).length, total: l.length }; };
  const soon = withDays.find((x) => x.days !== null && x.days <= 60);
  if (soon) return { kind: "audit", a: soon.a, days: soon.days, ...pbc(soon.a) };
  if (can("issues")) {
    const late = (DATA.issues as Row[]).filter((i) => i.status !== "Closed" && /Critical|High/.test(str(i.sev)) && overdueDays(str(i.due)) > 0).sort((x, y) => overdueDays(str(y.due)) - overdueDays(str(x.due)))[0];
    if (late) return { kind: "issue", i: late, overdue: overdueDays(str(late.due)) };
  }
  if (withDays[0]) return { kind: "audit", a: withDays[0].a, days: withDays[0].days, ...pbc(withDays[0].a) };
  return null;
}

function Stages({ list, at }: { list: string[]; at: number }) {
  return (
    <ol className="stages" aria-label={`Stage ${at + 1} of ${list.length}: ${list[at]}`}>
      {list.map((s, k) => <li key={s} className={k < at ? "done" : k === at ? "now" : ""}><span className="st-dot" aria-hidden="true" /><span className="st-n">{s}</span></li>)}
    </ol>
  );
}

export function FocusCard({ can }: { can: (mod: string) => boolean }) {
  const go = useGo();
  const f = pickFocus(can);
  if (!f) return null;
  if (f.kind === "audit") {
    const { a, days, answered, total } = f;
    // the audit's period date is when fieldwork ends: the date is the figure, and the line under it says how far away it is
    const date = (/\d{1,2} \w{3} \d{4}/.exec(str(a.period)) || [""])[0];
    const when = days === null ? "No date set" : days < 0 ? `Passed ${dayCount(-days)} ago` : days === 0 ? "Due today" : `${dayCount(days)} from today`;
    return (
      <section className="panel-soft focus focus-split" aria-labelledby="focus-h" data-tour="overview-focus">
        <div className="focus-main">
          <span className="eyebrow focus-why">Most urgent · next audit</span>
          <div><h2 id="focus-h">{str(a.name)}</h2><div className="cell-sub">{str(a.id)} · {str(a.auditor) || "Auditor not set"}{a.lead ? ` · ${str(a.lead)}` : ""}</div></div>
          <Stages list={AUDIT_STAGES} at={Math.max(0, AUDIT_STAGES.indexOf(str(a.stage)))} />
          <div className="btngrp"><button className="btn btn-decide" onClick={() => go(`/ws/audits/${encodeURIComponent(str(a.id))}`)}>Open audit</button></div>
        </div>
        <div className="focus-figs focus-tiles">
          <div><span className="eyebrow">Fieldwork end date</span><b>{date || "Not dated"}</b><span className="cell-sub">{when}</span></div>
          {total ? <div><span className="eyebrow">Evidence requests answered</span><b>{answered} of {total}</b><span className="cell-sub">{total - answered} still open</span></div> : null}
        </div>
      </section>
    );
  }
  const { i, overdue } = f;
  return (
    <section className="panel-soft focus" aria-labelledby="focus-h" data-tour="overview-focus">
      <span className="eyebrow focus-why">Most urgent · oldest overdue high issue</span>
      <div className="focus-top">
        <div><h2 id="focus-h">{str(i.title)}</h2><div className="cell-sub">{str(i.id)}</div></div>
        <div className="focus-figs">
          <div><span className="eyebrow">Overdue</span><b style={{ color: "var(--bad-ink)" }}>{dayCount(overdue)}</b></div>
          <div><span className="eyebrow">Severity</span><SeverityBars level={str(i.sev)} /></div>
          <div><span className="eyebrow">Owner</span><Person name={str(i.owner)} /></div>
        </div>
      </div>
      <Stages list={ISSUE_STAGES} at={Math.max(0, ISSUE_STAGES.indexOf(str(i.status)))} />
      <div className="btngrp"><button className="btn btn-decide" onClick={() => go(`/ws/issues/${encodeURIComponent(str(i.id))}`)}>Open issue</button></div>
    </section>
  );
}
