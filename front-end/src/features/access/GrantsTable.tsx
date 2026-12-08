import { Chip, DataTable, Icon, RelTime, type DTColumn } from "@/components/ui";
import { openActivity, useCanSeeActivity } from "@/components/kit/ActivityPanel";
import { whenSortKey } from "@/lib/format";
import { useLayer } from "@/hooks/useLayer";
import { API_ON } from "@/lib/rbac";
import { useApp } from "@/lib/store";
import { canActOnAccess, recertifyDemo, visibleGrants } from "@/services/access";
import { useTableExport } from "@/components/kit/TableExport";
import { useMyMemberId } from "@/components/kit/MemberSelect";
import { openBulkAssign } from "@/components/kit/BulkAssign";
import { runBulk } from "@/services/bulk";
import { RevokeGrantForm } from "./GrantForms";

/* eslint-disable @typescript-eslint/no-explicit-any */
type Grant = any;
/** One chip per grant, labelled with the grant's own status (tone and icon follow it). */
const GRANT_TONE: Record<string, [string, string]> = { Active: ["ok", "check"], Expiring: ["warn", "clock"], "Needs review": ["warn", "alert"], Revoked: ["neutral", "x"] };
/** The row key: the grant id (production), or the demonstration seed's user, system, level and date. */
const keyOf = (a: Grant): string => a.id ?? `${a.user}|${a.system}|${a.level}|${a.granted}`;
const GrantChip = ({ s }: { s: string }) => { const [c, i] = GRANT_TONE[s] || ["bad", "alert"]; return <Chip cls={c} icon={i}>{s}</Chip>; };
const COLS: DTColumn<Grant>[] = [
  { key: "user", header: "User", value: (a) => a.user, locked: true, render: (a) => <span className="strong">{a.user}</span> },
  { key: "system", header: "System", value: (a) => a.system, render: (a) => a.system },
  { key: "level", header: "Level", value: (a) => a.level, render: (a) => a.level },
  { key: "granted", header: "Granted", value: (a) => a.granted, sortBy: (a) => whenSortKey(a.granted) || Date.parse(a.granted) || 0, render: (a) => <RelTime at={a.granted} /> },
  { key: "status", header: "Status", value: (a) => a.status, render: (a) => <GrantChip s={a.status} /> },
];

/** Grants register shared by Access > Account inventory and People > Access grants. */
export function GrantsTable() {
  const L = useLayer(); const role = useApp((s) => s.role); const act = API_ON && canActOnAccess(role); const history = useCanSeeActivity("grant"); const meId = useMyMemberId();
  const grants = visibleGrants(role); // a Member sees their own accounts (as the server serves them)
  const cols: DTColumn<Grant>[] = act || history ? [...COLS, { key: "act", header: "Actions", render: (a) => <span className="btngrp" style={{ flexWrap: "nowrap" }}>
    {history && a.id ? <button className="btn btn-ghost sm" aria-label={`Activity of ${a.user} → ${a.system}`} onClick={() => openActivity(L, "grant", String(a.id), `${a.user} → ${a.system}`)}><Icon name="log" />Activity</button> : null}
    {/* GAP-042: the server refuses deciding on one's own access, so Revoke is not offered on the viewer's own grants (or before they are known) */}
    {act && meId && a.userId !== meId ? <button className="btn btn-ghost sm" aria-label={`Revoke ${a.user} → ${a.system}`} onClick={() => L.openModal("Revoke access", (close) => <RevokeGrantForm grant={a} close={close} />)}><Icon name="x" />Revoke</button> : null}
  </span> }] : COLS;
  const systems = Array.from(new Set<string>(grants.map((a: Grant) => String(a.system)))).sort();
  const statuses = Array.from(new Set<string>(grants.map((a: Grant) => String(a.status)))).sort();
  const exportAccess = useTableExport("access");
  // WS3 (decision D6): the one bulk action on the account inventory: one access review for the selected accounts
  const recertify = (rows: Grant[]) => {
    const ids = rows.map(keyOf); const run = { review: null as unknown, name: "" };
    openBulkAssign(L, { title: "Start recertification", noun: rows.length === 1 ? "account" : "accounts", ids, labelOf: (k) => { const g = rows.find((a) => keyOf(a) === k); return g ? `${g.user} → ${g.system}` : k; },
      name: { label: "Review name (optional)", placeholder: `Recertification ${new Date().toISOString().slice(0, 10)}` },
      run: ({ name }) => { run.name = name; return runBulk("access.recertify", "Access: start recertification", ids, { name }, (k) => recertifyDemo(run as { review: null; name: string }, k, keyOf), "/ws/access/recertifications"); } });
  };
  return (
    <DataTable<Grant> id="grants" label="Access grants" rows={grants} rowKey={keyOf} rowLabel={(a) => `${a.user} → ${a.system}`} columns={cols} searchText={(a) => `${a.user} ${a.system} ${a.level}`}
      filters={[{ key: "system", label: "System", options: systems, get: (a: Grant) => a.system }, { key: "status", label: "Status", options: statuses, get: (a: Grant) => a.status }]}
      export={exportAccess} bulk={canActOnAccess(role) ? [{ label: "Start recertification", icon: "refresh", run: recertify }] : undefined} />
  );
}
