import { useCallback, useEffect, useState } from "react";
import { Chip, DataTable, Empty, Icon, SelectList, type DTColumn } from "@/components/ui";
import { LayerFoot, useLayer } from "@/hooks/useLayer";
import { apiMessage, RequestsTable } from "@/components/kit/serverRequests";
import { SCIM_IPS_MAX, SCIM_TOKEN_DAYS, SCIM_TOKENS_ACTIVE_MAX, tokenRequestBlock } from "@/lib/scim";
import { bumpData, useData } from "@/lib/store";
import * as svc from "@/services/team";

/* SSO phase S4 (docs/architecture/SSO_SCIM_PLAN.md section 4.7; SOD_MATRIX section 36): SCIM provisioning. The Company Owner, or an admin
   they delegated settings to, asks for a token; another company admin approves it; the requester sees it once. Changes the identity provider
   sent that need a person (a privileged member, or a burst) wait here for a company admin. Provisioning itself is turned on in Governance.
   The server checks every rule again; this screen only shows them. */

const TOKEN_CHIP = (s: string) =>
  s === "Active" ? <Chip cls="ok" icon="check">Active</Chip>
  : s === "Pending approval" ? <Chip cls="warn" icon="clock">Pending approval</Chip>
  : s === "Approved, not yet issued" ? <Chip cls="info" icon="access">Approved, open it</Chip>
  : <Chip cls="bad" icon="x">{s}</Chip>;

export function ApiScimProvisioning() {
  const L = useLayer(); const v = useData();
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
    try { await svc.decideScimHeld(h.id, how); L.toast(how === "apply" ? `${h.person}: change applied` : `${h.person}: change discarded`); bumpData(); }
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
    { key: "action", header: "Change", value: (r) => r.action, render: (r) => (r.action === "delete" ? "Remove" : "Deactivate") },
    { key: "why", header: "Held because", value: (r) => r.why, render: (r) => (r.why === "privileged" ? <Chip cls="warn" icon="access">Privileged person</Chip> : <Chip cls="warn" icon="alert">More than {data.bulkHold} in 10 minutes</Chip>) },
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
          <button type="button" className="btn btn-secondary" onClick={() => void copy(data.baseUrl, "Base URL")}><Icon name="copy" />Copy</button>
        </div>
      </div>
      <div className="sectitle">Tokens</div>
      <DataTable<svc.ScimTokenView> id="team-scim-tokens" label="SCIM tokens" rows={data.tokens} rowKey={(r) => r.id} rowLabel={(r) => r.label} columns={tokenCols}
        emptyText="No tokens yet. Ask for one, then give it and the base URL to your identity provider."
        rowActions={(r) => [
          ...(r.revealable ? [{ label: `Open "${r.label}" (shown once)`, run: () => reveal(r) }] : []),
          { label: `Revoke "${r.label}"`, run: () => revoke(r), whyNot: ["Revoked", "Expired", "Not approved"].includes(r.status) ? "This token is no longer active." : null },
        ]} />
      <p className="field help" style={{ marginTop: 8 }}>
        {data.canEdit
          ? <button type="button" className="btn btn-secondary" onClick={ask} disabled={open >= SCIM_TOKENS_ACTIVE_MAX}><Icon name="plus" />Ask for a token</button>
          : <><Icon name="access" /> {noEdit}</>}
        {data.canEdit && open >= SCIM_TOKENS_ACTIVE_MAX ? <> At most {SCIM_TOKENS_ACTIVE_MAX} tokens: revoke one first.</> : null}
      </p>
      <div className="sectitle">Token requests</div>
      <RequestsTable id="team-scim-requests" load={svc.scimRequests} decide={svc.decideScimRequest} note={`Another company admin approves a token; the requester then opens it once, within ${data.revealMinutes} minutes. Nobody approves their own request.`} />
      <div className="sectitle">Held changes</div>
      <DataTable<svc.ScimHeldView> id="team-scim-held" label="Held changes" rows={data.held} rowKey={(r) => r.id} rowLabel={(r) => r.person} columns={heldCols}
        emptyText="Nothing is waiting. Changes that need a company admin appear here."
        rowActions={(r) => [
          { label: `Apply: ${r.action === "delete" ? "remove" : "deactivate"} ${r.person}`, run: () => void decide(r, "apply"), whyNot: r.userId === data.me ? "Another company admin decides a change about you." : null },
          { label: "Discard", run: () => void decide(r, "discard"), whyNot: r.userId === data.me ? "Another company admin decides a change about you." : null },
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
        <input className="input num" id="scim-ips" placeholder="203.0.113.0/24, 198.51.100.7" value={ips} onChange={(e) => { setIps(e.target.value); setErr(""); }} aria-describedby="scim-ips-help" />
        <p className="field help" id="scim-ips-help">Up to {SCIM_IPS_MAX} IPv4 addresses or /24 networks, from your identity provider&apos;s documentation. Empty: any address.</p></div>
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
