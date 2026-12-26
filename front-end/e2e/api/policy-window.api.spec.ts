import { expect, test, type ConsoleMessage, type Page } from "@playwright/test";
import { ApiServer, confirmItsYou, settle } from "./apiServer";

/* Owner decisions A and F (2026-12-06, evening) in the production screens (NEXT_PUBLIC_API_MODE=http) against the real server code over the
   in-memory stand-ins (apiServer.ts). A: the policy approval window is a company setting in Team & Rules › Policy approvals: only a company
   admin changes it; a longer window waits for a second, different company admin (never the requester); a shorter one applies at once; each
   change is audited with the value before and after. F: the register shows the spec boards' status names (Awaiting approval while a version
   waits in the approvals queue, Approved when in force). Synthetic people and company only. */
const push = (page: Page, to: string) => page.evaluate((p) => (window as unknown as { next: { router: { push: (u: string) => Promise<boolean> } } }).next.router.push(p), to);
const DEV_ONLY = /_clientMiddlewareManifest/;
async function start(page: Page, to: string) {
  await page.goto("/ws/work");
  await settle(page);
  await expect(page.locator("main#content h1").first()).toBeVisible({ timeout: 60_000 });
  await page.waitForLoadState("networkidle", { timeout: 15_000 }).catch(() => undefined);
  await push(page, to);
}
function watch(page: Page) {
  const errors: string[] = [];
  page.on("console", (m: ConsoleMessage) => { if (m.type() === "error" && !DEV_ONLY.test(m.text()) && !/status of 4\d\d/.test(m.text())) errors.push(m.text().slice(0, 400)); });
  page.on("pageerror", (e) => errors.push(e.message));
  return errors;
}
interface WinReq { id: string; status: string; requestedBy: string; payload: { hours: number; from: number; reason: string } }
interface Win { hours: number; defaultHours: number; choices: number[]; requests: WinReq[] }
const H = 3_600_000;

test("policy approval window: a longer window waits for a second company admin; a shorter one applies at once; new requests use it", async ({ page, baseURL }) => {
  test.setTimeout(240_000);
  const api = new ApiServer(baseURL!);
  const jordan = await api.member("jordan@northwind.example", "admin", "Jordan Avery"); // asks for a longer window
  const casey = await api.member("casey@northwind.example", "admin", "Casey Morgan"); // the second company admin
  const owen = await api.member("owen@northwind.example", "owner", "Owen Hart"); // an owner: not a company admin
  const ok = async (method: string, path: string, body: Record<string, unknown>, cookie: string) => {
    const r = await api.call(method, path, body, cookie); expect(r.status, `${path}: ${JSON.stringify(r.body)}`).toBeLessThan(300); return r.body as Record<string, unknown>;
  };
  const win = async (cookie = jordan.cookie) => (await ok("GET", "ws/policy-settings", {}, cookie)) as unknown as Win;
  expect(await win()).toMatchObject({ hours: 24, defaultHours: 24, choices: [24, 48, 72, 168, 336], requests: [] });

  // only a company admin; whole hours from 24 to 336; a longer window needs a reason
  expect((await api.call("GET", "ws/policy-settings", {}, owen.cookie)).status).toBe(403);
  expect((await api.call("POST", "ws/policy-settings", { hours: 48, reason: "Approvers travel often" }, owen.cookie)).status).toBe(403);
  for (const hours of [23, 337, 30.5, "48"]) expect((await api.call("POST", "ws/policy-settings", { hours, reason: "Approvers travel often" }, jordan.cookie)).status).toBe(400);
  expect((await api.call("POST", "ws/policy-settings", { hours: 168 }, jordan.cookie)).status).toBe(400);

  // Jordan asks for 7 days: a request, the window stays 24 hours; one request at a time; they cannot approve their own
  const asked = await api.call("POST", "ws/policy-settings", { hours: 168, reason: "Approvers travel often" }, jordan.cookie);
  expect(asked.status).toBe(202); const reqId = (asked.body as { pending: string }).pending;
  expect((await win()).hours).toBe(24);
  expect((await win()).requests).toEqual([expect.objectContaining({ id: reqId, status: "Pending", requestedBy: "Jordan Avery", payload: { hours: 168, from: 24, reason: "Approvers travel often" } })]);
  expect((await api.call("POST", "ws/policy-settings", { hours: 336, reason: "Approvers travel even more" }, casey.cookie)).status).toBe(400);
  expect((await api.call("POST", `ws/four-eyes/${reqId}/approve`, { reason: "Approving my own request" }, jordan.cookie)).status).toBeGreaterThanOrEqual(400);
  expect(api.store.auditLog.some((e) => e.action === "approval.policy.window.lengthen.requested")).toBe(true);

  // Casey approves it in Team & Rules › Policy approvals
  await api.serve(page, casey.cookie); const errors = watch(page);
  await start(page, "/ws/team/policies");
  const panel = page.getByTestId("policy-approval-window");
  await expect(panel).toContainText("Now: 24 hours", { timeout: 30_000 });
  await panel.getByRole("button", { name: /^Approve: Lengthen the policy approval window/ }).click();
  const dlg = page.getByRole("dialog");
  await dlg.getByLabel(/^Reason/).fill("Agreed: approvers travel often");
  await dlg.getByRole("button", { name: "Approve", exact: true }).click();
  await confirmItsYou(page, api, "casey@northwind.example"); // BP-029
  await expect(page.locator("#toast")).toContainText("Approved", { timeout: 30_000 });
  expect((await win()).hours).toBe(168);
  const lengthened = api.store.auditLog.find((e) => e.action === "policy.settings.window.changed");
  expect(lengthened?.changes).toMatchObject({ policyApprovalWindowH: { from: 24, to: 168 } }); expect(lengthened?.actorId).toBe(casey.id);
  expect(api.store.auditLog.some((e) => e.action === "approval.policy.window.lengthen.approved")).toBe(true);

  // a policy submitted now gets a 7-day request; the register says Awaiting approval
  const text = Array.from({ length: 20 }, (_, i) => `Rule ${i + 1}: lock your screen when you leave your desk.`).join("\n");
  const id = (await ok("POST", "ws/policies", { name: "Clean Desk Policy", body: text, cycle: 12 }, jordan.cookie)).id as string;
  await ok("POST", `ws/policies/${id}/submit`, { approverId: owen.id }, jordan.cookie);
  const data = await ok("GET", "ws/data/policies", {}, owen.cookie);
  const req = (data.approvals as { kind: string; subject?: string; createdAt: number; expiresAt: number }[]).find((a) => a.kind === "policy.approve" && a.subject === id)!;
  expect(req.expiresAt - req.createdAt).toBe(168 * H);
  expect((data.policies as { id: string; status: string }[]).find((p) => p.id === id)?.status).toBe("Awaiting approval");

  // Casey shortens it back to 24 hours: at once, audited; the open request keeps its 7 days
  await push(page, "/ws/team/policies");
  await expect(panel).toContainText("Now: 7 days", { timeout: 30_000 });
  await panel.getByRole("radiogroup", { name: "Policy approval window" }).getByRole("radio", { name: "24 hours" }).click();
  await panel.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page.locator("#toast")).toContainText("Policy approval window: 24 hours", { timeout: 30_000 });
  expect((await win()).hours).toBe(24);
  expect(api.store.auditLog.filter((e) => e.action === "policy.settings.window.changed").at(-1)?.changes).toMatchObject({ policyApprovalWindowH: { from: 168, to: 24 } });
  const still = ((await ok("GET", "ws/data/policies", {}, owen.cookie)).approvals as { id: string; createdAt: number; expiresAt: number }[]).find((a) => a.expiresAt - a.createdAt === 168 * H);
  expect(still).toBeTruthy();

  // the register: the new policy is Awaiting approval, with its own icon and label. The policy was created through the API after this page
  // loaded the workspace, so open the register from a fresh load (the screens read the records once per load; ws.ts loadWorkspace).
  await start(page, "/ws/policies");
  const tabs = page.getByRole("tablist", { name: "Policies status" });
  await tabs.getByRole("tab", { name: /^Awaiting approval \d+$/ }).click({ timeout: 30_000 });
  await expect(page.getByRole("table", { name: "Policies" }).locator("tbody tr", { hasText: "Clean Desk Policy" })).toContainText("Awaiting approval");
  await expect(tabs.getByRole("tab", { name: /^Active/ })).toHaveCount(0);
  expect(api.failures).toEqual([]); expect(errors).toEqual([]);
});
