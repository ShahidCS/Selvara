/* eslint-disable @typescript-eslint/no-explicit-any */
import { useEffect, useRef, useState } from "react";
import { DataTable, Empty, Icon, KpiStrip, KpiTile, StatusChip, Table, Select } from "@/components/ui";
import { BillingContactLeft } from "@/components/kit/billingContact";
import { BalanceFigure } from "./BillingDetail";
import { money } from "@/lib/format";
import { custList } from "@/lib/platform";
import { useGo } from "@/lib/route";
import { useModState } from "@/lib/store";
import { findCustomer } from "@/services/customers";
import * as svc from "@/features/billing/services/billing-admin";

/** Prototype: billRows / billTable / billSelect / billDetail (side panel, 420 ms simulated load). */
export function BillingList() {
  const go = useGo();
  const [sel, setSel] = useModState("billing.sel", "");
  const [loading, setLoading] = useState(false); const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => () => { if (timer.current) clearTimeout(timer.current); }, []);
  const list = custList();
  const mrr = list.reduce((a, c) => a + (c.mrr || 0), 0);
  const active = list.filter((c) => c.status === "Active").length, pastdue = list.filter((c) => c.status === "Past due").length, trials = list.filter((c) => c.status === "Trial").length;
  const select = (id: string) => {
    setSel(id); if (timer.current) clearTimeout(timer.current);
    if (id) { setLoading(true); timer.current = setTimeout(() => setLoading(false), 420); } else setLoading(false);
  };
  const c = sel ? findCustomer(sel) : null;
  const pill = (x: any, paid: string) => (x.status === "Past due" ? "Past due" : x.status === "Trial" ? "Trial" : paid);
  const rate = c ? svc.rateForCurrency(c.currency) : null;
  return (
    <>
      <KpiStrip label="Billing summary">
        <KpiTile label="MRR" value={money(mrr, "USD")} caption="Monthly recurring revenue" />
        <KpiTile label="Active" value={active} caption="Paying customers" />
        <KpiTile label="Past due" value={pastdue} delta={{ tone: pastdue ? "bad" : "good", text: pastdue ? "Needs follow-up" : "None" }} caption="Latest invoice unpaid" />
        <KpiTile label="On trial" value={trials} caption="Not invoiced yet" />
      </KpiStrip>
      <div className="split" style={{ gridTemplateColumns: "minmax(0, 1.6fr) minmax(0, 1fr)" }}>
        <div className="card" data-tour="billing-table">
          <div className="c-head"><h2>Customers</h2></div>
          {/* A3 (E2-27): the shared table, so the Payment status is never cut and the list sorts, filters by status and pages like every register */}
          <div className="c-body" id="billTable">
            <DataTable<any> id="billing-customers" label="Customers" rows={list} rowKey={(x) => x.id} rowLabel={(x) => x.name} columns={[
              { key: "title", header: "Customer", locked: true, value: (x) => x.name, render: (x) => <span className="strong">{x.name}</span> },
              { key: "plan", header: "Plan", width: 110, value: (x) => x.plan, render: (x) => x.plan },
              { key: "balance", header: "Balance", align: "end", nowrap: true, width: 120, value: (x) => x.balance || 0, render: (x) => <span className="num">{money(x.balance || 0, x.currency)}</span> },
              { key: "last", header: "Last invoice", nowrap: true, width: 120, value: (x) => x.invoices[0]?.date || "", render: (x) => x.invoices[0]?.date || "—" },
              { key: "status", header: "Payment", value: (x) => pill(x, "Paid"), render: (x) => <StatusChip s={pill(x, "Paid")} /> },
            ]} tabs={["Active", "Past due", "Trial"].map((t) => ({ key: t, label: t, match: (x: any) => x.status === t }))}
              searchText={(x) => `${x.name} ${x.id} ${x.plan}`} onOpen={(x) => select(x.id)} activeKey={sel || undefined} sizes={[6, 12, 25]} emptyText="No customers yet." />
          </div>
        </div>
        <div className="card">
          <div className="c-head" style={{ flexWrap: "wrap", gap: 8 }}><h2>Billing details</h2>
            <div style={{ marginLeft: "auto", minWidth: 200 }}><label className="vh" htmlFor="billSel">Invoice customer</label>
              <Select id="billSel" value={sel} onChange={(e) => select(e.target.value)}><option value="">Select a customer…</option>{list.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}</Select></div></div>
          <div className="c-body scroll" id="billDetail" aria-live="polite">
            {!sel || !c ? <Empty icon="billing" title="No customer selected">Select a customer in the table, or choose one above, to see their plan, contact, invoices, amounts and tax.</Empty>
              : loading ? (
                <div style={{ display: "flex", flexDirection: "column", gap: 12 }}><div className="skel" style={{ height: 22, width: "60%" }} /><div className="skel" style={{ height: 14, width: "40%" }} /><div className="skel" style={{ height: 90 }} /><div className="skel" style={{ height: 120 }} /></div>
              ) : (
                <>
                  <div style={{ display: "flex", alignItems: "start", gap: 10, marginBottom: 10 }}><div><div style={{ fontSize: "var(--type-title-lg-size)", fontWeight: 600 }}>{c.name}</div><div style={{ fontSize: "var(--type-body-sm-size)", color: "var(--muted)" }}>{c.address}</div></div><div style={{ marginLeft: "auto" }}><StatusChip s={pill(c, "Active")} /></div></div>
                  <dl className="meta-grid"><dt>Plan</dt><dd>{c.plan}, {c.cycle}</dd><dt>Billing contact</dt><dd>{c.contact.name}{c.contact.left ? <> <BillingContactLeft /></> : null}</dd><dt>Email</dt><dd>{c.contact.email}</dd><dt>Currency</dt><dd>{c.currency}{rate ? `, ${rate.tax.type} ${rate.tax.rate}%` : ""}</dd><dt>Outstanding</dt><dd><BalanceFigure balance={c.balance} currency={c.currency} /></dd></dl>
                  <div className="hr" /><div className="sectitle">Invoices</div>
                  {c.invoices.length ? (
                    <Table cols={[{ t: "Invoice" }, { t: "Date" }, { t: "Amount", r: true }, { t: "Status" }]}>
                      {c.invoices.map((iv: any) => <tr key={iv.id}><td className="strong num" style={{ whiteSpace: "nowrap" }}>{iv.id}</td><td className="num" style={{ whiteSpace: "nowrap" }}>{iv.date}</td><td className="r num" style={{ whiteSpace: "nowrap" }}>{money(iv.amount, iv.cur)}</td><td style={{ whiteSpace: "nowrap" }}><StatusChip s={iv.status} /></td></tr>)}
                    </Table>
                  ) : <p className="field help">No invoices yet for this customer{c.status === "Trial" ? " (currently on trial)." : "."}</p>}
                  <div style={{ marginTop: 14 }}><button className="btn btn-primary sm" onClick={() => go("/admin/billing/" + encodeURIComponent(c.id))}><Icon name="ext" />Open full billing</button></div>
                </>
              )}
          </div>
        </div>
      </div>
    </>
  );
}
