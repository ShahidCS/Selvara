import { expect, test, type ConsoleMessage, type Page } from "@playwright/test";
import { ApiServer, settle } from "./apiServer";

/* Owner decision 2026-12-06 (item 7) in the production screens (NEXT_PUBLIC_API_MODE=http) against the real server code over the in-memory
   stand-ins (apiServer.ts): submitting a policy version opens one approval request in the approvals queue, addressed to the named approver;
   it is their item in My Work (the one inbox), which opens the policy; the approver reads the version in the viewer and approves it; the
   request is approved with their vote and the version record keeps the outcome. Synthetic people and company only. */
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
  page.on("console", (m: ConsoleMessage) => { if (m.type() === "error" && !DEV_ONLY.test(m.text()) && !/status of 403/.test(m.text())) errors.push(m.text().slice(0, 400)); });
  page.on("pageerror", (e) => errors.push(e.message));
  return errors;
}
interface Req { id: string; kind: string; status: string; subject?: string; approvals: { by: string; reason: string }[]; payload: Record<string, unknown> }
interface Ver { ver: string; status: string; requestId?: string; approvedBy?: string; approvedHash?: string }

test("the named approver approves a policy version from My Work: the queue's request is approved and the version keeps the outcome", async ({ page, baseURL }) => {
  test.setTimeout(240_000);
  const api = new ApiServer(baseURL!);
  const admin = await api.member("jordan@northwind.example", "admin", "Jordan Avery"); // writes, owns and submits it
  const owner = await api.member("owen@northwind.example", "owner", "Owen Hart"); // the named approver
  const ok = async (method: string, path: string, body: Record<string, unknown>, cookie: string) => {
    const r = await api.call(method, path, body, cookie); expect(r.status, `${path}: ${JSON.stringify(r.body)}`).toBeLessThan(300); return r.body as Record<string, unknown>;
  };
  const text = Array.from({ length: 60 }, (_, i) => `Rule ${i + 1}: lock your screen when you leave your desk.`).join("\n");
  const id = (await ok("POST", "ws/policies", { name: "Clean Desk Policy", body: text, cycle: 12 }, admin.cookie)).id as string;
  await ok("POST", `ws/policies/${id}/submit`, { approverId: owner.id }, admin.cookie);
  const requests = async () => ((await ok("GET", "ws/data/policies", {}, owner.cookie)).approvals as Req[]).filter((a) => a.kind === "policy.approve" && a.subject === id);
  const before = await requests(); expect(before).toHaveLength(1); expect(before[0]).toMatchObject({ status: "Pending", payload: { approverId: owner.id, approver: "Owen Hart" } });
  // the server lists it for Owen only, as the request
  const tasks = async (cookie: string) => ((await ok("GET", "ws/data/actionable", {}, cookie)).tasks as { id: string; kind: string }[]);
  expect((await tasks(owner.cookie)).find((x) => x.kind === "policy-approve")?.id).toBe(`approval:${before[0].id}`);
  expect((await tasks(admin.cookie)).some((x) => x.kind === "policy-approve")).toBe(false);

  await api.serve(page, owner.cookie); const errors = watch(page);
  await start(page, "/ws/work");
  const card = page.locator(".card", { has: page.getByRole("heading", { name: "Tasks", exact: true }) });
  const row = card.locator("li", { hasText: "Approve Clean Desk Policy v0.1" });
  await expect(row).toBeVisible({ timeout: 30_000 });
  await row.getByRole("button", { name: "Open review" }).click();
  await expect(page).toHaveURL(new RegExp(`/ws/policies/${id}$`));
  await expect(page.locator("dt").filter({ hasText: /^Approval request$/ })).toBeVisible({ timeout: 30_000 });
  await expect(page.locator("dt:text-is(\"Approval request\") + dd")).toContainText("Pending, lapses");
  await page.getByRole("button", { name: "Approve", exact: true }).click();
  const dlg = page.getByRole("dialog"); const doc = dlg.getByRole("document");
  await expect(doc).toContainText("Rule 1:", { timeout: 30_000 });
  const approve = dlg.getByRole("button", { name: "Approve (immutable)" });
  await expect(approve).toBeDisabled(); // read first
  await doc.evaluate((el) => { el.scrollTop = el.scrollHeight; el.dispatchEvent(new Event("scroll")); });
  await expect(approve).toBeEnabled();
  await dlg.getByLabel(/^Approval reason/).fill("Read every rule with the owner");
  await approve.click();
  await expect(page.locator("#toast")).toContainText("Approved: version is now immutable", { timeout: 30_000 });

  // the server's record: the request approved with Owen's vote; the version approved, bound to the content he read, naming the request
  const after = await requests(); expect(after).toHaveLength(1);
  expect(after[0]).toMatchObject({ id: before[0].id, status: "Approved" }); expect(after[0].approvals.map((v) => v.by)).toEqual(["Owen Hart"]);
  const pol = ((await ok("GET", "ws/data/policies", {}, owner.cookie)).policies as { id: string; versions: Ver[] }[]).find((p) => p.id === id)!;
  expect(pol.versions.at(-1)).toMatchObject({ ver: "1.0", status: "Approved", approvedBy: "Owen Hart", requestId: before[0].id });
  expect(api.store.auditLog.find((e) => e.action === "approval.policy.approve.approved")).toMatchObject({ actorId: owner.id, recordKind: "policy", recordId: id });
  expect((await tasks(owner.cookie)).some((x) => x.id === `approval:${before[0].id}`)).toBe(false); // decided: out of the inbox
  expect(api.failures).toEqual([]); expect(errors).toEqual([]);
});
