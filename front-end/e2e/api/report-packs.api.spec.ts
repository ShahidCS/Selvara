import { expect, test } from "@playwright/test";
import { STEP_UP_DEFAULT } from "@/lib/exportDatasets";
import { ApiServer, settle } from "./apiServer";

/* Report packs in the production screens (docs/security/SOD_MATRIX.md section 18, Reports): a pack follows the export permission of the data it
   holds. Synthetic data only; the secret-shaped value is built at run time and is not real. */
const KEY = ["sk", "live", "Q1w2E3r4T5y6U7i8"].join("_");

test("Reports: a pack the person may not export is disabled with the reason, another asks for a confirmation, and a flagged value is explained", async ({ page, baseURL }) => {
  test.setTimeout(180_000);
  const api = new ApiServer(baseURL!);
  const jordan = await api.member("jordan@northwind.example", "admin", "Jordan Avery"); const owen = await api.member("owen@northwind.example", "owner", "Owen Hart");
  const ok = async (path: string, b: Record<string, unknown>, cookie = jordan.cookie) => { const r = await api.call("POST", path, b, cookie); expect(r.status, `${path}: ${JSON.stringify(r.body)}`).toBeLessThan(300); };
  await ok("ws/vendors", { name: `Example Vendor ${KEY}`, cat: "Cloud", tier: "High", data: false });
  await ok("ws/reports/schedules", { name: "Risk register export", freq: "Monthly", detail: "1st", recip: "Board" }, owen.cookie);
  await ok("ws/export-settings", { module: "risk", roles: ["admin"] });
  await api.serve(page, owen.cookie);
  await page.goto("/ws/reports"); await settle(page);
  const main = page.locator("main#content");
  await expect(main.getByRole("heading", { name: "Stored reports" })).toBeVisible({ timeout: 60_000 });
  const row = main.getByRole("row", { name: /Risk register export.*On demand/ });
  await expect(row.getByText("This report holds data from Risk register, which you don't have permission to export.", { exact: false })).toBeVisible();
  await expect(main.getByRole("button", { name: "Generate now: Risk register export" })).toBeDisabled();
  await expect(main.getByRole("button", { name: "Schedule Risk register export" })).toBeDisabled();
  // the schedule the person set up earlier is held, in words
  await expect(main.getByText("Held: Owen Hart set it up and may no longer export Risk register.", { exact: false })).toBeVisible();
  // the account inventory is on the company's step-up list
  await main.getByRole("button", { name: "Generate now: Access recertification pack" }).click();
  await expect(page.getByRole("dialog", { name: "Confirm it's you" })).toBeVisible();
  await page.getByRole("dialog").getByRole("button", { name: "Cancel" }).click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  // the schedule form comes back with what was typed when the confirmation is cancelled
  await main.getByRole("button", { name: "Schedule Access recertification pack" }).click();
  await page.getByLabel(/^Recipients/).fill("Board"); await page.getByRole("button", { name: "Save schedule" }).click();
  await expect(page.getByRole("dialog", { name: "Confirm it's you" })).toBeVisible();
  await page.getByRole("dialog").getByRole("button", { name: "Cancel" }).click();
  await expect(page.getByLabel(/^Recipients/)).toHaveValue("Board");
  await page.getByRole("dialog").getByRole("button", { name: "Cancel" }).click();
  // a value that looks like a secret
  await main.getByRole("button", { name: "Generate now: Vendor risk summary" }).click();
  await expect(page.getByTestId("export-flagged")).toBeVisible(); await expect(page.getByTestId("export-flagged")).not.toContainText(KEY);
});

test("Controls: a document asks for the company's confirmation; Export permissions names the reports it governs and the schedules a removal holds", async ({ page, baseURL }) => {
  test.setTimeout(180_000);
  const api = new ApiServer(baseURL!);
  const jordan = await api.member("jordan@northwind.example", "admin", "Jordan Avery"); const owen = await api.member("owen@northwind.example", "owner", "Owen Hart");
  const ok = async (path: string, b: Record<string, unknown>, cookie = jordan.cookie) => { const r = await api.call("POST", path, b, cookie); expect(r.status, `${path}: ${JSON.stringify(r.body)}`).toBeLessThan(300); };
  await ok("ws/controls/adopt", { ids: ["GOV-1"] });
  await ok("ws/reports/schedules", { name: "Vendor risk summary", freq: "Monthly", detail: "1st", recip: "Board" }, owen.cookie);
  await api.serve(page, jordan.cookie);
  await page.goto("/ws/controls"); await settle(page);
  const main = page.locator("main#content"); const more = main.getByRole("button", { name: "Export Controls" });
  await more.click({ timeout: 60_000 });
  const [file] = await Promise.all([page.waitForEvent("download"), page.getByRole("menuitem", { name: /^Control list/ }).click()]);
  expect(file.suggestedFilename()).toBe("control-list.csv"); expect(await (await import("node:fs/promises")).readFile((await file.path())!, "utf8")).toContain("GOV-1");
  await ok("ws/export-settings/step-up", { datasets: [...STEP_UP_DEFAULT, "controls"] });
  await more.click(); await page.getByRole("menuitem", { name: /^Control list/ }).click();
  await expect(page.getByRole("dialog", { name: "Confirm it's you" })).toBeVisible(); await page.getByRole("dialog").getByRole("button", { name: "Cancel" }).click(); await expect(page.getByRole("dialog")).toHaveCount(0);
  await page.goto("/ws/team/exports"); await settle(page);
  await expect(main.getByText(/the packs on Reports and their schedules, the board pack, the engagement report/)).toBeVisible({ timeout: 60_000 });
  await main.getByRole("button", { name: "Change who may export Vendors" }).click();
  await page.getByRole("dialog").getByRole("checkbox", { name: "Process Owner" }).uncheck(); await page.getByRole("dialog").getByRole("button", { name: "Save" }).click();
  await expect(page.getByText(/Report schedules now held: Vendor risk summary/)).toBeVisible();
});
