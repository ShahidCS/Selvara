import { Chip, DataTable, Icon, Page, RowActions, StatusChip, Table, type DTColumn, Avatar } from "@/components/ui";
import { RulesTab } from "./RulesTab";
import { RetentionTab } from "./RetentionTab";
import { JoinRequests } from "./JoinRequests";
import { DATA } from "@/lib/data";
import { SOD } from "@/lib/sod";
import { API_ON, ROLES, ROLE_MODS } from "@/lib/rbac";
import { CUSTOMERS } from "@/lib/platform";
import { ApiTeam } from "./ApiTeam";
import { useEffect } from "react";
import { sodMessage, settle } from "@/lib/approvalFlow";
import { ADMIN_ROLE, adminCount, demoDesignation, isPrivilegedRoleName, memberRole } from "@/lib/teamRoles";
import { DESIGNATION_LABEL } from "@/lib/rules";
import { sodReason } from "@/lib/sod";
import { PendingApprovals } from "@/features/mfa";
import { setModState, useApp, useData, useModState } from "@/lib/store";
import { useLayer } from "@/hooks/useLayer";
import * as svc from "@/services/team";
import { useOpenPerson } from "@/features/people";
import { tabNamed, useNameRecord } from "@/lib/recordName";
import { useGo, useRoute, useRouteAgain } from "@/lib/route";
import { ApproverForm, ChangeRoleForm } from "./TeamForms";
import { askReason } from "@/components/kit/ReasonDialog";
import { InviteFormPage } from "./InviteFormPage";
import { SettingsTab } from "./SettingsTab";
import { openResume, openSuspend } from "./suspend";
import { ExportPermissions } from "./ExportPermissions";
import { VendorRules } from "./VendorRules";
import { PolicyWindow } from "./PolicyWindow";

/** The Ownership column names the role in its header, so the chip is the short word; sorting and export use the full label. */
const OWNERSHIP_SHORT = { owner: "Owner", deputy: "Deputy" } as const;
const NONE = <span style={{ color: "var(--muted)" }} aria-label="None">–</span>;

const VIEWS: [string, string][] = [["members", "Members"], ["settings", "Review cycles & SLAs"], ["gates", "Approvers & baseline"], ["perms", "Permissions"], ["exports", "Export permissions"], ["vendors", "Vendor rules"], ["policies", "Policy approvals"], ["rules", "Automation rules"], ["retention", "Data retention"]];

/** Guided-tour hooks on the tabs the tour points at (data/tours/ws-settings.ts). */
const TAB_TOUR: Record<string, string> = { vendors: "team-vendor-rules", policies: "team-policy-window" };

/** `/ws/team` shows the tab selected here (`/ws/team/<tab>` opens that tab); `/ws/team/invite` is a form page. */
export default function TeamModule() {
  const { param } = useRoute();
  if (API_ON) return <ApiTeam />; // production: the company's data from the server (decision D4)
  if (param === "invite") return <InviteFormPage />;
  return <TeamTabs />;
}

/* eslint-disable @typescript-eslint/no-explicit-any */
type Member = any;

function TeamTabs() {
  useData();
  const go = useGo();
  const L = useLayer(); const openPerson = useOpenPerson();
  const manage = svc.teamCanManage(useApp((s) => s.role));
  const [v, setV] = useModState<string>("team.view", "members");
  const { param } = useRoute(); const again = useRouteAgain();
  useEffect(() => { if (param && VIEWS.some((x) => x[0] === param)) setModState("team.view", param); }, [param, again]); // a link to one tab (phase 3c-1c: /ws/team/exports)
  const view = VIEWS.some((x) => x[0] === v) ? v : "members";
  useNameRecord(...tabNamed(VIEWS, param, view));
  const T = svc.TEAM_SETTINGS;
  useEffect(() => { const t = () => { svc.sweepInvites(); settle(); }; t(); const iv = setInterval(t, 30_000); return () => clearInterval(iv); }, []);
  const flush = view === "members" || view === "perms";
  const removeApprover = (i: number, name: string) => askReason(L, { title: `Remove ${name} as approver?`, label: "", danger: true, confirm: "Remove approver",
    intro: "They no longer approve procurement requests. You can add them again later.",
    run: async () => { const a = await svc.removeApprover(i); if (a === null) throw new Error("Approver not found"); return "Approver removed"; } });
  const memberCols: DTColumn<Member>[] = [
    { key: "name", header: "Member", value: (p) => p.name, locked: true, render: (p) => <span className="person"><Avatar name={p.name} /><span className="strong">{p.name}</span></span> },
    { key: "title", header: "Job title", grow: false, value: (p) => p.role, render: (p) => p.role },
    { key: "role", header: "Workspace role", value: (p) => memberRole(p), render: (p) => memberRole(p) },
    { key: "ownership", header: "Ownership", width: 120, value: (p) => { const d = demoDesignation(p); return d ? DESIGNATION_LABEL[d] : ""; }, render: (p) => { const d = demoDesignation(p); return d ? <Chip cls={d === "owner" ? "ok" : "info"} icon="shieldcheck">{OWNERSHIP_SHORT[d]}</Chip> : NONE; } },
    { key: "mfa", header: "MFA", width: 120, value: (p) => (p.mfa ? "Enrolled" : "No MFA"), render: (p) => (p.mfa ? <Chip cls="ok" icon="check">Enrolled</Chip> : <Chip cls="neutral" icon="dot">No MFA</Chip>) },
    { key: "status", header: "Status", width: 110, value: (p) => (p.suspended ? "Suspended" : "Active"), render: (p) => <StatusChip s={p.suspended ? "Suspended" : "Active"} /> },
    { key: "act", header: "Actions", align: "end", locked: true, render: (p) => (manage ? (sodReason("nobody changes their own role", p.name)
      ? <span style={{ color: "var(--muted)", fontSize: "var(--type-caption-size)", whiteSpace: "nowrap" }}>You<span className="vh">: another admin changes your role</span></span>
      : p.suspended ? <RowActions of={p.name} actions={[{ label: "Resume", icon: "play", name: `Resume: ${p.name}`, run: () => openResume(L, { id: p.id, name: p.name, reason: p.suspended.reason }) }]} />
      : <RowActions of={p.name} actions={[{ label: "Change role", icon: "access", name: `Change role of ${p.name}`, run: () => L.openModal("Change role", (close) => <ChangeRoleForm personId={p.id} close={close} />) },
        { label: "Suspend", icon: "pause", name: `Suspend: ${p.name}`, whyNot: demoDesignation(p) === "owner" ? "The Company Owner cannot be suspended. Transfer the role first." : null, run: () => openSuspend(L, { id: p.id, name: p.name, lastOther: isPrivilegedRoleName(memberRole(p)) && adminCount() - (memberRole(p) === ADMIN_ROLE ? 1 : 0) <= 1 }) }]} />) : null) },
  ];
  const spaces: [string, string][] = [["ws", "Company"], ["admin", "Admin Console"]];
  return (
    <Page mod="team" acts={view === "members" && manage ? <button className="btn btn-primary" data-tour="team-invite" onClick={() => go("/ws/team/invite")}><Icon name="plus" />Invite member</button> : undefined}>
      <div className="card">
        <div className="c-head" style={{ padding: "0 8px" }}><div className="tabs" role="tablist" aria-label="Team and rules" data-tour="team-views">{VIEWS.map((x) => <button key={x[0]} className="tab" role="tab" data-tour={TAB_TOUR[x[0]]} aria-selected={view === x[0]} onClick={() => setV(x[0])}>{x[1]}</button>)}</div></div>
        <div className={`c-body ${flush ? "flush" : ""} scroll`} style={flush ? { padding: 0 } : undefined} id="teamBody" data-tour="team-body">
          {view === "members" ? (
            <>
            {/* D2-42: layout in classes, so `empty:hidden` wins when nothing is pending (an inline display:flex left an empty 24px band) */}
            <div className="flex flex-col gap-3 p-3 empty:hidden" data-tour="team-approvals">
              <JoinRequests manage={manage} />
              <PendingApprovals kinds={svc.KINDS} title="Pending approvals (privileged roles and invitations)" subjectLabel="Subject" />
              {svc.INVITATIONS.length ? (
                <div className="card" style={{ boxShadow: "none" }}>
                  <div className="c-head"><h2>Invitations</h2><div className="r"><span className="tag">links expire after {SOD.INVITE_TTL_H} h</span></div></div>
                  <div className="c-body flush" style={{ padding: 0 }}>
                    <Table cols={[{ t: "Email" }, { t: "Role" }, { t: "Invited by" }, { t: "Expires" }, { t: "Status" }, { t: "" }]}>
                      {svc.INVITATIONS.map((v) => (
                        <tr key={v.id}>
                          <td className="strong">{v.email}</td><td>{v.role}</td><td style={{ fontSize: "var(--type-caption-size)" }}>{v.invitedBy}</td>
                          <td className="num" style={{ fontSize: "var(--type-caption-size)" }}>{new Date(v.expiresAt).toISOString().slice(0, 16).replace("T", " ")} UTC</td>
                          <td>{v.status === "Pending" ? <Chip cls="warn" icon="clock">Pending</Chip> : <Chip cls="neutral" icon="x">{v.status}</Chip>}</td>
                          <td className="r">{manage && v.status === "Pending" ? <button className="btn btn-ghost sm" aria-label={`Revoke invitation for ${v.email}`} onClick={async () => { try { await svc.revokeInvitation(v.id); L.toast("Invitation revoked"); } catch (e) { L.toast(sodMessage(e, "Could not revoke the invitation"), false); } }}><Icon name="x" />Revoke</button> : null}</td>
                        </tr>
                      ))}
                    </Table>
                  </div>
                </div>
              ) : null}
            </div>
            <DataTable<Member> id="team-members" label="Members" rows={DATA.people.slice(0, 8)} rowKey={(p) => p.id} columns={memberCols} searchText={(p) => `${p.name} ${p.role} ${memberRole(p)}`}
              filters={[{ key: "role", label: "Workspace role", options: Array.from(new Set(DATA.people.slice(0, 8).map((p: Member) => memberRole(p)))), get: (p: Member) => memberRole(p) }]}
              onOpen={(p) => openPerson(p.id)} />
            </>
          ) : view === "exports" ? <ExportPermissions manage={manage} /> : view === "vendors" ? <VendorRules manage={manage} /> : view === "policies" ? <PolicyWindow manage={manage} /> : view === "rules" ? <><PendingApprovals kinds={["team-rule"]} title="Pending approvals (rules)" subjectLabel="Rule" /><RulesTab manage={manage} /></> : view === "retention" ? <><PendingApprovals kinds={["team-retention", "team-hold"]} title="Pending approvals (retention and holds)" subjectLabel="Records" /><RetentionTab manage={manage} /></> : view === "settings" ? <SettingsTab manage={manage} /> : view === "gates" ? (
            <div className="fields-cap">
              <div className="sectitle" style={{ marginTop: 0 }}>Procurement gate approvers</div>
              <Table cols={[{ t: "Approver" }, { t: "" }]}>
                {T.approvers.map((a, i) => (
                  <tr key={i}><td className="strong">{a}</td><td className="r">{manage ? <button className="btn btn-ghost sm" aria-label={`Remove approver ${a}`} onClick={() => removeApprover(i, a)}><Icon name="trash" />Remove</button> : null}</td></tr>
                ))}
              </Table>
              {manage ? <button className="btn btn-ghost sm" style={{ marginTop: 8 }} onClick={() => L.openModal("Add approver", (close) => <ApproverForm close={close} />)}><Icon name="plus" />Add approver</button> : null}
              <div className="hr" /><div className="sectitle">Security baseline</div>
              <ul style={{ margin: 0, paddingLeft: 18, lineHeight: "var(--type-leading-list)", color: "var(--ink-2)" }}>{T.baseline.map((x, i) => <li key={i}>{x}</li>)}</ul>
            </div>
          ) : (
            <div className="scroll">
              <div style={{ padding: "12px 14px 8px", fontSize: "var(--type-body-sm-size)", color: "var(--muted)" }}>Server-side permission model: which roles may reach each space. Enforced by the route guard and nav filter.</div>
              <table className="tbl">
                <thead><tr><th scope="col">Role</th><th scope="col">Company</th>{spaces.map((s) => <th scope="col" key={s[0]}>{s[1]} modules</th>)}</tr></thead>
                <tbody>
                  {ROLES.filter((r, i) => ROLES.findIndex((x) => x.name === r.name) === i).map((r) => (
                    <tr key={r.id}>
                      <td className="strong">{r.name}</td>
                      <td>{r.tenant ? (CUSTOMERS[r.tenant]?.name || r.tenant) : <span style={{ color: "var(--muted)" }}>{r.spaces.includes("admin") ? "Platform" : "External"}</span>}</td>
                      {spaces.map((s) => {
                        const m = (ROLE_MODS[r.id] || {})[s[0]];
                        return <td key={s[0]}>{m === "*" ? <Chip cls="ok" icon="check">All</Chip> : Array.isArray(m) ? <span className="num" style={{ fontSize: "var(--type-caption-size)" }}>{m.length} {m.length === 1 ? "module" : "modules"}</span> : <span style={{ color: "var(--faint)" }}>—</span>}</td>;
                      })}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      </div>
    </Page>
  );
}
