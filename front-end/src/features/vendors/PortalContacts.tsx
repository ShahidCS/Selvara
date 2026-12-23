import { useSyncExternalStore } from "react";
import { Chip, DataTable, Icon, InfoTip, type DTColumn } from "@/components/ui";
import { askReason } from "@/components/kit/ReasonDialog";
import { useLayer } from "@/hooks/useLayer";
import { approvals } from "@/lib/approvals";
import { API_ON } from "@/lib/rbac";
import { useApp, useData } from "@/lib/store";
import { g4Meta } from "@/services/ws";
import { demoPortalContact } from "@/features/vendorportal";
import * as svc from "@/features/vendors/services/vendors";

/* The vendor portal's contacts as the company holds them (the addresses it sent questionnaires to), for admins and owners: whether each has an
   authenticator app, and the four-eyes reset for a contact who lost both the app and the recovery codes. A company admin asks with a reason;
   a different admin or owner approves it in "Vendor approvals" above (never the requester). Display only: the service and the server decide. */
interface Row { email: string; vendors: string; mfa: boolean; pending: boolean }
const pendingFor = (email: string) => approvals.get().list.some((a) => a.kind === svc.MFA_RESET_KIND && a.status === "Pending" && a.payload.email === email);

export function PortalContacts() {
  useData(); const L = useLayer(); const role = useApp((s) => s.role);
  const g4 = useSyncExternalStore(g4Meta.subscribe, g4Meta.get, g4Meta.get);
  const demo = API_ON ? null : demoPortalContact();
  const rows: Row[] = API_ON
    ? (g4.portalContacts ?? []).map((c) => ({ email: c.email, vendors: c.vendors.join(", "), mfa: c.mfa, pending: !!c.resetPending || pendingFor(c.email) }))
    : demo ? [{ email: demo.email, vendors: demo.vendor, mfa: demo.mfa, pending: pendingFor(demo.email) }] : [];
  if (!rows.length) return null;
  const why = (r: Row) => (role !== "admin" ? "Only a company admin can ask for a reset; a different admin or owner approves it." : r.pending ? "A reset is waiting for approval." : !r.mfa ? "No authenticator app to reset: they add one at their next sign-in." : null);
  const reset = (r: Row) => askReason(L, {
    title: "Reset a vendor contact's authenticator app", label: "Reason (at least 10 characters)", confirm: "Ask for the reset", danger: true,
    intro: <>For <strong>{r.email}</strong> ({r.vendors}), who lost both their authenticator app and their recovery codes. A different company admin or owner must approve it. Then the app and the recovery codes are removed, their open portal sessions end, and they are emailed; they add an app again at their next sign-in.</>,
    run: async (text) => { await svc.requestContactMfaReset(r.email, text); return "Reset requested. A different admin or owner approves it."; },
  });
  const cols: DTColumn<Row>[] = [
    { key: "email", header: "Contact", value: (r) => r.email, locked: true, render: (r) => <span className="strong" style={{ overflowWrap: "anywhere" }}>{r.email}</span> },
    { key: "vendors", header: "Vendors", value: (r) => r.vendors, render: (r) => r.vendors },
    { key: "mfa", header: "Authenticator app", value: (r) => (r.pending ? "Reset awaiting approval" : r.mfa ? "Set up" : "Not set up"),
      render: (r) => (r.pending ? <Chip cls="warn" icon="clock">Reset awaiting approval</Chip> : r.mfa ? <Chip cls="ok" icon="check">Set up</Chip> : <Chip cls="neutral" icon="dot">Not set up</Chip>) },
    { key: "act", header: "Actions", hideHeader: true, render: (r) => { const w = why(r); const id = `pcr-${r.email.replace(/[^a-z0-9]/gi, "-")}`; return (
      <div style={{ display: "flex", justifyContent: "flex-end", alignItems: "center", gap: 6 }}>
        {w ? <><InfoTip label="Why reset is not available" end>{w}</InfoTip><span id={id} className="vh">{w}</span></> : null}
        <button className="btn btn-ghost sm" disabled={!!w} aria-describedby={w ? id : undefined} aria-label={`Reset authenticator for ${r.email}`} onClick={() => reset(r)}><Icon name="refresh" />Reset authenticator</button>
      </div>); } },
  ];
  return (
    <div className="card" style={{ flex: "0 0 auto", marginBottom: 12 }}>
      <div className="c-head"><h2>Vendor portal contacts</h2></div>
      <div className="c-body flush" style={{ padding: 0 }}>
        <DataTable<Row> id="vendor-portal-contacts" label="Vendor portal contacts" rows={rows} rowKey={(r) => r.email} columns={cols} searchText={(r) => `${r.email} ${r.vendors}`} />
      </div>
    </div>
  );
}
