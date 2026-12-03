import { expect, test } from "@playwright/test";
import { ApiServer, settle } from "./apiServer";

/* The production Ask view's early check (NEXT_PUBLIC_API_MODE=http): a member's name in the question is flagged before anything is sent. The
   names are indexed once per member list (lib/pii.ts NamesMatcher); the server's own check is the control. Synthetic data only. */
test("the Ask view flags a member's name in the question, in any case, before anything is sent", async ({ page, baseURL }) => {
  const api = new ApiServer(baseURL!);
  const admin = await api.member("jordan@northwind.example", "admin", "Jordan Avery");
  await api.member("ana@northwind.example", "analyst", "Ana Silva");
  await api.serve(page, admin.cookie);
  await page.goto("/ws/work");
  await settle(page);
  await expect(page.locator("main#content h1").first()).toBeVisible({ timeout: 60_000 });
  await page.getByRole("button", { name: /^Ask AI/ }).click(); // as a person opens it (the topbar button)
  const box = page.getByLabel("Ask the assistant");
  await expect(box).toBeVisible({ timeout: 60_000 });
  await box.fill("Draft a reminder about the quarterly access review");
  await expect(page.locator("#asst-warn")).toHaveCount(0);
  await box.fill("Draft a reminder for ana  SILVA about the quarterly access review");
  await expect(page.locator("#asst-warn")).toContainText("person's name");
  await expect(box).toHaveAttribute("aria-describedby", "asst-warn");
  await box.fill("Draft a reminder for Anastasia about the quarterly access review"); // not a whole name
  await expect(page.locator("#asst-warn")).toHaveCount(0);
});
