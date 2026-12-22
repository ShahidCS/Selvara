import type { LayerApi } from "@/components/shell/LayerProvider";
import { Chip, Icon, Table } from "@/components/ui";
import { assignAuditorBlock } from "@/lib/rulesWs";
import * as svc from "@/services/audits";
import { openAssignAuditor, openRemoveAuditor } from "./AuditModals";

/* eslint-disable @typescript-eslint/no-explicit-any */
/** Owner decision 2026-12-06 (item 8): the engagement's lead auditor and the auditors assigned besides them, inside the same access window.
 *  Management assigns and removes them; everyone who opens the engagement reads the list. The service and the server decide every change. */
export function AssignedAuditors({ L, a, canManage, manageWhy }: { L: LayerApi; a: any; canManage: boolean; manageWhy: string | null }) {
  const lead: string = a.access?.auditor || svc.leadAuditorOf(a);
  const team = svc.teamOf(a);
  const live = a.auditorAccess === "granted" && a.stage !== "Complete";
  if (!lead && !team.length && !live) return null;
  const candidates = canManage ? svc.assignableAuditors(a) : [];
  const assignWhy = manageWhy || assignAuditorBlock({ accessLive: live, auditor: true, name: "", lead: false, assigned: false, count: team.length })
    || (candidates.length ? null : "No other member with the Auditor role to assign. Invite them in Team & Rules first.");
  // assigned auditors share the lead's access window, so every row shows it
  const win = <><td style={{ whiteSpace: "nowrap" }}>{a.access?.from || "—"}</td><td style={{ whiteSpace: "nowrap" }}>{a.access?.from ? a.access.until : "—"}</td></>;
  const cols = [{ t: "Auditor" }, { t: "Role" }, { t: "Access from" }, { t: "Access until" }, { t: "Assigned on" }, { t: "Assigned by" }, ...(canManage ? [{ t: "" }] : [])];
  return (
    <section aria-labelledby={`aud-team-${a.id}`} style={{ margin: "0 0 12px" }}>
      <div style={{ display: "flex", alignItems: "center", gap: 8, margin: "0 0 6px" }}>
        <div className="sectitle" id={`aud-team-${a.id}`} style={{ margin: 0, flex: "1 1 auto" }}>Assigned auditors</div>
        {canManage && live ? <button className="btn btn-secondary sm" disabled={!!assignWhy} title={assignWhy || undefined} onClick={() => openAssignAuditor(L, a.id, a.name, candidates)}><Icon name="plus" />Assign auditor</button> : null}
      </div>
      <Table label="Assigned auditors" cols={cols}>
        {lead ? (
          <tr><td className="strong">{lead}</td><td><Chip cls="info" icon="shieldcheck">Lead</Chip></td>{win}<td>—</td><td>—</td>{canManage ? <td /> : null}</tr>
        ) : null}
        {team.map((m) => (
          <tr key={m.auditorId || m.auditor}><td>{m.auditor}</td><td><Chip cls="neutral" icon="user">Assigned</Chip></td>{win}<td style={{ whiteSpace: "nowrap" }}>{m.at || "—"}</td><td>{m.by || "—"}</td>
            {canManage ? <td className="r"><button className="btn btn-ghost sm" disabled={!!manageWhy} title={manageWhy || undefined} aria-label={`Remove ${m.auditor}`} onClick={() => openRemoveAuditor(L, a.id, m.auditorId || m.auditor, m.auditor)}><Icon name="x" />Remove</button></td> : null}</tr>
        ))}
      </Table>
      <p className="field help" style={{ margin: "6px 0 0" }}>Assigned auditors share the lead&apos;s access window. Each of them sees this engagement and what is shared with it, raises information and evidence requests and drafts findings. Only the lead closes information requests and generates the report; completing the engagement stays with management. Revoking or ending access ends it for everyone; Remove ends one auditor&apos;s access.</p>
    </section>
  );
}
