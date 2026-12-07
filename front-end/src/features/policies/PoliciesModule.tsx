import { Chip, DataTable, Icon, KpiStrip, KpiTile, Page, StatusChip, type DTColumn, Person } from "@/components/ui";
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

/* eslint-disable @typescript-eslint/no-explicit-any */
type Policy = any;
/** Policies: register, versioning and the named-approver workflow (contract: docs/security/SOD_MATRIX.md sections 3 and 5). */
/** `/ws/policies` is the register; `/new`, `/:id` and `/:id/edit` are pages. */
export default function PoliciesModule({ param: propParam }: { param?: string | null }) {
  const route = useRoute();
  const param = propParam ?? route.param;
  if (param === "new") return <PolicyFormPage />;
  if (param && route.sub === "edit") return <PolicyFormPage id={param} />;
  if (param) return <PolicyDetail id={param} />;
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
  const STATES = Array.from(new Set<string>(policies.map((p: Policy) => policyState(p))));
  const owners = Array.from(new Set(policies.map((p: Policy) => String(p.owner)))).sort();
  const cols: DTColumn<Policy>[] = [
    { key: "id", header: "ID", nowrap: true, value: (p) => p.id, locked: true, render: (p) => <span className="strong num">{p.id}</span> },
    { key: "name", header: "Policy", value: (p) => p.name, render: (p) => p.name },
    { key: "ver", header: "Version", value: (p) => p.ver, render: (p) => p.ver },
    { key: "owner", header: "Owner", value: (p) => p.owner, render: (p) => <Person name={p.owner} /> },
    { key: "review", header: "Next review", value: (p) => p.review, sortBy: (p) => Date.parse(p.review) || Number.MAX_SAFE_INTEGER, render: (p) => p.review },
    { key: "status", header: "Status", value: (p) => policyState(p), render: (p) => {
      const w = workVersion(p); const ex = openExceptions(p);
      return (
        <><StatusChip s={policyState(p)} />{w && p.status === "Active" ? <> <Chip cls="warn" icon="clock">v{w.ver} {w.status.toLowerCase()}</Chip></> : null}
          {ex.length ? <> <Chip cls="bad" icon="alert">{ex.some((x) => exceptionState(x) === "Overdue") ? "Emergency approval overdue" : "Emergency: approval pending"}</Chip></> : null}</>
      );
    } },
  ];
  return (
    <Page mod="policies" acts={<button className="btn btn-primary" data-tour={canCreate ? "policies-add" : undefined} disabled={!canCreate} title={canCreate ? undefined : "Read-only for your role: employees read and acknowledge, auditors read."} onClick={() => go("/ws/policies/new")}><Icon name="plus" />New policy</button>}>
      <KpiStrip label="Policy summary">
        <KpiTile label="Policies" value={policies.length} caption="In the library" />
        <KpiTile label="Active" value={policies.filter((p) => p.status === "Active").length} caption="Approved and in force" />
        <KpiTile label="Review due" value={policies.filter((p) => policyState(p) === "Review due").length} delta={policies.some((p) => policyState(p) === "Review due") ? { tone: "watch", text: "Due now" } : { tone: "good", text: "Up to date" }} caption="Active, past the review date" />
        <KpiTile label="Emergency approvals" value={policies.filter((p) => openExceptions(p).length).length} delta={policies.some((p) => openExceptions(p).length) ? { tone: "bad", text: "Needs action" } : { tone: "good", text: "None open" }} caption="Awaiting a second approver" />
      </KpiStrip>
      <div className="card" data-tour="policies-table">
        <div className="c-body flush scroll" style={{ padding: 0 }}>
          <DataTable<Policy> id="policies" label="Policies" rows={policies} rowKey={(p) => p.id} columns={cols} searchText={(p) => `${p.id} ${p.name} ${p.owner}`}
            tabs={STATES.map((s) => ({ key: s, label: s, match: (p: Policy) => policyState(p) === s }))}
            filters={[{ key: "owner", label: "Owner", options: owners, get: (p: Policy) => p.owner }]}
            onOpen={(p) => go(`/ws/policies/${encodeURIComponent(p.id)}`)} export={exportPol} />
        </div>
      </div>
    </Page>
  );
}
