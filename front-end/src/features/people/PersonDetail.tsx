import { Chip, Empty, Icon, Page, StatusChip, Table } from "@/components/ui";
import { useLayer } from "@/hooks/useLayer";
import { useApp, useData } from "@/lib/store";
import { hasRole, sodReason } from "@/lib/sod";
import * as svc from "@/services/people";
import { contractorState } from "@/lib/contractors";
import { ContractorDetailsForm, today } from "./ContractorFields";
import { ContractorChips } from "./ContractorChips";
import { OffboardForm } from "./OffboardForm";
import { useRecoverPassword, useResetMfa } from "./actions";

/** A device shows its own state once: Compliant, At risk, or anything else as not compliant (tone, icon and word). */
const DEVICE: Record<string, [string, string]> = { Compliant: ["ok", "check"], "At risk": ["warn", "alert"] };
export const DeviceChip = ({ d }: { d: string }) => { const [c, i] = DEVICE[d] || ["bad", "x"]; return <Chip cls={c} icon={i}>{d}</Chip>; };
/** One posture check on one line: what is checked, what was found (centred), and the result at the end of the row, so the results line up
 *  down the card under the card's own status. */
const Row = ({ k, v, ok }: { k: string; v: string; ok: boolean }) => (
  <div className="posture-row"><span className="nm">{k}</span><span className="posture-v">{v}</span><StatusChip s={ok ? "Pass" : "Fail"} /></div>
);

/** A person as a page (`/ws/people/:id`): device posture and owned accounts. Reset MFA opens its request dialog; offboarding is a confirmation dialog. */
export function PersonDetail({ id }: { id: string }) {
  useData();
  const L = useLayer(); const resetMfa = useResetMfa(); const recover = useRecoverPassword();
  const role = useApp((s) => s.role); const canAct = svc.canManagePeople(role);
  const seesWhy = hasRole(role, "admin"); // why someone is suspended is for company admins; the server sends it to nobody else
  const back = { href: "/ws/people", label: "People" };
  const found = svc.findPerson(id);
  if (!found) return <Page title="Person not found" back={back}><Empty icon="people" title="No such person">This person is not in the workforce list. They may have been offboarded, or the link may be wrong.</Empty></Page>;
  const p = svc.initPerson(found); const pz = p.posture;
  const noMfa = p.suspended ? "This member is suspended. Resume them first." : "Not enrolled in MFA, so there is nothing to reset. If they forgot their password, choose Recover password.";
  const canReset = p.mfa && !p.suspended;
  const k = p.contractor ? p.details ?? {} : null; const state = k ? contractorState(k, today()) : null; // BP-017
  const roleWhy = svc.whyCannotRequestMfaReset(); // GAP-039
  const self = sodReason("self-service MFA reset is not allowed, ask another admin", p.name); const selfOff = sodReason("you cannot offboard yourself", p.name);
  const ownRecovery = sodReason("you cannot ask to restore your own sign-in", p.name);
  return (
    <Page title={p.name} back={back} acts={<>
      {p.mfa ? <Chip cls="ok" icon="check">MFA enrolled</Chip> : <Chip cls="neutral" icon="dot">No MFA</Chip>}<Chip cls="neutral" icon="user">{p.employment}</Chip>{p.suspended ? <StatusChip s="Suspended" /> : null}<ContractorChips p={p} />
      {canAct ? <>
        <button className="btn btn-ghost" disabled={!!roleWhy || !canReset || !!self} title={roleWhy || self || (canReset ? undefined : noMfa)} onClick={() => resetMfa(id)}><Icon name="refresh" />Reset MFA</button>
        {!p.mfa && !p.contractor && !p.suspended ? <button className="btn btn-ghost" disabled={!!svc.recoveryWhy(p) || !!ownRecovery} title={svc.recoveryWhy(p) || ownRecovery || undefined} onClick={() => recover(id)}><Icon name="mail" />Recover password</button> : null}
        {k ? <button className="btn btn-ghost" onClick={() => L.openModal(`Details of ${p.name}`, (close) => <ContractorDetailsForm id={id} start={k} close={close} />)}><Icon name="edit" />{state?.detailsMissing ? "Complete details" : "Edit details"}</button> : null}
        <button className="btn btn-secondary" disabled={!!selfOff} title={selfOff || undefined} onClick={() => L.openModal("Offboard " + p.name, (close) => <OffboardForm id={id} close={close} />)}><Icon name="x" />Offboard</button>
      </> : null}
    </>}>
      <div className="scroll rec-scroll">
        <div className="rec-grid">
          <div className="rec-main">
            <div className="card"><div className="c-head"><h2>Device posture</h2>{p.device === "Not connected" ? null : <span style={{ marginInlineStart: "auto" }}><DeviceChip d={p.device} /></span>}</div><div className="c-body">
              {p.device === "Not connected" ? <p className="field help" style={{ margin: 0 }}>Not connected. Device posture appears here once a device management integration is connected.</p> : <>
              <Row k="Operating system" v={pz.os} ok={!/EOL/.test(pz.os)} />
              <Row k="Disk encryption" v={pz.encryption} ok={pz.encryption === "On"} />
              <Row k="Antivirus" v={pz.antivirus} ok={pz.antivirus === "On"} />
              <Row k="Screen lock" v={pz.screenLock} ok={pz.screenLock === "On"} />
              <Row k="Password manager" v={pz.passwordMgr} ok={pz.passwordMgr === "In use"} />
              </>}
            </div></div>
            <div className="card"><div className="c-head"><h2>Accounts owned</h2><span className="sub">{p.accounts.length}</span></div><div className="c-body flush" style={{ padding: 0 }}>
              {p.accounts.length ? (
                <Table cols={[{ t: "System" }, { t: "Level" }]}>
                  {p.accounts.map((a: { system: string; level: string }, i: number) => <tr key={a.system + i}><td className="strong">{a.system}</td><td>{a.level}</td></tr>)}
                </Table>
              ) : <Empty icon="access" title="No linked accounts">No accounts are linked to this person.</Empty>}
            </div></div>
          </div>
          <aside className="rec-side">
            <div className="card"><div className="c-head"><h2>Details</h2></div><div className="c-body">
              <dl className="meta-grid"><dt>Role</dt><dd>{p.role}</dd><dt>Department</dt><dd>{p.dept}</dd><dt>Employment</dt><dd>{p.employment}</dd><dt>MFA</dt><dd>{p.mfa ? "Enrolled" : "Not enrolled"}</dd><dt>Device</dt><dd>{p.device}</dd>{k ? <><dt>Work email</dt><dd>{k.email || "Missing"}</dd><dt>Company</dt><dd>{k.company || "Missing"}</dd><dt>Sponsor</dt><dd>{k.sponsor || "Missing"}</dd><dt>End date</dt><dd>{k.endDate || "Missing"}</dd></> : null}{p.suspended ? <><dt>Suspended</dt><dd>Since {new Date(p.suspended.at).toISOString().slice(0, 10)}{seesWhy && p.suspended.reason ? `: ${p.suspended.reason}` : ""}. A company admin resumes them in Team &amp; Rules.</dd></> : null}</dl>
              {canAct ? (roleWhy || self || selfOff || !canReset ? <ul className="field help" role="note" style={{ margin: "8px 0 0", paddingLeft: 18 }}>
                {roleWhy || self || !canReset ? <li>Reset MFA: {roleWhy || self || noMfa}</li> : null}
                {selfOff ? <li>Offboard: {selfOff}</li> : null}
              </ul> : null) : <p className="field help" role="note">Read-only for your role. Admins and owners reset MFA and offboard people.</p>}
            </div></div>
          </aside>
        </div>
      </div>
    </Page>
  );
}
