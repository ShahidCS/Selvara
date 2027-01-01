import { useEffect, useState } from "react";
import { Chip, DataTable, Icon, type DTColumn } from "@/components/ui";
import { useLayer } from "@/hooks/useLayer";
import { apiMessage, utcMin } from "@/components/kit/serverRequests";
import { TRUSTED_LABEL_MAX, trustedNetBlock } from "@/lib/trustedNets";
import { bumpData, useData } from "@/lib/store";
import { unlessTyped } from "@/lib/unlessTyped";
import * as svc from "@/services/team";
import { useClosingWhy, WhileClosing } from "@/components/kit/ClosingBanner";

/* GAP-064 (CONTROLS AUTH-07; SOD_MATRIX section 12): the company's trusted office networks in production. A company admin requests one; a
   different company admin approves it under Requests, and only then is it trusted; removing one is immediate. A trusted network lifts the
   network block and the challenge step for this company's own members only: accounts still lock, two-step verification still applies, and
   platform accounts are never exempt. The server checks every rule again (lib/trustedNets.ts). */

interface Row { key: string; net: string; label: string; trusted: boolean; requestedBy: string; approvedBy: string; when: number; id?: string }

export function ApiTrustedNetworks() {
  const L = useLayer(); const v = useData(); const closing = useClosingWhy();
  const [data, setData] = useState<svc.TrustedNetsView | null>(null); const [loadErr, setLoadErr] = useState("");
  const [net, setNet] = useState(""); const [label, setLabel] = useState(""); const [err, setErr] = useState(""); const [busy, setBusy] = useState(false);
  const load = () => svc.getTrustedNets().then((x) => { setData(x); setLoadErr(""); }, (e) => setLoadErr(apiMessage(e, "Could not load the trusted networks")));
  useEffect(() => { void load(); }, [v]);
  if (loadErr) return <p className="errmsg errmsg-inherit" role="alert" style={{ marginTop: 20 }}><Icon name="alert" /><span>{loadErr}</span></p>;
  if (!data) return null;
  const rows: Row[] = [
    ...data.networks.map((n) => ({ key: n.id, id: n.id, net: n.net, label: n.label, trusted: true, requestedBy: n.requestedBy, approvedBy: n.approvedBy, when: n.at })),
    ...data.pending.map((n) => ({ key: n.approvalId, net: n.net, label: n.label, trusted: false, requestedBy: n.requestedBy, approvedBy: "", when: n.expiresAt })),
  ];
  const why = net.trim() && label.trim() ? trustedNetBlock(net, label, rows.map((r) => r.net)) : null;
  const request = async (e: React.FormEvent) => {
    e.preventDefault(); setErr("");
    const block = trustedNetBlock(net, label, rows.map((r) => r.net)); if (block) { setErr(block); return; }
    setBusy(true);
    try { await svc.requestTrustedNet(net.trim(), label.trim()); setNet(unlessTyped(net, "")); setLabel(unlessTyped(label, "")); L.toast(`Request sent: a different company admin approves trusting ${net.trim()} (Requests)`); await load(); bumpData(); }
    catch (x) { setErr(apiMessage(x, "Could not request the network")); }
    finally { setBusy(false); }
  };
  const remove = async (r: Row) => {
    if (!r.id) return;
    try { const n = await svc.removeTrustedNet(r.id); L.toast(`${n.net} is no longer trusted`); await load(); }
    catch (x) { L.toast(apiMessage(x, "Could not remove the network"), false); await load(); }
  };
  const cols: DTColumn<Row>[] = [
    { key: "net", header: "Network", value: (r) => r.net, locked: true, render: (r) => <span className="strong num">{r.net}</span> },
    { key: "label", header: "Office", value: (r) => r.label, render: (r) => r.label },
    { key: "status", header: "Status", value: (r) => (r.trusted ? "Trusted" : "Awaiting approval"),
      render: (r) => (r.trusted ? <Chip cls="ok" icon="check">Trusted</Chip> : <Chip cls="warn" icon="clock">Awaiting approval</Chip>) },
    { key: "who", header: "Requested and approved by", value: (r) => `${r.requestedBy} ${r.approvedBy}`,
      render: (r) => (r.trusted ? `${r.requestedBy}; approved by ${r.approvedBy}` : `${r.requestedBy}; a different admin approves it under Requests`) },
    { key: "when", header: "Date", value: (r) => r.when, render: (r) => <span className="num" style={{ color: "var(--muted)", whiteSpace: "nowrap" }}>{r.trusted ? `Trusted ${utcMin(r.when)}` : `Expires ${utcMin(r.when)}`}</span> },
  ];
  return (
    <section aria-labelledby="tn-h">
      <div className="sectitle" id="tn-h" style={{ marginTop: 20 }}>Trusted office networks</div>
      <p className="field help" style={{ margin: "0 0 8px" }}>
        Sign-ins to this company&apos;s accounts from these addresses are never blocked for repeated failures and skip the extra check, so one mistyping script can&apos;t lock out a whole office. Accounts still lock, two-step verification still applies, and platform accounts are never exempt. A different company admin approves each new network under Requests; removing one is immediate. Every change is audited. Your current address is <span className="num">{data.yourAddress}</span>.
      </p>
      <DataTable<Row> id="team-trusted-networks" label="Trusted office networks" rows={rows} rowKey={(r) => r.key} rowLabel={(r) => `${r.net} (${r.label})`}
        columns={cols} emptyText="No trusted networks. Nothing is exempt from the network block."
        rowActions={(r) => [{ label: `Remove ${r.net}`, run: () => void remove(r), whyNot: closing ?? (r.trusted ? null : "Not trusted yet: approve, reject or withdraw it under Requests.") }]} />
      <WhileClosing><form onSubmit={request} noValidate style={{ display: "grid", gridTemplateColumns: "1fr 1fr auto", gap: 8, alignItems: "end", marginTop: 8, maxWidth: 640 }}>
        <div className="field" style={{ margin: 0 }}><label htmlFor="atn-net">Address or /24 network</label>
          <input className="input num" id="atn-net" placeholder="203.0.113.0/24" maxLength={18} value={net} onChange={(e) => { setNet(e.target.value); setErr(""); }} aria-invalid={!!(err || why)} aria-describedby={err || why ? "atn-err" : undefined} /></div>
        <div className="field" style={{ margin: 0 }}><label htmlFor="atn-label">Office</label>
          <input className="input" id="atn-label" maxLength={TRUSTED_LABEL_MAX} placeholder="Head office" value={label} onChange={(e) => { setLabel(e.target.value); setErr(""); }} /></div>
        <button type="submit" className="btn btn-secondary" disabled={busy}><Icon name="check" />Request</button>
      </form></WhileClosing>
      <p className="field help" id="atn-err" role="alert" style={{ color: "var(--bad-ink)", display: err || why ? "block" : "none", marginTop: 6 }}>{err || why ? <><Icon name="alert" /> {err || why}</> : null}</p>
    </section>
  );
}
