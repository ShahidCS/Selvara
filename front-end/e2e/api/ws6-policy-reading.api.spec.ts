import { expect, test, type ConsoleMessage, type Page } from "@playwright/test";
import { ApiServer, settle } from "./apiServer";

/* WS6 in the production screens (NEXT_PUBLIC_API_MODE=http) against the real server code over the in-memory stand-ins (apiServer.ts): the
   server refuses an acknowledgement of a version it did not serve, whatever the screen does; the viewer the screen opens is served by the
   server (which records it), Acknowledge opens once the text has been read to its end, and the acknowledgement is recorded with the version and
   its content hash; a concern reaches the owner; My remarks lists it. Synthetic people and company only. */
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
/** A company with one published policy (written by Jordan, approved and published by Owen on the version served to him) and an employee. */
async function company(api: ApiServer) {
  const admin = await api.member("jordan@northwind.example", "admin", "Jordan Avery");
  const owner = await api.member("owen@northwind.example", "owner", "Owen Hart");
  const priya = await api.member("priya@northwind.example", "employee", "Priya Nair");
  const ok = async (method: string, path: string, body: Record<string, unknown>, cookie: string) => {
    const r = await api.call(method, path, body, cookie); expect(r.status, `${path}: ${JSON.stringify(r.body)}`).toBeLessThan(300); return r.body as Record<string, unknown>;
  };
  const text = Array.from({ length: 60 }, (_, i) => `Rule ${i + 1}: lock your screen when you leave your desk.`).join("\n");
  const id = (await ok("POST", "ws/policies", { name: "Clean Desk Policy", body: text, cycle: 12 }, admin.cookie)).id as string;
  await ok("POST", `ws/policies/${id}/submit`, { approverId: owner.id }, admin.cookie);
  const hash = (await ok("POST", `ws/policies/${id}/review`, {}, owner.cookie)).hash as string;
  await ok("POST", `ws/policies/${id}/approve`, { reason: "Reviewed with facilities", hash }, owner.cookie);
  await ok("POST", `ws/policies/${id}/publish`, { hash }, owner.cookie);
  return { admin, owner, priya, id, hash };
}

test("the server refuses an acknowledgement it did not serve; the screen reads first, then records the version and its hash", async ({ page, baseURL }) => {
  test.setTimeout(240_000);
  const api = new ApiServer(baseURL!); const { priya, id, hash } = await company(api);
  // knowing the hash is not reading: nothing was served to Priya, so the server refuses, whatever the screen does
  const bare = await api.call("POST", "ws/me/acknowledgements", { policyId: id, hash }, priya.cookie);
  expect(bare.status).toBe(403); expect((bare.body as { error: string }).error).toMatch(/not shown to you/);
  await api.serve(page, priya.cookie); const errors = watch(page);
  await start(page, "/ws/work");
  await page.getByRole("tab", { name: /^Policies/ }).first().click();
  await page.getByRole("button", { name: "Read & acknowledge Clean Desk Policy" }).click();
  const dlg = page.getByRole("dialog"); const doc = dlg.getByRole("document");
  await expect(doc).toContainText("Rule 1:", { timeout: 30_000 });
  await expect(dlg).toContainText("Owen Hart"); // approved by
  const ack = dlg.getByRole("button", { name: "Acknowledge" });
  await expect(ack).toBeDisabled();
  await doc.focus(); await page.keyboard.press("End");
  await expect(ack).toBeEnabled();
  await ack.click();
  await expect(page.locator("#toast")).toContainText("Acknowledged Clean Desk Policy", { timeout: 30_000 });
  // the server's record: this version, this hash, served first
  const me = await api.call("GET", "ws/data/me", {}, priya.cookie);
  expect((me.body as { acks: Record<string, { ver: string }> }).acks[id]).toMatchObject({ ver: "1.0" });
  expect(api.store.auditLog.filter((e) => e.action === "policy.viewed" && e.actorId === priya.id)).toHaveLength(1);
  expect(api.store.auditLog.find((e) => e.action === "policy.acknowledged" && e.actorId === priya.id)?.changes).toMatchObject({ contentHash: { to: hash } });
  expect(api.failures).toEqual([]); expect(errors).toEqual([]);
});

test("a concern instead of acknowledging reaches the owner; My remarks lists it with its version and status", async ({ page, baseURL }) => {
  test.setTimeout(240_000);
  const api = new ApiServer(baseURL!); const { admin, priya, id } = await company(api);
  await api.serve(page, priya.cookie); const errors = watch(page);
  await start(page, "/ws/work");
  await page.getByRole("tab", { name: /^Policies/ }).first().click();
  await page.getByRole("button", { name: "Read & acknowledge Clean Desk Policy" }).click();
  const dlg = page.getByRole("dialog"); const doc = dlg.getByRole("document");
  await expect(doc).toContainText("Rule 1:", { timeout: 30_000 });
  await doc.focus(); await page.keyboard.press("End");
  await dlg.getByRole("button", { name: "Raise a concern" }).click();
  await dlg.getByLabel(/^Your concern/).fill("Rule 12 cannot work for shared hot desks.");
  await dlg.getByRole("button", { name: "Send concern" }).click();
  await expect(page.locator("#toast")).toContainText("Concern sent", { timeout: 30_000 });
  await expect(page.locator(`#library [data-policy="${id}"]`)).toContainText("Concern raised");
  expect(api.store.notices.some((n) => n.userId === admin.id && /raised a concern about policy/.test(n.text))).toBe(true);
  await page.getByRole("tab", { name: /^Tasks/ }).first().click();
  const mine = page.getByTestId("my-remarks");
  await expect(mine).toContainText("Clean Desk Policy · v1.0");
  await expect(mine).toContainText("Concern raised");
  expect(api.failures).toEqual([]); expect(errors).toEqual([]);
});
