import { test, expect, type Page } from "@playwright/test";
import { gotoModule, nextPush, openAs } from "./helpers";

/* WS10 (phase 3b), in the demonstration build: removing a file from evidence makes a new version without it, with a required note; the
   earlier version's file stays in the version history, viewable and downloadable; the new version goes back to review. Synthetic files only. */
const text = (s: string) => Buffer.from(s, "utf8");
async function attach(p: Page, name: string, buffer: Buffer, mimeType: string) {
  await p.getByRole("button", { name: "Attach file" }).click();
  const dlg = p.getByRole("dialog", { name: "Attach file" });
  await dlg.getByLabel("Or choose a file to try the viewer (optional)").setInputFiles({ name, mimeType, buffer });
  await expect(dlg.getByLabel(/^File name/)).toHaveValue(name);
  await dlg.getByRole("button", { name: "Attach" }).click();
  await expect(dlg).toBeHidden();
}

test("removing an evidence file makes a new version; the earlier version's file stays viewable and downloadable", async ({ browser }, ti) => {
  const s = await openAs(browser, ti, "admin"); const p = s.page;
  await gotoModule(p, "/ws/evidence");
  await nextPush(p, "/ws/evidence/EV-205");
  await attach(p, "access-review-notes.txt", text("Synthetic access review notes for the demonstration."), "text/plain");
  const ver = Number((await p.locator(".meta-grid dt:text-is('Current version') + dd").innerText()).replace(/\D/g, ""));
  const current = p.getByRole("heading", { level: 2, name: "Attachments" }).locator("xpath=ancestor::div[contains(@class,'card')][1]");
  await current.getByRole("button", { name: "Remove access-review-notes.txt" }).click();
  const dlg = p.getByRole("dialog", { name: "Remove file" });
  await expect(dlg).toContainText(`makes version v${ver + 1}`);
  await expect(dlg).toContainText("Nothing is deleted");
  await dlg.getByLabel(/Why is it removed/).fill("too short");
  await dlg.getByRole("button", { name: "Remove file" }).click();
  await expect(dlg.getByRole("alert")).toContainText(/at least 10 characters/);
  await dlg.getByLabel(/Why is it removed/).fill("Replaced by the signed review record");
  await dlg.getByRole("button", { name: "Remove file" }).click();
  await expect(dlg).toBeHidden();
  // a new version without the file, waiting for review
  await expect(p.locator(".meta-grid dt:text-is('Current version') + dd")).toHaveText(`v${ver + 1}`);
  await expect(current.getByTestId("attachment").filter({ hasText: "access-review-notes.txt" })).toHaveCount(0);
  await expect(p.getByRole("heading", { level: 2, name: "Review" }).locator("xpath=ancestor::div[contains(@class,'card')][1]")).toContainText("Pending review");
  const history = p.getByRole("heading", { level: 2, name: "Version history" }).locator("xpath=ancestor::div[contains(@class,'card')][1]");
  await expect(history.getByRole("row").filter({ hasText: `v${ver + 1}` })).toContainText("Removed access-review-notes.txt: Replaced by the signed review record");
  // the earlier version's file is kept: viewable and downloadable
  const earlier = history.getByTestId("earlier-files");
  const card = earlier.getByTestId("attachment").filter({ hasText: "access-review-notes.txt" });
  await expect(card).toContainText(`in v${ver}, removed in v${ver + 1} by Jordan Avery`);
  await card.getByRole("button", { name: "View access-review-notes.txt" }).click();
  const viewer = p.getByRole("dialog", { name: "access-review-notes.txt" });
  await expect(viewer).toContainText("Synthetic access review notes for the demonstration.");
  await p.keyboard.press("Escape"); await expect(viewer).toBeHidden();
  const [dl] = await Promise.all([p.waitForEvent("download"), card.getByRole("button", { name: "Download access-review-notes.txt" }).click()]);
  expect(dl.suggestedFilename()).toBe("access-review-notes.txt");
  expect(s.errors).toEqual([]);
  await s.close();
});
