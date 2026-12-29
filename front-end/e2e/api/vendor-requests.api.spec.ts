import { expect, test } from "@playwright/test";
import { ApiServer, settle } from "./apiServer";

/* A request for a new vendor in the production screens against the real server code over the in-memory stand-ins (apiServer.ts).
   Synthetic people and companies only. */
test("a Member asks for a new vendor, an admin finds the decision in My Work, and the Member follows it there", async ({ browser, baseURL }) => {
  test.setTimeout(240_000);
  const api = new ApiServer(baseURL!); const eve = await api.member("eve@northwind.example", "employee", "Eve Member"); const casey = await api.member("casey@northwind.example", "admin", "Casey Morgan");
  const open = async (cookie: string) => { const ctx = await browser.newContext(); const page = await ctx.newPage(); await api.serve(page, cookie); await page.goto("/ws/work"); await settle(page); await expect(page.getByTestId("my-tasks")).toBeVisible({ timeout: 60_000 }); return { page, close: () => ctx.close() }; };
  const member = await open(eve.cookie); await expect(member.page.getByRole("list", { name: "Your vendor requests" })).toHaveCount(0);
  await member.page.getByRole("button", { name: "Request a new vendor" }).click(); const dlg = member.page.getByRole("dialog", { name: "Request a new vendor" });
  await dlg.getByLabel(/Vendor name/).fill("Example Analytics"); await dlg.getByLabel(/What will it be used for/).fill("Synthetic purpose"); await dlg.getByRole("button", { name: "Submit request" }).click();
  await expect(member.page.getByText("Vendor request sent. Follow it under Your vendor requests in My Work.")).toBeVisible();
  const row = member.page.getByRole("list", { name: "Your vendor requests" }).getByRole("listitem"); await expect(row).toContainText("Example Analytics"); await expect(row).toContainText("Waiting for a decision");

  const admin = await open(casey.cookie); const task = admin.page.getByRole("list", { name: "Open tasks" }).getByRole("listitem").filter({ hasText: "Decide vendor request: Example Analytics" });
  await expect(task).toContainText("Vendor request"); await task.getByRole("button", { name: "Open" }).click();
  await admin.page.getByRole("button", { name: "Add Example Analytics to inventory" }).click({ timeout: 60_000 }); await expect.poll(() => api.store.auditLog.some((x) => x.action === "vendor.request.approved")).toBe(true); await admin.close();

  await member.page.reload(); await expect(row).toContainText("Approved", { timeout: 60_000 }); await member.close();
});
