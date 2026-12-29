import { Chip, DataTable, Icon, IconAction, KpiCard, Page, StatusChip, Table, When, type DTColumn, VendorTile } from "@/components/ui";
import { DATA } from "@/lib/data";
import { API_ON } from "@/lib/rbac";
import { SodError } from "@/lib/sod";
import { askReason } from "@/components/kit/ReasonDialog";
import { wsLog } from "@/lib/audit";
import { bumpData, useApp, useData, useModState } from "@/lib/store";
import { VENDOR_REQS } from "@/lib/requests";
import { VENDOR_TIERS, personOnly, vFind, vInitAll, vendorCanManage } from "@/features/vendors/lib/vendors";
import { getApproval, type Approval } from "@/lib/approvals";
import { VENDOR_ASSESSOR_GATE } from "@/lib/rulesWs";
import { payloadStr } from "@/lib/approvalKit";
import { awaitingText, othersText, peopleText } from "@/lib/vendorPolicy";
import { vendorRules } from "@/services/vendorSettings";
import { sodReason } from "@/lib/sod";
import { useLayer } from "@/hooks/useLayer";
import * as svc from "@/features/vendors/services/vendors";
import { ApprovalsPanel, WhyNot, attempt } from "@/components/kit/sodKit";
import { useGo, useRoute } from "@/lib/route";
import { AwaitingGate } from "./AwaitingGate";
import { ScoreChip, VendorDetail, scoreColor } from "./VendorDetail";
import { ReassessFormPage, VendorFormPage, WaiverFormPage } from "./VendorForms";
import { PortalContacts } from "./PortalContacts";
import { useTableExport } from "@/components/kit/TableExport";

/** BP-027: whoever recorded an assessment of the vendor does not decide its gate (the server refuses the vote too). */
const assessorWhy = (a: Approval) => a.kind !== "vendor.gate" ? null : sodReason(VENDOR_ASSESSOR_GATE, ...(vFind(payloadStr(a, "vendorId"))?.reassessments ?? []).map((x: { recordedBy?: string }) => x.recordedBy).filter(Boolean));

/* eslint-disable @typescript-eslint/no-explicit-any */
type Vendor = any;
/** Tier chip: the real tier word with a tone and an icon. */
const TIER_CHIP: Record<string, [string, string]> = { Critical: ["bad", "alert"], High: ["warn", "alert"], Medium: ["warn", "dot"], Low: ["neutral", "dot"] };
/** `/ws/vendors` is the register; `/new`, `/:id`, `/:id/reassess` and `/:id/waiver` are pages. */
export default function VendorsModule() {
  const { param, sub } = useRoute();
  if (param === "new") return <VendorFormPage />;
  if (param && sub === "reassess") return <ReassessFormPage key={param} id={param} />;
  if (param && sub === "waiver") return <WaiverFormPage key={param} id={param} />;
  if (param) return <VendorDetail key={param} id={param} />;
  return <VendorsList />;
}

function VendorsList() {
  useData();
  const L = useLayer(); const go = useGo();
  const role = useApp((s) => s.role);
  const [tierRaw, setTier] = useModState<string>("vendors.tier", "All");
  const vt = VENDOR_TIERS.includes(tierRaw) ? tierRaw : "All";
  vInitAll();
  const canManage = vendorCanManage(role);
  const approve = (id: string) => attempt(L, async () => {
    const r = await svc.approveRequest(id); if (r.ok === false) { L.toast(r.msg, false); return; }
    if (r.pending) { const n = r.people ?? vendorRules.get().criticalPeople; wsLog("vendor.request.approval_requested", `${r.name} (Critical tier, ${n} people: ${peopleText(n)})`, "Vendor"); L.toast(`Critical tier: ${othersText(n)} must confirm before ${r.name} is added`); bumpData(); return; }
    wsLog("vendor.request.approved", r.name + " → added to inventory", "Vendor"); L.toast(r.name + " added to the vendor inventory"); bumpData();
  });
  const dismiss = (id: string) => API_ON ? askReason(L, { title: "Dismiss vendor request", label: "Reason (the requester is told)", confirm: "Dismiss", danger: true,
    run: async (why) => { const r = await svc.dismissRequest(id, why); if (r.ok === false) throw new SodError(r.msg); return "Request dismissed"; } }) : attempt(L, async () => {
    const r = await svc.dismissRequest(id); if (r.ok === false) { L.toast(r.msg, false); return; }
    wsLog("vendor.request.dismissed", r.name, "Vendor"); L.toast("Request dismissed"); bumpData();
  });
  const list = vt === "All" ? DATA.vendors : DATA.vendors.filter((v) => v.tier === vt);
  const exportVendors = useTableExport("vendors", { extra: () => (vt === "All" ? {} : { tier: vt }) }); // the tier chosen above the table is part of the view
  const cats = Array.from(new Set<string>(DATA.vendors.map((v: Vendor) => String(v.cat)))).sort();
  const statuses = Array.from(new Set<string>(DATA.vendors.map((v: Vendor) => String(v.status)))).sort();
  const cols: DTColumn<Vendor>[] = [
    { key: "name", header: "Vendor", value: (v) => v.name, locked: true, render: (v) => <span className="person"><VendorTile name={v.name} logo={v.logo} /><span className="strong">{v.name}</span></span> },
    { key: "cat", header: "Category", value: (v) => v.cat, render: (v) => v.cat },
    { key: "tier", header: "Tier", value: (v) => v.tier, sortBy: (v) => { const i = VENDOR_TIERS.indexOf(v.tier); return i < 0 ? 99 : i; }, render: (v) => { const [cl, ic] = TIER_CHIP[v.tier] || ["neutral", "dot"]; return <Chip cls={cl} icon={ic}>{v.tier}</Chip>; } },
    { key: "score", header: "Risk score", value: (v) => v.score, render: (v) => <span style={{ display: "inline-flex", gap: 6, alignItems: "center", whiteSpace: "nowrap" }}><span><span style={{ fontWeight: 600, color: scoreColor(v.score) }}>{v.score}</span><span style={{ color: "var(--muted)" }}>/100</span></span><ScoreChip s={v.score} /></span> },
    { key: "due", header: "Review due", value: (v) => v.due, sortBy: (v) => { const m = /Overdue (\d+)d/.exec(v.due); if (m) return -Number(m[1]); const t = Date.parse(v.due); return Number.isNaN(t) ? Number.MAX_SAFE_INTEGER : t; }, render: (v) => (/Overdue/.test(v.due) ? <span style={{ color: "var(--bad-ink)", fontWeight: 500 }}>{v.due}</span> : <>{v.due}</>) },
    { key: "status", header: "Status", value: (v) => v.status, render: (v) => <span style={{ display: "inline-flex", gap: 6, alignItems: "center", flexWrap: "wrap" }}><StatusChip s={v.status} /><AwaitingGate v={v} /></span> },
  ];
  return (
    <Page mod="vendors" acts={<button className="btn btn-primary" data-tour="vendors-add" disabled={!canManage} title={canManage ? undefined : "Only admin or owner can add vendors"} onClick={() => go("/ws/vendors/new")}><Icon name="plus" />Add vendor</button>}>
      {canManage ? <ApprovalsPanel prefix="vendor." title="Vendor approvals (four-eyes)" whyNot={assessorWhy} /> : null}
      {canManage ? <PortalContacts /> : null}
      <div className="kpis" data-tour="vendors-tiers" style={{ marginBottom: 12 }} role="group" aria-label="Vendors by tier">
        {VENDOR_TIERS.map((t) => {
          const vs = DATA.vendors.filter((v) => v.tier === t); const due = vs.filter((v) => /Overdue/.test(v.due)).length;
          return <KpiCard key={t} icon="vendors" label={`${t} tier`} value={vs.length} sub={due ? `${due} overdue` : "On schedule"} subTone={due ? "bad" : "flat"} pressed={vt === t}
            onClick={() => setTier(vt === t ? "All" : t)} />;
        })}
      </div>
      {VENDOR_REQS.length && canManage ? (
        <div className="card" data-tour="vendors-requests" style={{ flex: "0 0 auto", marginBottom: 12, borderColor: "color-mix(in srgb,var(--accent) 30%,var(--line))" }}>
          <div className="c-head"><h2>New vendor requests</h2><span className="tag" style={{ marginLeft: 6 }}>{VENDOR_REQS.length}</span></div>
          <div className="c-body flush" style={{ padding: 0 }}>
            <Table cols={[{ t: "Request" }, { t: "Vendor" }, { t: "Category" }, { t: "Tier" }, { t: "Processes our data" }, { t: "Purpose" }, { t: "Requested by" }, { t: "Requested on" }, { t: "" }]}>
              {VENDOR_REQS.map((r) => {
                const waiting = getApproval(r.pendingApproval)?.status === "Pending";
                const why = waiting ? awaitingText(getApproval(r.pendingApproval)) : sodReason("you raised this request, so another admin or owner must approve it", personOnly(r.requester));
                const crit = r.crit === "Critical";
                return (
                  <tr key={r.id}>
                    <td className="strong num">{r.id}</td>
                    <td className="strong">{r.name}</td>
                    <td>{r.cat}</td>
                    <td>{r.crit}</td>
                    <td>{r.data ? <span style={{ color: "var(--warn-ink)" }}>Yes</span> : "No"}</td>
                    <td style={{ fontSize: "var(--type-body-sm-size)" }}>{r.reason}</td>
                    <td>{r.requester}</td>
                    <td style={{ whiteSpace: "nowrap" }}><When at={r.at} /></td>
                    <td className="r"><div style={{ display: "flex", flexWrap: "wrap", gap: 4, justifyContent: "flex-end" }}>
                      <button className="btn btn-ghost sm" disabled={!!why} aria-describedby={why ? "vrw-" + r.id : undefined} aria-label={`${crit ? "Request approval to add" : "Add"} ${r.name} to inventory`} onClick={() => approve(r.id)}><Icon name="check" />{crit ? "Request approval" : "Add to inventory"}</button>
                      <button className="btn btn-ghost sm" disabled={waiting} aria-label={`Dismiss request ${r.id}`} onClick={() => dismiss(r.id)}><Icon name="x" />Dismiss</button>
                    </div><WhyNot id={"vrw-" + r.id} text={why} /></td>
                  </tr>
                );
              })}
            </Table>
          </div>
        </div>
      ) : null}
      <div className="card" data-tour="vendors-table">
        <div className="c-head"><h2>Third parties{vt !== "All" ? ` · ${vt} tier` : ""}</h2>{vt !== "All" ? <span style={{ marginLeft: "auto" }}><IconAction sm icon="x" label="Clear filter" name={`Clear filter: ${vt} tier`} onClick={() => setTier("All")} /></span> : null}</div>
        <div className="c-body flush scroll" style={{ padding: 0 }}>
          <DataTable<Vendor> id="vendors" label="Third parties" rows={list} rowKey={(v) => v.id} columns={cols} searchText={(v) => `${v.name} ${v.cat} ${v.tier} ${v.status}`}
            filters={[{ key: "cat", label: "Category", options: cats, get: (v: Vendor) => v.cat }, { key: "status", label: "Status", options: statuses, get: (v: Vendor) => v.status }]}
            onOpen={(v) => go(`/ws/vendors/${encodeURIComponent(v.id)}`)} export={exportVendors} />
        </div>
      </div>
    </Page>
  );
}
