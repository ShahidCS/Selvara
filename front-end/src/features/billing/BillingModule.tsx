import { Empty, Icon, Page, ExportMenu, IconAction } from "@/components/ui";
import { useLayer } from "@/hooks/useLayer";
import { useNameRecord } from "@/lib/recordName";
import { useGo } from "@/lib/route";
import { setModState, useApp, useData } from "@/lib/store";
import * as svc from "@/features/billing/services/billing-admin";
import { findCustomer } from "@/services/customers";
import { BillingDetail } from "./BillingDetail";
import { BillingList } from "./BillingList";
import { IssueInvoicesBody, PricingForm } from "./BillingModals";
import { ElevateGateBanner, useGate } from "@/components/kit/admin/ElevateGate";
import { PendingApprovals } from "@/components/kit/admin/PendingApprovals";
import { API_ON } from "@/lib/rbac";
import { ApiBilling } from "./ApiBilling";

/** Prototype: REND.billing(m, param). `/admin/billing` = list + side panel; `/admin/billing/<customerId>` = full billing for one customer. */
export default function BillingModule({ param }: { param?: string | null }) { return API_ON ? <ApiBilling param={param} /> : <DemoBilling param={param} />; }
function DemoBilling({ param }: { param?: string | null }) {
  useData(); const L = useLayer(); const go = useGo(); const gate = useGate();
  const allowed = svc.billingCanManage(useApp((s) => s.role));
  useNameRecord(param, param ? findCustomer(param)?.name : undefined);
  if (!allowed) return <Page mod="billing"><Empty icon="alert" title="Access restricted">Your role cannot manage billing.</Empty></Page>;
  const panel = <PendingApprovals prefix="billing." title="Pending approvals" run={svc.decideFinance} withdraw={svc.withdrawFinance} />;
  if (param) {
    if (!findCustomer(param)) return <div className="page"><Empty icon="alert" title="Page not found" action={<button className="btn btn-primary" onClick={() => go("/ws/overview")}>Back to Overview</button>}>That route doesn&apos;t exist or has moved.</Empty></div>;
    const c = findCustomer(param);
    return <Page mod="billing" title={c.name} sub={`Billing, ${c.plan} plan, ${c.region}`} back={{ href: "/admin/billing", label: "Billing" }} acts={<span className="no-print"><IconAction icon="print" label="Print" onClick={() => window.print()} /></span>}><ElevateGateBanner />{panel}<BillingDetail id={param} /></Page>;
  }
  return (
    <Page mod="billing" acts={<>
      <IconAction icon="plus" label="Onboard customer" disabled={gate.locked} title={gate.title} onClick={() => { setModState("customers.onboardPending", true); go("/admin/customers"); }} />
      <IconAction icon="rates" label="Pricing & plans" disabled={gate.locked} title={gate.title} onClick={() => L.openModal("Pricing & plans", (close) => <PricingForm close={close} />)} />
      <ExportMenu of="billing" items={[{ label: "Export", run: () => L.toast("Export billing (demo)") }]} />
      <button className="btn btn-primary" data-tour="billing-issue" disabled={gate.locked} title={gate.title} onClick={() => L.openModal("Issue monthly invoices", (close) => <IssueInvoicesBody close={close} />)}><Icon name="billing" />Issue invoices</button>
    </>}>
      <ElevateGateBanner />
      {panel}
      <BillingList />
    </Page>
  );
}
