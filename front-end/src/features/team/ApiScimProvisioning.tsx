import { useCallback, useEffect, useState } from "react";
import { Chip, DataTable, Empty, Icon, SelectList, type DTColumn, IconAction } from "@/components/ui";
import { LayerFoot, useLayer } from "@/hooks/useLayer";
import { apiMessage, RequestsTable } from "@/components/kit/serverRequests";
import { SCIM_IPS_MAX, SCIM_TOKEN_DAYS, SCIM_TOKENS_ACTIVE_MAX, tokenRequestBlock } from "@/lib/scim";
import { ROLE_LABEL } from "@/lib/rules";
import { DUTY_LABEL, isDuty } from "@/lib/duties";
import { bumpData, useData } from "@/lib/store";
import * as svc from "@/services/team";
import { useClosingWhy } from "@/components/kit/ClosingBanner";

/* SSO phase S4 (docs/architecture/SSO_SCIM_PLAN.md section 4.7; SOD_MATRIX section 36): SCIM provisioning. The Company Owner, or an admin
   they delegated settings to, asks for a token; another company admin approves it; the requester sees it once. Changes the identity provider
   sent that need a person (a privileged member, or a burst) wait here for a company admin. Provisioning itself is turned on in Governance.
   The server checks every rule again; this screen only shows them. */

const TOKEN_CHIP = (s: string) =>
  s === "Active" ? <Chip cls="ok" icon="check">Active</Chip>
  : s === "Pending approval" ? <Chip cls="warn" icon="clock">Pending approval</Chip>
  : s === "Approved, not yet issued" ? <Chip cls="info" icon="access">Approved, open it</Chip>
  : <Chip cls="bad" icon="x">{s}</Chip>;

/** What a held change does, in a few words (the person is named beside it). */
const CHANGE_TEXT = (r: svc.ScimHeldView) => r.action === "delete" ? "Remove" : r.action === "deactivate" ? "Deactivate"
  : r.action === "role" ? `Make ${ROLE_LABEL[r.to ?? ""] ?? r.to} (was ${ROLE_LABEL[r.from ?? ""] ?? r.from})`
  : r.action === "duty" ? `Give the ${isDuty(r.to) ? DUTY_LABEL[r.to] : r.to} duty to` : `Give ${ROLE_LABEL[r.to ?? ""] ?? r.to} to`;

export function ApiScimProvisioning() {
  const L = useLayer(); const v = useData(); const closing = useClosingWhy();
  const [data, setData] = useState<svc.ScimView | null>(null); const [loadErr, setLoadErr] = useState("");
  const load = useCallback(() => svc.getScim().then((x) => { setData(x); setLoadErr(""); }, (e) => setLoadErr(apiMessage(e, "Could not load provisioning"))), []);
  useEffect(() => { void load(); }, [load, v]);
  if (loadErr) return <p role="alert" style={{ color: "var(--bad-ink)" }}><Icon name="alert" /> {loadErr}</p>;
  if (!data) return <p className="field help" aria-busy="true">Loading provisioning…</p>;
  if (!data.entitled) return <Empty icon="shieldcheck" title="SCIM provisioning is not in your plan">Verified domains, single sign-on and SCIM provisioning come with the Professional and Enterprise plans. A company admin or Billing admin can change the plan in Billing.</Empty>;
  const open = data.tokens.filter((t) => ["Active", "Pending approval", "Approved, not yet issued"].includes(t.status)).length;
  const noEdit = data.canEdit ? null : "Only the Company Owner, or an admin they asked to manage settings, asks for a SCIM token.";
  const copy = async (text: string, what: string) => { try { await navigator.clipboard.writeText(text); L.toast(`${what} copied`); } catch { L.toast(`Copy is not allowed here. Select the ${what.toLowerCase()} and copy it.`, "bad"); } };
  const reveal = (t: svc.ScimTokenView) => L.openModal(`SCIM token "${t.label}"`, (close) => <Reveal t={t} close={close} />);
  const revoke = (t: svc.ScimTokenView) => L.openModal(`Revoke "${t.label}"`, (close) => <Revoke t={t} close={close} />);
  const ask = () => L.openModal("Ask for a SCIM token", (close) => <Ask close={close} />);
  const decide = async (h: svc.ScimHeldView, how: "apply" | "discard") => {
    try { const r = await svc.decideScimHeld(h.id, how); L.toast(how === "discard" ? `${h.person}: change discarded` : r.status === "Requested" ? `Requested: another admin approves it in Requests` : `${h.person}: change applied${r.warning ? `. ${r.warning}` : ""}`); bumpData(); }
    catch (x) { L.toast(apiMessage(x, "Could not decide the change"), "bad"); }
  };
  const tokenCols: DTColumn<svc.ScimTokenView>[] = [
    { key: "label", header: "Token", value: (r) => r.label, locked: true, render: (r) => <span className="strong">{r.label}</span> },
    { key: "status", header: "Status", value: (r) => r.status, render: (r) => TOKEN_CHIP(r.status) },
    { key: "prefix", header: "Starts with", value: (r) => r.prefix, render: (r) => <span className="num">{r.prefix}</span> },
    { key: "expires", header: "Expires", value: (r) => r.expires, render: (r) => <span className="num">{r.expires}</span> },
    { key: "used", header: "Last used", value: (r) => r.lastUsed, render: (r) => <span className="num" style={{ color: "var(--muted)" }}>{r.lastUsed}{r.uses ? ` (${r.uses} calls)` : ""}</span> },
    { key: "ips", header: "From", value: (r) => r.ips.join(", "), render: (r) => (r.ips.length ? <span className="num">{r.ips.join(", ")}</span> : <span style={{ color: "var(--muted)" }}>Any address</span>) },
    { key: "by", header: "Requested by", value: (r) => r.requestedBy, render: (r) => r.requestedBy },
  ];
  const heldCols: DTColumn<svc.ScimHeldView>[] = [
    { key: "person", header: "Person", value: (r) => r.person, locked: true, render: (r) => <span className="strong">{r.person} <span style={{ color: "var(--muted)" }}>{r.userName}</span></span> },
    { key: "action", header: "Change", value: (r) => r.action, render: (r) => CHANGE_TEXT(r) },
    { key: "why", header: "Held because", value: (r) => r.why, render: (r) => (r.why === "privileged" ? <Chip cls="warn" icon="access">Privileged person</Chip>
      : r.why === "mapping" ? <Chip cls="info" icon="access">A mapped group asks for it</Chip> : <Chip cls="warn" icon="alert">More than {data.bulkHold} in 10 minutes</Chip>) },
    { key: "when", header: "Received", value: (r) => r.when, render: (r) => <span className="num">{r.when}</span> },
    { key: "token", header: "Token", value: (r) => r.tokenLabel, render: (r) => r.tokenLabel },
  ];
  return (
    <section aria-labelledby="scim-h">
      <div className="sectitle" id="scim-h" style={{ marginTop: 0 }}>SCIM provisioning</div>
      <p className="field help" style={{ margin: "0 0 8px" }}>
        Your identity provider (for example Okta or Microsoft Entra ID) can add, update, deactivate and remove people here. It may add only addresses in a verified domain (Single sign-on tab). A new person joins as Member; an existing member keeps their role. Deactivating someone offboards them: their items move to the Company Owner. The identity provider cannot remove one of your last two admins, and a change about an admin or the Company Owner, or more than {data.bulkHold} deactivations in 10 minutes, waits below for a company admin. Every change is audited.
      </p>
      <p className="field help" style={{ margin: "0 0 8px" }}>
        {data.enabled ? <Chip cls="ok" icon="check">Provisioning is on</Chip> : <Chip cls="warn" icon="alert">Provisioning is off</Chip>}{" "}
        {data.enabled ? "The identity provider's calls are accepted with an active token." : "Calls are refused until it is turned on in the Governance tab (Identity). Turning it on needs a second admin."}
      </p>
      <div className="field" style={{ maxWidth: 640 }}>
        <label htmlFor="scim-base">SCIM base URL</label>
        <div style={{ display: "grid", gridTemplateColumns: "minmax(0, 1fr) auto", gap: 8 }}>
          <input className="input num" id="scim-base" readOnly value={data.baseUrl} onFocus={(e) => e.currentTarget.select()} />
          <IconAction icon="copy" label="Copy" onClick={() => void copy(data.baseUrl, "Base URL")} />
        </div>
      </div>
      <div className="sectitle">Tokens</div>
      <DataTable<svc.ScimTokenView> id="team-scim-tokens" label="SCIM tokens" rows={data.tokens} rowKey={(r) => r.id} rowLabel={(r) => r.label} columns={tokenCols}
        emptyText="No tokens yet. Ask for one, then give it and the base URL to your identity provider."
        rowActions={(r) => [
          ...(r.revealable ? [{ label: `Open "${r.label}" (shown once)`, run: () => reveal(r), whyNot: closing }] : []),
          { label: `Revoke "${r.label}"`, run: () => revoke(r), whyNot: closing ?? (["Revoked", "Expired", "Not approved"].includes(r.status) ? "This token is no longer active." : null) },
        ]} />
      <p className="field help" style={{ marginTop: 8 }}>
        {data.canEdit
          ? <button type="button" className="btn btn-secondary" onClick={ask} title={closing ?? undefined} disabled={!!closing || open >= SCIM_TOKENS_ACTIVE_MAX}><Icon name="plus" />Ask for a token</button>
          : <><Icon name="access" /> {noEdit}</>}
        {data.canEdit && open >= SCIM_TOKENS_ACTIVE_MAX ? <> At most {SCIM_TOKENS_ACTIVE_MAX} tokens: revoke one first.</> : null}
      </p>
      <ScimGroups />
      <div className="sectitle">Requests</div>
      <RequestsTable id="team-scim-requests" load={svc.scimRequests} decide={svc.decideScimRequest} note={`Tokens and group mappings. Another company admin approves each; a token's requester then opens it once, within ${data.revealMinutes} minutes. Nobody approves their own request.`} />
      <div className="sectitle">Held changes</div>
      <DataTable<svc.ScimHeldView> id="team-scim-held" label="Held changes" rows={data.held} rowKey={(r) => r.id} rowLabel={(r) => r.person} columns={heldCols}
        emptyText="Nothing is waiting. Changes that need a company admin appear here."
        rowActions={(r) => [
          { label: `${r.action === "grant" || r.action === "duty" ? "Ask a second admin" : "Apply"}: ${CHANGE_TEXT(r).toLowerCase()} ${r.person}`, run: () => void decide(r, "apply"), whyNot: closing ?? (r.userId === data.me ? "Another company admin decides a change about you." : null) },
          { label: "Discard", run: () => void decide(r, "discard"), whyNot: closing ?? (r.userId === data.me ? "Another company admin decides a change about you." : null) },
        ]} />
      <p className="field help" style={{ marginTop: 6 }}>{data.linked} {data.linked === 1 ? "person is" : "people are"} linked to the identity provider. Erasing a person&apos;s account stays with Selvara support.</p>
    </section>
  );
}

function Ask({ close }: { close: () => void }) {
  const L = useLayer(); const [label, setLabel] = useState(""); const [days, setDays] = useState<number>(SCIM_TOKEN_DAYS[0]); const [ips, setIps] = useState("");
  const [err, setErr] = useState(""); const [busy, setBusy] = useState(false);
  const list = ips.split(/[\s,]+/).map((x) => x.trim()).filter(Boolean);
  const go = async () => {
    const why = tokenRequestBlock(label.trim(), days, list); if (why) { setErr(why); return; }
    setBusy(true); setErr("");
    try { await svc.requestScimToken(label.trim(), days, list); close(); L.toast("Token requested. Another company admin approves it."); bumpData(); }
    catch (x) { setErr(apiMessage(x, "Could not ask for the token")); setBusy(false); }
  };
  return (
    <>
      <div className="field"><label htmlFor="scim-label">Label</label><input className="input" id="scim-label" maxLength={80} placeholder="Okta production" value={label} onChange={(e) => { setLabel(e.target.value); setErr(""); }} /></div>
      <div className="field"><label htmlFor="scim-days">Expires after</label>
        <SelectList className="select" id="scim-days" value={days} onChange={(e) => setDays(Number(e.target.value))}>{SCIM_TOKEN_DAYS.map((d) => <option key={d} value={d}>{d} days</option>)}</SelectList></div>
      <div className="field"><label htmlFor="scim-ips">Accept calls only from (optional)</label>
        <input className="input num" id="scim-ips" placeholder="203.0.113.0/24, 2001:db8::/48" value={ips} onChange={(e) => { setIps(e.target.value); setErr(""); }} maxLength={600} aria-describedby="scim-ips-help" />
        <p className="field help" id="scim-ips-help">Up to {SCIM_IPS_MAX} addresses or networks, IPv4 (at most /16) or IPv6 (at most /32), from your identity provider&apos;s documentation. Empty: any address.</p></div>
      {err ? <p role="alert" style={{ color: "var(--bad-ink)" }}><Icon name="alert" /> {err}</p> : null}
      <LayerFoot><button className="btn btn-secondary" onClick={close}>Cancel</button><button className="btn btn-primary" disabled={busy} onClick={() => void go()}>Ask for approval</button></LayerFoot>
    </>
  );
}

function Reveal({ t, close }: { t: svc.ScimTokenView; close: () => void }) {
  const L = useLayer(); const [out, setOut] = useState<{ full?: string; baseUrl?: string; message?: string } | null>(null); const [err, setErr] = useState(""); const [busy, setBusy] = useState(false);
  const go = async () => {
    setBusy(true);
    try { const r = await svc.revealScimToken(t.id); setOut(r); bumpData(); }
    catch (x) { setErr(apiMessage(x, "Could not open the token")); }
    finally { setBusy(false); }
  };
  const copy = async () => { try { await navigator.clipboard.writeText(out?.full ?? ""); L.toast("Token copied"); } catch { L.toast("Copy is not allowed here. Select the token and copy it.", "bad"); } };
  return (
    <>
      {!out ? <p style={{ marginTop: 0 }}>The token is created now and shown once. Paste it into your identity provider&apos;s SCIM settings with the base URL. Selvara keeps only a fingerprint of it: if it is lost, revoke it and ask for a new one.</p>
        : out.full ? <>
          <div className="field"><label htmlFor="scim-full">Token (shown once)</label><input className="input num" id="scim-full" readOnly value={out.full} onFocus={(e) => e.currentTarget.select()} /></div>
          <p className="field help"><Icon name="alert" /> Close this window only after you have saved the token in your identity provider.</p>
        </> : <p role="alert"><Icon name="alert" /> {out.message}</p>}
      {err ? <p role="alert" style={{ color: "var(--bad-ink)" }}><Icon name="alert" /> {err}</p> : null}
      <LayerFoot>
        {out?.full ? <button className="btn btn-secondary" onClick={() => void copy()}><Icon name="copy" />Copy token</button> : null}
        {!out ? <button className="btn btn-primary" disabled={busy} onClick={() => void go()}>Show the token</button> : <button className="btn btn-primary" onClick={close}>Done</button>}
      </LayerFoot>
    </>
  );
}

function Revoke({ t, close }: { t: svc.ScimTokenView; close: () => void }) {
  const L = useLayer(); const [busy, setBusy] = useState(false); const [err, setErr] = useState("");
  const go = async () => {
    setBusy(true); setErr("");
    try { await svc.revokeScimToken(t.id); close(); L.toast(`"${t.label}" revoked`); bumpData(); }
    catch (x) { setErr(apiMessage(x, "Could not revoke the token")); setBusy(false); }
  };
  return (
    <>
      <p style={{ marginTop: 0 }}>The identity provider&apos;s next call with this token is refused. People already provisioned stay as they are.</p>
      {err ? <p role="alert" style={{ color: "var(--bad-ink)" }}><Icon name="alert" /> {err}</p> : null}
      <LayerFoot><button className="btn btn-secondary" onClick={close}>Cancel</button><button className="btn btn-danger" disabled={busy} onClick={() => void go()}>Revoke token</button></LayerFoot>
    </>
  );
}

/** SSO phase S5: the groups the identity provider pushed, and the role each maps to. The Company Owner or a delegated admin asks for a
 *  mapping; another admin approves it (Requests). Company Admin and Billing admin are never given by a group directly. */
function ScimGroups() {
  const L = useLayer(); const v = useData(); const closing = useClosingWhy();
  const [data, setData] = useState<svc.ScimGroupsView | null>(null); const [err, setErr] = useState("");
  useEffect(() => { let on = true; svc.getScimGroups().then((x) => { if (on) { setData(x); setErr(""); } }, (e) => { if (on) setErr(apiMessage(e, "Could not load the groups")); }); return () => { on = false; }; }, [v]);
  if (err) return <p role="alert" style={{ color: "var(--bad-ink)" }}><Icon name="alert" /> {err}</p>;
  if (!data) return <p className="field help" aria-busy="true">Loading groups…</p>;
  const name = (r: string | null | undefined) => (r ? data.roles.find((x) => x.id === r)?.label ?? r : "Not mapped");
  const duty = (x: string) => data.duties.find((y) => y.id === x)?.label ?? x;
  /** A mapping in words: the role (or no role change) and its duties. */
  const mapping = (role: string | null | undefined, duties: readonly string[] = []) => [role ? name(role) : duties.length ? "No role change" : "Not mapped", ...duties.map(duty)].join(" + ");
  const cols: DTColumn<svc.ScimGroupView>[] = [
    { key: "name", header: "Group", value: (r) => r.displayName, locked: true, render: (r) => <span className="strong">{r.displayName}</span> },
    { key: "members", header: "Members", value: (r) => r.members, render: (r) => <span className="num">{r.members}</span> },
    { key: "role", header: "Maps to", value: (r) => mapping(r.role, r.duties), render: (r) => (r.role || r.duties.length ? <Chip cls="ok" icon="check">{mapping(r.role, r.duties)}</Chip> : <span style={{ color: "var(--muted)" }}>Not mapped</span>) },
    { key: "pending", header: "Waiting", value: (r) => r.pendingRole ?? "", render: (r) => (r.approvalId !== undefined ? <Chip cls="warn" icon="clock">{r.pendingRole || r.pendingDuties?.length ? `To ${mapping(r.pendingRole, r.pendingDuties)}` : "Remove mapping"}</Chip> : null) },
  ];
  const noEdit = data.canEdit ? null : "Only the Company Owner, or an admin they asked to manage settings, maps groups.";
  const map = (g: svc.ScimGroupView) => L.openModal(`Map "${g.displayName}"`, (close) => <MapGroup g={g} data={data} close={close} />);
  return (
    <>
      <div className="sectitle">Groups</div>
      <p className="field help" style={{ margin: "0 0 8px" }}>
        Groups your identity provider pushes. A group mapped to Member, Risk Analyst or Process Owner sets the role of its provisioned members: the highest among their groups. Someone who leaves every such group goes back to Member, once; a role an admin set for anyone in no such group stays. Company Admin and Billing admin are never given by a group: each person waits under Held changes for an admin to ask a second admin. Admins, the Company Owner and the deputy keep their role whatever their groups. A mapping can also give duties: one that decides nothing is added at once; Compliance Lead, Risk Committee member and Internal Auditor wait under Held changes for each person; on the Regulated plan a toxic combination is never given. Leaving the group takes away only the duties a group gave. A mapping applies once another admin approves it.
      </p>
      <DataTable<svc.ScimGroupView> id="team-scim-groups" label="Groups" rows={data.groups} rowKey={(r) => r.id} rowLabel={(r) => r.displayName} columns={cols}
        emptyText="No groups yet. Assign groups to the Selvara app in your identity provider and push them."
        rowActions={(r) => [{ label: `Map ${r.displayName} to a role or duties`, run: () => map(r), whyNot: closing ?? noEdit ?? (r.approvalId !== undefined ? "A change to this mapping is waiting for approval." : null) }]} />
    </>
  );
}

function MapGroup({ g, data, close }: { g: svc.ScimGroupView; data: svc.ScimGroupsView; close: () => void }) {
  const roles = data.roles;
  const L = useLayer(); const [role, setRole] = useState(g.role ?? ""); const [duties, setDuties] = useState<string[]>(g.duties); const [err, setErr] = useState(""); const [busy, setBusy] = useState(false);
  const reviewed = roles.find((x) => x.id === role)?.reviewed;
  const asked = data.duties.filter((x) => x.reviewed && duties.includes(x.id)).map((x) => x.label);
  const same = role === (g.role ?? "") && [...duties].sort().join() === [...g.duties].sort().join();
  const go = async () => {
    setBusy(true); setErr("");
    try { await svc.requestScimMapping(g.id, role, duties); close(); L.toast("Mapping requested. Another company admin approves it in Requests."); bumpData(); }
    catch (x) { setErr(apiMessage(x, "Could not ask for the mapping")); setBusy(false); }
  };
  return (
    <>
      <div className="field"><label htmlFor="scim-map-role">Role for members of {g.displayName}</label>
        <SelectList className="select" id="scim-map-role" value={role} onChange={(e) => { setRole(e.target.value); setErr(""); }}>
          <option value="">Not mapped</option>{roles.map((r) => <option key={r.id} value={r.id}>{r.label}</option>)}
        </SelectList></div>
      <p className="field help">{reviewed ? "Nobody gets this role from the group alone: each member waits under Held changes for an admin, and a second admin approves each request." : `${g.members} member${g.members === 1 ? "" : "s"} may change role once another admin approves this mapping.`}</p>
      <fieldset style={{ border: 0, padding: 0, margin: "8px 0 0" }}>
        <legend className="field help" style={{ marginBottom: 8 }}>Duties for members of {g.displayName} (optional)</legend>
        {data.duties.map((x) => (
          <label key={x.id} style={{ display: "flex", gap: 8, alignItems: "flex-start", marginBottom: 6 }} title={x.help}>
            <input type="checkbox" checked={duties.includes(x.id)} onChange={(e) => { setErr(""); setDuties(e.target.checked ? [...duties, x.id] : duties.filter((y) => y !== x.id)); }} />
            <span>{x.label}{x.reviewed ? <span className="field help" style={{ margin: 0 }}> (a second admin approves it for each person)</span> : null}{x.recordedOnly ? <span className="field help" style={{ margin: 0 }}> (recorded only: it opens and decides nothing yet)</span> : null}</span>
          </label>
        ))}
      </fieldset>
      {asked.length ? <p className="field help">{asked.join(", ")}: nobody gets {asked.length === 1 ? "this duty" : "these duties"} from the group alone. Each member waits under Held changes, and a second admin approves each request.</p> : null}
      {data.tier === "regulated" ? <p className="field help"><Icon name="shieldcheck" /> Regulated plan: a duty that would make a toxic combination for a person is not given to them, and the attempt is in the audit log.</p> : null}
      {err ? <p role="alert" style={{ color: "var(--bad-ink)" }}><Icon name="alert" /> {err}</p> : null}
      <LayerFoot><button className="btn btn-secondary" onClick={close}>Cancel</button><button className="btn btn-primary" disabled={busy || same} onClick={() => void go()}>Ask for approval</button></LayerFoot>
    </>
  );
}
