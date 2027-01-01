import { Icon } from "./Icon";

export function Chip({ cls, children, icon, title }: { cls: string; children: React.ReactNode; icon?: string; title?: string }) {
  return <span className={`chip ${cls}`} title={title}>{icon ? <Icon name={icon} /> : null}{children}</span>;
}
const STATUS: Record<string, [string, string]> = {
  Pass: ["ok", "check"], Passing: ["ok", "check"], OK: ["ok", "check"], Active: ["ok", "check"], Approved: ["ok", "check"], Compliant: ["ok", "check"], Paid: ["ok", "check"], Closed: ["ok", "check"], Complete: ["ok", "check"], Completed: ["ok", "check"], Applied: ["ok", "check"], Enrolled: ["ok", "check"], Done: ["ok", "check"],
  Accepted: ["ok", "check"], Revoked: ["neutral", "x"], Expired: ["neutral", "clock"], Withdrawn: ["neutral", "dot"], Cancelled: ["neutral", "x"],
  "Not applied": ["bad", "x"], "Not enrolled": ["neutral", "dot"], "Not applicable": ["neutral", "dot"], Suspended: ["bad", "x"], Invited: ["info", "clock"], Rejected: ["bad", "x"], Archived: ["neutral", "dot"],
  Fail: ["bad", "x"], Failing: ["bad", "x"], Overdue: ["bad", "alert"], "Past due": ["bad", "alert"], Critical: ["bad", "alert"], High: ["bad", "alert"], Open: ["warn", "dot"], "In review": ["warn", "clock"], "In progress": ["warn", "clock"], Pending: ["warn", "clock"], "Needs evidence": ["warn", "alert"], Draft: ["neutral", "edit"], Medium: ["warn", "dot"], Low: ["neutral", "dot"], Trial: ["info", "clock"], Upcoming: ["info", "clock"], Held: ["warn", "alert"], "Not started": ["neutral", "dot"], Review: ["warn", "clock"],
  /* incidents: states, notices and rules */
  Reported: ["info", "flag"], Triage: ["warn", "filter"], Investigating: ["warn", "search"], Contained: ["info", "shieldcheck"], Recovered: ["info", "refresh"], Merged: ["neutral", "copy"], "Not an incident": ["neutral", "x"],
  Due: ["info", "clock"], "Due in 24 hours": ["warn", "clock"], Sent: ["ok", "check"], "Sent late": ["warn", "check"], "Waiting for decision": ["warn", "gauge"], "Not needed": ["neutral", "x"], "In force": ["ok", "check"], "Waiting for confirmation": ["warn", "clock"], Retired: ["neutral", "archive"], Restricted: ["bad", "lock"],
};
export function StatusChip({ s }: { s: string }) {
  const [c, i] = STATUS[s] || ["neutral", "dot"];
  return <Chip cls={c} icon={i}>{s}</Chip>;
}
export function ReqStatusPill({ st }: { st: string }) {
  const a = ({ Met: ["ok", "check"], "Partially met": ["warn", "clock"], "Not met": ["bad", "x"], "Not assessed": ["neutral", "dot"], "Not applicable": ["neutral", "dot"] } as Record<string, [string, string]>)[st] || ["neutral", "dot"];
  return <Chip cls={a[0]} icon={a[1]}>{st}</Chip>;
}
