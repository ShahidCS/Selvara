import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup as html } from "react-dom/server";
import { PendingApprovals as AdminPending } from "@/components/kit/admin/PendingApprovals";
import { ApproverReasons, ReasonGiven } from "@/components/kit/requestReasons";
import { LayerProvider } from "@/components/shell/LayerProvider";
import { PendingApprovals as WsPending } from "@/features/mfa";
import { approvals, requestApproval } from "@/lib/approvals";
import { decideApproval, registerApprovalHandler } from "@/lib/approvalKit";
import { WS_AUDIT } from "@/lib/audit";
import { requestReason } from "@/lib/requestReason";
import { appStore } from "@/lib/store";
import { decideClosure, proposeClosure } from "@/features/issues/services/issues";
import { approveVersion, createPolicy, openForReview, rejectVersion, submitForReview } from "@/features/policies/services/policies";
import { decisionsOf } from "@/services/access";
import type { ApprovalItem } from "@/services/team";
import { Company, type Who } from "./companyFixture";

vi.mock("next/router", () => ({ useRouter: () => ({ events: { on: () => undefined, off: () => undefined }, asPath: "/ws/team", pathname: "/", push: async () => true }) }));
/* SOD_MATRIX section 1, principle 2: the approver reads why the requester asked, and every approver's reason is in the audit log and shown with
   their name. Synthetic people only. */
const FIRST = "Read the contract and the report"; const SECOND = "Checked the data processing terms"; const ASKED = "Report is due next month";
interface Row { id: string; kind: string; status: string; payload: Record<string, unknown>; approvals: { by: string; reason: string }[] }
describe("on the server", () => {
  let c: Company; beforeEach(() => { c = new Company(); });
  const list = async (who: Who) => (await c.ok<{ approvals: Row[] }>("GET", "ws/data/vendors", {}, who)).approvals;
  it("each approval of a request with several approvers is recorded with its reason, and returned with the name", async () => {
    const [jordan, casey, owen, taylor] = [await c.member("Jordan", "admin"), await c.member("Casey", "admin"), await c.member("Owen", "owner"), await c.member("Taylor", "owner")];
    await c.ok("POST", "ws/vendor-requests", { name: "Core Ledger", reason: "Payments ledger", crit: "Critical" }, jordan);
    const q = (await c.ok<{ requests: { id: string }[] }>("GET", "ws/data/vendors", {}, casey)).requests[0];
    await c.ok("POST", `ws/vendor-requests/${q.id}/approve`, {}, casey);
    const ap = (await list(casey)).find((a) => a.kind === "vendor.request.critical")!;
    await c.ok("POST", `ws/four-eyes/${ap.id}/approve`, { reason: FIRST }, owen);
    expect(c.logged("approval.vendor.request.critical.approval.recorded")).toEqual([expect.objectContaining({ actorId: owen.id, target: expect.stringContaining(`reason: ${FIRST}`) })]);
    expect((await list(casey)).find((a) => a.id === ap.id)!.approvals).toEqual([expect.objectContaining({ by: owen.person, reason: FIRST })]);
    await c.ok("POST", `ws/four-eyes/${ap.id}/approve`, { reason: SECOND }, taylor);
    expect(c.logged("approval.vendor.request.critical.approved").at(-1)!.target).toContain(`reason: ${SECOND}`);
    expect((await list(casey)).find((a) => a.id === ap.id)!.approvals.map((v) => [v.by, v.reason])).toEqual([[owen.person, FIRST], [taylor.person, SECOND]]);
  });
  it("a certificate waiver's reason is in the log from the request on, and goes to the approver", async () => {
    const [, casey, owen] = [await c.member("Jordan", "admin"), await c.member("Casey", "admin"), await c.member("Owen", "owner")];
    await c.ok("POST", "ws/vendors", { name: "Ledgerly", tier: "Low", score: "40", data: false }, casey);
    const until = new Date(c.clock + 20 * 86_400_000).toISOString().slice(0, 10);
    await c.ok("POST", "ws/vendors/V-001/waivers", { type: "Pen test", reason: ASKED, expires: until }, casey);
    expect(c.logged("vendor.waiver.requested")[0].target).toBe(`Pen test for Ledgerly until ${until}; reason: ${ASKED}`);
    expect(requestReason((await list(owen)).find((a) => a.kind === "vendor.waiver")!.payload)).toBe(ASKED);
  });
  it("a Team request sends the approver the requester's reason", async () => {
    const [jordan, casey] = [await c.member("Jordan", "admin"), await c.member("Casey", "admin")];
    await c.ok("POST", "team/governance/risk.ownerMayAccept", { value: "alone", reason: "A small team, decided by the board" }, jordan);
    expect((await c.ok<ApprovalItem[]>("GET", "team/approvals", {}, casey))[0].asked).toBe("A small team, decided by the board");
  });
});
describe("in the demonstration", () => {
  it("the log has each approver's reason",  () => {
    registerApprovalHandler("test.reasons", { apply: () => undefined });
    appStore.set({ role: "admin" }); const a = requestApproval({ kind: "test.reasons", title: "Two people", needs: 1, approverRoles: ["admin", "owner"], payload: { reason: ASKED } });
    appStore.set({ role: "owner" }); decideApproval(a.id, "approve", FIRST);
    expect(WS_AUDIT.filter((e) => e.action === "approval.test.reasons.reason").map((e) => e.target)).toEqual([`Two people (${a.id}); reason: ${FIRST}`]);
    expect(approvals.get().list.find((x) => x.id === a.id)!.approvals[0].reason).toBe(FIRST);
  });
  const reasons = (kind: string) => WS_AUDIT.filter((e) => e.action === `approval.${kind}.reason`).map((e) => e.target);
  it("the log has it for a policy version and for a verified closure too", async () => {
    appStore.set({ role: "admin" }); const id = (await createPolicy({ name: "Reasons policy", body: "Lock your screen.", cycle: 12 }) as { id: string }).id;
    const review = async () => { appStore.set({ role: "admin" }); await submitForReview(id, "Owen Hart"); appStore.set({ role: "owner" }); return (await openForReview(id)).hash; };
    await rejectVersion(id, { reason: FIRST, hash: await review() }); await approveVersion(id, { reason: SECOND, hash: await review() });
    expect(reasons("policy.approve").map((t) => t.split("reason: ")[1])).toEqual([FIRST, SECOND]);
    appStore.set({ role: "analyst" }); await proposeClosure("R-014", "Patched and rescanned, no findings left.");
    appStore.set({ role: "admin" }); await decideClosure("R-014", "verify", "Checked the rescan report"); expect(reasons("issue.close")[0]).toContain("reason: Checked the rescan report");
  });
  it("every decision goes through the functions that log the reason, never straight to the engine", () => {
    const files = (d: string): string[] => readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? files(join(d, e.name)) : /\.tsx?$/.test(e.name) ? [join(d, e.name)] : []));
    const direct = files(join(process.cwd(), "src")).filter((f) => !f.endsWith("lib/approverReason.ts") && [...readFileSync(f, "utf8").matchAll(/import \{([^}]*)\} from "(?:@\/lib|\.)\/approvals"/g)].some((m) => /(^|[\s,])(approve|reject)\b/.test(m[1])));
    expect(direct).toEqual([]);
  });
});
describe("on the screen", () => {
  it("names the requester and each approver beside their reason", () => {
    expect(html(<ReasonGiven by="Casey Test" reason={ASKED} />)).toMatch(/Reason given by Casey Test:.*Report is due next month/);
    expect(html(<ReasonGiven by="Casey Test" reason="" />)).toBe("");
    const m = html(<ApproverReasons votes={[{ by: "Owen Test", reason: FIRST }, { by: "Taylor Test" }]} />);
    expect(m).toMatch(/Approved by Owen Test:.*Read the contract/); expect(m).toMatch(/Approved by Taylor Test<\/span><\/p>/);
  });
  it("shows both the chosen reason and the words written with it", () => {
    expect(requestReason({ reason: "Lost authenticator device", reasonText: "Left it on a train" })).toBe("Lost authenticator device: Left it on a train");
    expect(requestReason({ reason: ASKED, reasonText: ASKED })).toBe(ASKED); expect(requestReason({ reasonText: ASKED })).toBe(ASKED);
  });
  it("lists the requester's reason beside a request that People, Team or the Admin Console decides", () => {
    appStore.set({ role: "admin" }); requestApproval({ kind: "team-hold", title: "Release the legal hold on evidence", needs: 1, approverRoles: ["admin"], payload: { reason: ASKED } });
    expect(html(<LayerProvider><WsPending kinds={["team-hold"]} /></LayerProvider>)).toMatch(/Reason given by Jordan Avery:.*Report is due next month/);
    appStore.set({ role: "super" }); requestApproval({ kind: "billing.test", title: "Credit on INV-1", needs: 1, approverRoles: ["super"], domain: "admin", payload: { reason: ASKED } });
    expect(html(<LayerProvider><AdminPending prefix="billing.test" title="Pending approvals" run={async () => undefined} withdraw={async () => undefined} /></LayerProvider>)).toMatch(/Reason given by Dana Whitfield:.*Report is due next month/);
    appStore.set({ role: "admin" });
  });
  it("the second approver of an access request reads the first one's reason, and a decided request shows who decided it and why", () => {
    const a = requestApproval({ kind: "access-request", title: "Second approval", needs: 1, approverRoles: ["admin", "owner"], payload: { firstApprover: "Owen Hart", firstReason: FIRST } });
    const r = { id: "AR-9", user: "Priya Nair", system: "Vault", level: "Admin", reason: ASKED, status: "Pending", stage: "second", firstApprover: "Owen Hart", approvalId: a.id };
    expect(decisionsOf(r)).toEqual([{ by: "Owen Hart", reason: FIRST }]);
    expect(decisionsOf({ ...r, status: "Denied", decidedBy: "Casey Morgan", decisionReason: SECOND })).toEqual([{ by: "Owen Hart", reason: FIRST }, { by: "Casey Morgan", reason: SECOND, denied: true }]);
    expect(decisionsOf({ ...r, status: "Approved", decidedBy: "Casey Morgan, Owen Hart", decisionReason: SECOND })).toEqual([{ by: "Owen Hart", reason: FIRST }, { by: "Casey Morgan", reason: SECOND }]);
    expect(decisionsOf({ ...r, status: "Approved", stage: "", firstApprover: undefined, approvalId: undefined, decidedBy: "Casey Morgan", decisionReason: SECOND })).toEqual([{ by: "Casey Morgan", reason: SECOND }]);
    expect(decisionsOf({ id: "AR-1", status: "Pending" })).toEqual([]);
  });
  it("reads a stored reason only when it is text", () => { for (const p of [null, undefined, {}, { reason: 3 }, "x"]) expect(requestReason(p)).toBe(""); });
});
