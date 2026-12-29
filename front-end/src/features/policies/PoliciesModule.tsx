import { Chip, DataTable, Icon, KpiStrip, KpiTile, Page, type DTColumn, Person } from "@/components/ui";
import { DATA } from "@/lib/data";
import { useApp, useData } from "@/lib/store";
import { hasRole } from "@/lib/sod";
import { lapseEmergencies, lapseReviews, polInit, policyState, openExceptions, workVersion, exceptionState } from "@/features/policies/services/policies";
import { API_ON } from "@/lib/rbac";
import { useEffect } from "react";
import { useGo, useRoute } from "@/lib/route";
import { PolicyDetail } from "./PolicyDetail";
import { PolicyFormPage } from "./PolicyFormPage";
import { scoped } from "@/services/audits";
import { useTableExport } from "@/components/kit/TableExport";
import { POLICY_STATUSES, isPolicyInForce, workStatusOf } from "@/lib/policyStatus";
import { PolicyStatusChip, WorkVersionChip } from "./PolicyStatusChip";

/* eslint-disable @typescript-eslint/no-explicit-any */
type Policy = any;
/** Policies: register, versioning and the named-approver workflow (contract: docs/security/SOD_MATRIX.md sections 3 and 5). */
/** `/ws/policies` is the register; `/new`, `/:id` and `/:id/edit` are pages. */
export default function PoliciesModule({ param: propParam }: { param?: string | null }) {
  const route = useRoute();
  const param = propParam ?? route.param;
  if (param === "new") return <PolicyFormPage />;
  if (param && route.sub === "edit") return <PolicyFormPage key={param} id={param} />;
  if (param) return <PolicyDetail key={param} id={param} />;
  return <PoliciesList />;
}

function PoliciesList() {
  useData();
  useEffect(() => { if (!API_ON) { lapseEmergencies(); lapseReviews(); } }, []); // the demonstration's deadline checks (the server does them before it answers)
  const go = useGo();
  const role = useApp((s) => s.role);
  const policies: Policy[] = scoped("policies", DATA.policies); // an external auditor: only what is shared with them
  policies.forEach(polInit);
  const canCreate = hasRole(role, "admin", "owner"); const exportPol = useTableExport("policies");
  const owners = Array.from(new Set(policies.map((p: Policy) => String(p.owner)))).sort();
  const count = (s: string) => policies.filter((p) => policyState(p) === s).length;
  const awaiting = policies.filter((p) => workStatusOf(workVersion(p)) === "Awaiting approval").length; // in the approvals queue, in force or not
  const cols: DTColumn<Policy>[] = [
    { key: "id", header: "ID", nowrap: true, value: (p) => p.id, locked: true, render: (p) => <span className="strong num">{p.id}</span> },
    { key: "name", header: "Policy", value: (p) => p.name, render: (p) => p.name },
    { key: "ver", header: "Version", value: (p) => p.ver, render: (p) => p.ver },
    { key: "owner", header: "Owner", value: (p) => p.owner, render: (p) => <Person name={p.owner} /> },
    { key: "review", header: "Next review", value: (p) => p.review, sortBy: (p) => Date.parse(p.review) || Number.MAX_SAFE_INTEGER, render: (p) => p.review },
    { key: "status", header: "Status", value: (p) => policyState(p), render: (p) => {
      const w = workVersion(p); const ws = workStatusOf(w); const ex = openExceptions(p);
      return (
        <><PolicyStatusChip s={policyState(p)} />{w && ws ? <> <WorkVersionChip ver={w.ver} s={ws} live={isPolicyInForce(p)} /></> : null}
          {ex.length ? <> <Chip cls="bad" icon="alert">{ex.some((x) => exceptionState(x) === "Overdue") ? "Emergency approval overdue" : "Emergency: approval pending"}</Chip></> : null}</>
      );
    } },
  ];
  return (
    <Page mod="policies" acts={<button className="btn btn-primary" data-tour={canCreate ? "policies-add" : undefined} disabled={!canCreate} title={canCreate ? undefined : "Read-only for your role: employees read and acknowledge, auditors read."} onClick={() => go("/ws/policies/new")}><Icon name="plus" />New policy</button>}>
      <KpiStrip label="Policy summary">
        <KpiTile label="Policies" value={policies.length} caption="In the library" />
        <KpiTile label="Approved" value={policies.filter(isPolicyInForce).length} caption="In force, including those due for review" />
        <KpiTile label="Awaiting approval" value={awaiting} delta={awaiting ? { tone: "watch", text: "With the approver" } : { tone: "good", text: "None waiting" }} caption="A version waits in the approvals queue" />
        <KpiTile label="Review due" value={count("Review due")} delta={count("Review due") ? { tone: "watch", text: "Due soon" } : { tone: "good", text: "Up to date" }} caption="Annual review within 30 days" />
        <KpiTile label="Overdue" value={count("Overdue")} delta={count("Overdue") ? { tone: "bad", text: "Past the date" } : { tone: "good", text: "None overdue" }} caption="Annual review date has passed" />
        <KpiTile label="Emergency approvals" value={policies.filter((p) => openExceptions(p).length).length} delta={policies.some((p) => openExceptions(p).length) ? { tone: "bad", text: "Needs action" } : { tone: "good", text: "None open" }} caption="Awaiting a second approver" />
      </KpiStrip>
      <div className="card" data-tour="policies-table">
        <div className="c-body flush scroll" style={{ padding: 0 }}>
          <DataTable<Policy> id="policies" label="Policies" rows={policies} rowKey={(p) => p.id} columns={cols} searchText={(p) => `${p.id} ${p.name} ${p.owner}`}
            tabs={POLICY_STATUSES.map((s) => ({ key: s, label: s, match: (p: Policy) => policyState(p) === s }))}
            filters={[{ key: "owner", label: "Owner", options: owners, get: (p: Policy) => p.owner }]}
            onOpen={(p) => go(`/ws/policies/${encodeURIComponent(p.id)}`)} export={exportPol} />
        </div>
      </div>
    </Page>
  );
}
