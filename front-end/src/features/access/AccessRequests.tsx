import { Chip, DataTable, Empty, type DTColumn, RowActions } from "@/components/ui";
import { ApproverReasons, ReasonGiven } from "@/components/kit/requestReasons";
import { useLayer } from "@/hooks/useLayer";
import { sodMessage } from "@/lib/approvalFlow";
import { bumpData, useApp } from "@/lib/store";
import * as svc from "@/services/access";
import { DecisionForm } from "@/features/mfa";

/* eslint-disable @typescript-eslint/no-explicit-any */
type Req = any;
export function AccessRequests({ canAct }: { canAct: boolean }) {
  const L = useLayer(); const role = useApp((s) => s.role);
  const rows = svc.visibleRequests(role); // a Member sees the requests for them or raised by them (as the server serves them)
  const decide = (r: Req, d: svc.AccessDecision) => L.openModal(d === "Approved" ? "Approve access request" : "Deny access request", (close) => (
    <DecisionForm record={r.id} title={`${r.user} → ${r.system}. Your decision and reason are written to the audit log.`} verb={d === "Approved" ? "Approve" : "Deny"} close={close} given={<><ReasonGiven by={svc.requesterOf(r)} reason={r.reason === "—" ? "" : r.reason} /><ApproverReasons votes={svc.decisionsOf(r)} /></>}
      onSubmit={async (reason) => {
        try {
          const out = await svc.decideRequest(r.id, d, reason);
          close();
          if (!out) { L.toast("Request is no longer pending", false); bumpData(); return; }
          L.toast(out.pending ? "First approval recorded, a second approver is required" : "Request " + (d === "Approved" ? "approved" : "denied")); bumpData();
        } catch (e) { L.toast(sodMessage(e, "Could not record the decision"), false); }
      }} />
  ));
  const settled = (r: Req) => (r.status === "Approved" || r.status === "Denied" ? svc.decisionsOf(r) : []);
  if (!rows.length) return <Empty icon="access" title="No requests">No access requests are open.</Empty>;
  const cols: DTColumn<Req>[] = [
    { key: "id", header: "ID", nowrap: true, value: (r) => r.id, locked: true, render: (r) => <span className="strong num">{r.id}</span> },
    { key: "user", header: "User", value: (r) => r.user, render: (r) => r.user },
    { key: "requester", header: "Requested by", emptyWhen: (r) => !r.requester || r.requester === r.user, value: (r) => r.requester || r.user, render: (r) => r.requester || r.user },
    { key: "system", header: "System", value: (r) => r.system, render: (r) => r.system },
    { key: "level", header: "Level", value: (r) => r.level, render: (r) => r.level },
    { key: "reason", header: "Reason", value: (r) => r.reason, render: (r) => r.reason },
    { key: "status", header: "Status", value: (r) => r.status, sub: (r) => r.status === "Pending" && svc.isPrivilegedRequest(r) ? "Two approvers required" : "", render: (r) => {
      return (
        <>
          {r.status === "Approved" ? <Chip cls="ok" icon="check">Approved</Chip> : r.status === "Denied" ? <Chip cls="bad" icon="x">Denied</Chip> : r.status === "Expired" ? <Chip cls="neutral" icon="clock">Expired</Chip> : <Chip cls="warn" icon="clock">{r.stage === "second" ? "Awaiting 2nd approver" : "Pending"}</Chip>}
        </>
      );
    } },
    { key: "firstApprover", header: "First approver", emptyWhen: (r) => !(r.status === "Pending" && svc.isPrivilegedRequest(r) && r.firstApprover), value: (r) => r.status === "Pending" && svc.isPrivilegedRequest(r) && r.firstApprover ? r.firstApprover : "", render: (r) => r.status === "Pending" && svc.isPrivilegedRequest(r) && r.firstApprover ? <ApproverReasons votes={svc.decisionsOf(r)} label="" /> : <span style={{ color: "var(--muted)" }}>—</span> },
    { key: "decided", header: "Decided by", emptyWhen: (r) => !settled(r).length, value: (r) => settled(r).map((x) => `${x.by}${x.reason ? `: ${x.reason}` : ""}`).join("; "), render: (r) => (settled(r).length ? <><ApproverReasons votes={settled(r).filter((x) => !x.denied)} /><ApproverReasons votes={settled(r).filter((x) => x.denied)} label="Denied by" /></> : <span style={{ color: "var(--muted)" }}>—</span>) },
    { key: "act", header: "Actions", align: "end", locked: true, render: (r) => {
      const why = r.status === "Pending" && canAct ? svc.whyCannotDecideRequest(r) : null;
      return r.status === "Pending" ? (canAct ? (
        <RowActions of={r.id} actions={[
          { label: "Approve", icon: "check", name: `Approve ${r.id}`, whyNot: why, run: () => decide(r, "Approved") },
          { label: "Deny", icon: "x", name: `Deny ${r.id}`, whyNot: why, run: () => decide(r, "Denied") },
        ]} />
      ) : <span style={{ color: "var(--muted)", fontSize: "var(--type-caption-size)" }}>Read-only</span>) : null;
    } },
  ];
  return (
    <DataTable<Req> id="access-requests" label="Access requests" rows={rows} rowKey={(r) => `${r.id}|${rows.indexOf(r)}`} columns={cols} searchText={(r) => `${r.id} ${r.user} ${r.system} ${r.reason}`}
      tabs={["Pending", "Approved", "Denied", "Expired"].map((x) => ({ key: x, label: x, match: (r: Req) => r.status === x }))} />
  );
}
