import { useEffect, useState } from "react";
import { Chip, DataTable, Empty, Icon, type DTColumn } from "@/components/ui";
import { LayerFoot, useLayer } from "@/hooks/useLayer";
import { apiMessage, utcMin } from "@/components/kit/serverRequests";
import { domainClaimBlock, normalDomain, RECHECK_DAYS, UNVERIFY_AFTER } from "@/lib/ssoDomains";
import { unlessTyped } from "@/lib/unlessTyped";
import * as svc from "@/services/team";
import { useClosingWhy, WhileClosing } from "@/components/kit/ClosingBanner";

/* SSO phase S1 (docs/architecture/SSO_SCIM_PLAN.md section 4.1; SOD_MATRIX section 35): the company's email domains. An admin adds one and
   publishes the TXT record shown; Verify looks it up. Single sign-on and SCIM (later phases) will accept only addresses in Verified domains.
   The Company Owner, or an admin they delegated settings to, changes them; other admins see them. The server checks every rule again,
   including that another company has not verified the same domain first. */

const STATUS: Record<svc.DomainView["status"], React.ReactNode> = {
  Verified: <Chip cls="ok" icon="check">Verified</Chip>,
  Pending: <Chip cls="warn" icon="clock">Waiting for the record</Chip>,
  Unverified: <Chip cls="bad" icon="alert">Record missing</Chip>,
};

export function ApiSsoDomains() {
  const L = useLayer(); const closing = useClosingWhy();
  const [data, setData] = useState<svc.DomainsView | null>(null); const [loadErr, setLoadErr] = useState("");
  const [domain, setDomain] = useState(""); const [err, setErr] = useState(""); const [busy, setBusy] = useState<string | null>(null);
  const load = () => svc.getDomains().then((x) => { setData(x); setLoadErr(""); }, (e) => setLoadErr(apiMessage(e, "Could not load the domains")));
  useEffect(() => { void load(); }, []);
  if (loadErr) return <p role="alert" style={{ color: "var(--bad-ink)" }}><Icon name="alert" /> {loadErr}</p>;
  if (!data) return <p className="field help" aria-busy="true">Loading domains…</p>;
  if (!data.entitled) return <Empty icon="shieldcheck" title="Single sign-on is not in your plan">Verified domains, single sign-on and SCIM provisioning come with the Professional and Enterprise plans. A company admin or Billing admin can change the plan in Billing.</Empty>;
  const listed = data.domains.map((x) => x.domain);
  const typed = normalDomain(domain); const why = typed ? domainClaimBlock(typed, listed) : null;
  const add = async (e: React.FormEvent) => {
    e.preventDefault(); setErr("");
    const block = domainClaimBlock(typed, listed); if (block) { setErr(block); return; }
    setBusy("add");
    try { const x = await svc.addDomain(typed); setDomain(unlessTyped(domain, "")); L.toast(`${x.domain} added. Publish its TXT record, then choose Verify.`); await load(); }
    catch (x) { setErr(apiMessage(x, "Could not add the domain")); }
    finally { setBusy(null); }
  };
  const verify = async (r: svc.DomainView) => {
    setBusy(r.id);
    try { await svc.verifyDomain(r.id); L.toast(`${r.domain} is verified`); }
    catch (x) { L.toast(apiMessage(x, "Could not verify the domain"), "bad"); }
    finally { setBusy(null); await load(); }
  };
  const remove = (r: svc.DomainView) => L.openModal(`Remove ${r.domain}`, (close) => <Remove d={r} close={close} done={load} />);
  const copy = async (text: string, what: string) => {
    try { await navigator.clipboard.writeText(text); L.toast(`${what} copied`); } catch { L.toast(`Copy is not allowed here. Select the ${what.toLowerCase()} and copy it.`, "bad"); }
  };
  const cols: DTColumn<svc.DomainView>[] = [
    { key: "domain", header: "Domain", value: (r) => r.domain, locked: true, render: (r) => <span className="strong">{r.domain}</span> },
    { key: "status", header: "Status", value: (r) => r.status, render: (r) => STATUS[r.status] },
    { key: "record", header: "TXT record to publish", value: (r) => `${r.host} ${r.value}`, render: (r) => (
      <div style={{ display: "grid", gap: 2, minWidth: 0 }}>
        <span className="num" style={{ overflowWrap: "anywhere" }}><span style={{ color: "var(--muted)" }}>Name </span>{r.host}</span>
        <span className="num" style={{ overflowWrap: "anywhere" }}><span style={{ color: "var(--muted)" }}>Value </span>{r.value}</span>
      </div>) },
    { key: "checked", header: "Checked", value: (r) => r.lastCheckAt ?? 0, render: (r) => (
      <span className="num" style={{ color: "var(--muted)", whiteSpace: "nowrap" }}>
        {r.lastCheckAt ? utcMin(r.lastCheckAt) : "Not yet"}{r.status === "Verified" && r.failures ? ` (missing ${r.failures} of ${UNVERIFY_AFTER})` : ""}
      </span>) },
    { key: "by", header: "Added by", value: (r) => r.createdBy, render: (r) => r.createdBy },
  ];
  const noEdit = closing ?? (data.canEdit ? null : "Only the Company Owner, or an admin they asked to manage settings, changes domains.");
  return (
    <section aria-labelledby="sso-dom-h">
      <div className="sectitle" id="sso-dom-h" style={{ marginTop: 0 }}>Verified domains</div>
      <p className="field help" style={{ margin: "0 0 8px" }}>
        Prove your company owns its email domains before single sign-on and SCIM provisioning use them: they will accept only addresses in a verified domain. Add a domain, publish the TXT record shown at your DNS provider, then choose Verify. Selvara checks each verified domain again every {RECHECK_DAYS} days; if the record is missing {UNVERIFY_AFTER} times in a row, the domain is no longer verified and the admins are told. A domain can be verified by one company only. Subdomains are verified one by one. Every change is audited.
      </p>
      <DataTable<svc.DomainView> id="team-sso-domains" label="Verified domains" rows={data.domains} rowKey={(r) => r.id} rowLabel={(r) => r.domain}
        columns={cols} emptyText="No domains yet. Add your company's email domain below."
        rowActions={(r) => [
          { label: r.status === "Verified" ? `Check ${r.domain} now` : `Verify ${r.domain}`, run: () => void verify(r), whyNot: noEdit ?? (busy ? "Checking another domain…" : null) },
          { label: "Copy record name", run: () => void copy(r.host, "Record name") },
          { label: "Copy record value", run: () => void copy(r.value, "Record value") },
          { label: `Remove ${r.domain}`, run: () => remove(r), whyNot: noEdit },
        ]} />
      {data.canEdit ? (
        <>
          <WhileClosing><form onSubmit={add} noValidate style={{ display: "grid", gridTemplateColumns: "minmax(0, 1fr) auto", gap: 8, alignItems: "end", marginTop: 8, maxWidth: 520 }}>
            <div className="field" style={{ margin: 0 }}><label htmlFor="sso-dom">Email domain</label>
              <input className="input" id="sso-dom" placeholder="acme.example" maxLength={253} autoComplete="off" spellCheck={false} value={domain}
                onChange={(e) => { setDomain(e.target.value); setErr(""); }} aria-invalid={!!(err || why)} aria-describedby={err || why ? "sso-dom-err" : undefined} /></div>
            <button type="submit" className="btn btn-secondary" disabled={busy === "add"}><Icon name="plus" />Add domain</button>
          </form></WhileClosing>
          <p className="field help" id="sso-dom-err" role="alert" style={{ color: "var(--bad-ink)", display: err || why ? "block" : "none", marginTop: 6 }}>{err || why ? <><Icon name="alert" /> {err || why}</> : null}</p>
        </>
      ) : <p className="field help" style={{ marginTop: 8 }}><Icon name="access" /> {noEdit}</p>}
    </section>
  );
}

function Remove({ d, close, done }: { d: svc.DomainView; close: () => void; done: () => Promise<void> }) {
  const L = useLayer(); const [busy, setBusy] = useState(false); const [err, setErr] = useState("");
  const go = async () => {
    setBusy(true); setErr("");
    try { await svc.removeDomain(d.id); close(); L.toast(`${d.domain} removed`); await done(); }
    catch (x) { setErr(apiMessage(x, "Could not remove the domain")); setBusy(false); }
  };
  return (
    <>
      <p style={{ marginTop: 0 }}>{d.status === "Verified"
        ? `Single sign-on and SCIM will no longer accept addresses at ${d.domain}. To use it again, add it and publish a new record.`
        : `${d.domain} is not verified yet. Removing it discards its record value.`}</p>
      {err ? <p role="alert" style={{ color: "var(--bad-ink)" }}><Icon name="alert" /> {err}</p> : null}
      <LayerFoot><button className="btn btn-secondary" onClick={close}>Cancel</button><button className="btn btn-danger" disabled={busy} onClick={() => void go()}>Remove domain</button></LayerFoot>
    </>
  );
}
