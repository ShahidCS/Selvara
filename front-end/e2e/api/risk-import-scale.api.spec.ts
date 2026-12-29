import { expect, test } from "@playwright/test";
import { ApiServer, settle } from "./apiServer";

/* The scale of a risk import (owner decision 2026-12-29) in the production screens against the real server code: the person chooses the scale of
   the file's scores before the rows are checked, a score above it is named with its row, every converted score is marked and counted before the
   import, and the server records the choice. Synthetic people and company only. */
test("the importer chooses one scale for the file and sees every converted score before importing", async ({ browser, baseURL }) => {
  test.setTimeout(240_000);
  const api = new ApiServer(baseURL!); const lee = await api.member("lee@northwind.example", "analyst", "Lee Park");
  const ctx = await browser.newContext(); const page = await ctx.newPage(); await api.serve(page, lee.cookie);
  await page.goto("/ws/risk"); await settle(page);
  await page.locator('[data-tour="risk-import"]').first().click({ timeout: 60_000 });
  const choose = (csv: string) => page.getByLabel("Choose your risk register file").setInputFiles({ name: "register.csv", mimeType: "text/csv", buffer: Buffer.from(csv) });
  const head = "Risk ID,Risk Scenario,Likelihood,Impact,Residual Likelihood,Residual Impact\n";
  await choose(`${head}RK-70,Phishing of staff,4,5,2,3\n`);
  const check = page.getByRole("button", { name: "Check rows" }); const group = page.getByRole("group", { name: /Which scale do the scores in this file use/ });
  await expect(group).toBeVisible(); await expect(check).toBeDisabled(); // nothing is chosen for the person
  await group.getByLabel("1 to 3", { exact: true }).check(); await expect(page.getByRole("alert").filter({ hasText: "3 scores are above the 1 to 3 scale" })).toContainText("4 in row 2"); await expect(check).toBeDisabled();
  await group.getByLabel("1 to 5", { exact: true }).check(); await check.click();
  await expect(page.getByText("No score was converted (scale of the file: 1 to 5).")).toBeVisible();
  await expect(page.getByRole("row", { name: /RK-70/ })).toContainText("6 Medium"); // 2 x 3 as written
  await page.getByRole("button", { name: "Back to columns" }).click(); await page.getByRole("button", { name: "Choose another file" }).click();

  await choose(`${head}RK-71,Vendor outage,3,2,2,1\nRK-72,Lost laptop,1,1,1,1\n`); await expect(check).toBeDisabled(); // another file, another choice
  await group.getByLabel("1 to 3", { exact: true }).check(); await check.click();
  await expect(page.getByText("3 scores in 1 row were converted to the 1 to 5 scale (scale of the file: 1 to 3).")).toBeVisible();
  await expect(page.getByRole("row", { name: /RK-71/ })).toContainText("Converted"); await expect(page.getByRole("row", { name: /RK-71/ })).toContainText("likelihood 3 to 5, impact 2 to 3, residual likelihood 2 to 3");
  await expect(page.getByRole("row", { name: /RK-72/ })).not.toContainText("Converted");
  await page.getByRole("button", { name: "Import 2 risks" }).click(); await expect(page.locator("#toast")).toContainText("Imported 2 new risks");
  const risks = ((await api.call("GET", "ws/data/risk", {}, lee.cookie)).body as { risks: { id: string; l: number; i: number; rl: number; ri: number }[] }).risks;
  expect(risks.find((x) => x.id === "RK-71")).toMatchObject({ l: 5, i: 3, rl: 3, ri: 1 });
  await ctx.close();
});
