/* Admin Console request views (Customers: closures and role changes; Audit Logs: export requests) in the demonstration build: someone who can
   never decide a request, such as Platform Support, sees why as text and no Approve or Reject, as the production RequestsTable shows the
   server's `block`. A super admin who only has to elevate still sees the buttons, disabled with the reason. Synthetic personas only. */
import { afterEach, describe, expect, it, vi } from "vitest";
vi.mock("next/router", () => ({ useRouter: () => ({ events: { on: () => undefined, off: () => undefined }, asPath: "/", pathname: "/", push: async () => true }) }));
import { renderToStaticMarkup as html } from "react-dom/server";
import { PendingApprovals } from "@/components/kit/admin/PendingApprovals";
import { LayerProvider } from "@/components/shell/LayerProvider";
import { approvals, requestApproval } from "@/lib/approvals";
import { appStore } from "@/lib/store";

const as = (role: string) => appStore.set({ role });
const KIND = "test-admin.request";
const run = async () => undefined;
const view = () => html(<LayerProvider><PendingApprovals prefix={KIND} title="Requests" run={run} withdraw={run} /></LayerProvider>);
afterEach(() => { approvals.set((s) => ({ list: s.list.filter((a) => a.kind !== KIND) })); as("admin"); });

function asked() {
  as("super2"); // Riley Quinn asks; a different super admin decides
  return requestApproval({ kind: KIND, title: "Close company ACME-TEST", subject: "cust-test", approverRoles: ["super"], forbid: ["Riley Quinn"], needs: 1, ticket: "SEC-1", domain: "admin" });
}

describe("demonstration: admin request views and roles that cannot decide", () => {
  it("Platform Support sees the reason as text and no Approve or Reject", () => {
    asked(); as("support");
    const m = view();
    expect(m).toContain("Close company ACME-TEST");
    expect(m).toContain("Only super can approve.");
    expect(m).not.toMatch(/>Approve</); expect(m).not.toMatch(/>Reject</);
  });
  it("a super admin who is not elevated sees Approve and Reject disabled, with the reason", () => {
    asked(); as("super");
    const m = view();
    expect(m).toMatch(/<button[^>]*aria-label="Approve [^"]*"[^>]*disabled=""[^>]*title="[^"]+"/);
    expect(m).toMatch(/<button[^>]*aria-label="Reject [^"]*"[^>]*disabled=""/);
  });
  it("the requester sees Withdraw only", () => {
    asked();
    const m = view();
    expect(m).toContain(">Withdraw<"); expect(m).not.toMatch(/>Approve</);
  });
});
