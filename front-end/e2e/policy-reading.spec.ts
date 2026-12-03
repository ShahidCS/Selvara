import { test, expect, type Locator, type Page } from "@playwright/test";
import { gotoModule, nextPush, openAs, pickOption, switchTo } from "./helpers";

/* WS6: read before acknowledging or deciding a policy (owner brief), in the demonstration build. The viewer shows the version, its owner and
   approval date; its actions open only once the text has been read to its end (a text shorter than its box: once shown); a concern goes to the
   owner instead of an acknowledgement; the approver decides in the same viewer, with the changes marked. The server's own refusals are tested in
   tests/unit/ws6-read-before-ack.test.ts and e2e/api/ws6-policy-reading.api.spec.ts. Synthetic personas and policies only. */
const atEnd = (doc: Locator) => doc.evaluate((el) => el.scrollHeight - el.scrollTop - el.clientHeight <= 4);
const overflows = (doc: Locator) => doc.evaluate((el) => el.scrollHeight > el.clientHeight + 4);
async function openPolicies(p: Page) {
  await gotoModule(p, "/ws/work");
  await p.getByRole("tab", { name: /^Policies/ }).first().click();
}

test("Acknowledge opens only once the policy has been scrolled to its end, by keyboard too", async ({ browser }, ti) => {
  const s = await openAs(browser, ti, "employee", { width: 360, height: 480 }); const p = s.page; // a phone: the text is longer than its box
  await openPolicies(p);
  await p.getByRole("button", { name: "Read & acknowledge Cryptography & Key Management Policy" }).click();
  const dlg = p.getByRole("dialog"); const doc = dlg.getByRole("document");
  await expect(doc).toBeVisible();
  await expect(dlg).toContainText("Version"); await expect(dlg).toContainText("Owner"); await expect(dlg).toContainText("Approved");
  expect(await overflows(doc)).toBe(true);
  const ack = dlg.getByRole("button", { name: "Acknowledge" }); const concern = dlg.getByRole("button", { name: "Raise a concern" });
  await expect(ack).toBeDisabled(); await expect(concern).toBeDisabled();
  await expect(dlg.locator("#pv-gate")).toContainText("Scroll to the end of the policy");
  await expect(ack).toHaveAttribute("aria-describedby", "pv-gate");
  // halfway is not the end
  await doc.evaluate((el) => el.scrollTo(0, (el.scrollHeight - el.clientHeight) / 2));
  await p.waitForTimeout(150);
  await expect(ack).toBeDisabled();
  // the text box is focusable; End scrolls it to its end
  await doc.focus(); await p.keyboard.press("End");
  await expect.poll(() => atEnd(doc)).toBe(true);
  await expect(ack).toBeEnabled();
  await expect(dlg.locator("#pv-gate")).toContainText("You have read to the end.");
  await ack.click();
  await expect(p.locator("#toast")).toContainText("Acknowledged Cryptography & Key Management Policy");
  await expect(p.getByRole("button", { name: "Read Cryptography & Key Management Policy", exact: true })).toBeVisible();
  expect(s.errors).toEqual([]);
  await s.close();
});

test("a text shorter than its box counts as read once shown", async ({ browser }, ti) => {
  const s = await openAs(browser, ti, "employee"); const p = s.page;
  await openPolicies(p);
  await p.getByRole("button", { name: "Read & acknowledge Cryptography & Key Management Policy" }).click();
  const dlg = p.getByRole("dialog"); const doc = dlg.getByRole("document");
  await expect(doc).toBeVisible();
  expect(await overflows(doc)).toBe(false);
  await expect(dlg.getByRole("button", { name: "Acknowledge" })).toBeEnabled();
  expect(s.errors).toEqual([]);
  await s.close();
});

test("a concern instead of acknowledging: text required, the status says so, My remarks lists it, the owner answers", async ({ browser }, ti) => {
  const s = await openAs(browser, ti, "employee"); const p = s.page;
  await openPolicies(p);
  await p.getByRole("button", { name: "Read & acknowledge Business Continuity & DR Policy" }).click();
  const dlg = p.getByRole("dialog");
  await dlg.getByRole("button", { name: "Raise a concern" }).click();
  await dlg.getByRole("button", { name: "Send concern" }).click();
  await expect(dlg.getByRole("alert").filter({ hasText: "A concern of at least 10 characters is required." })).toBeVisible();
  await dlg.getByLabel(/^Your concern/).fill("The recovery time in section 2 is longer than the contract allows.");
  await dlg.getByRole("button", { name: "Send concern" }).click();
  await expect(p.locator("#toast")).toContainText("Concern sent");
  const card = p.locator("#library [data-policy=\"P-007\"]");
  await expect(card).toContainText("Concern raised");
  // My remarks (Tasks tab): the policy, the version, the status
  await p.getByRole("tab", { name: /^Tasks/ }).first().click();
  const mine = p.getByTestId("my-remarks");
  await expect(mine).toContainText("Business Continuity & DR Policy · v");
  await expect(mine).toContainText("The recovery time in section 2");
  // the owner (J. Avery) sees it on the policy and responds
  await switchTo(p, "Jordan Avery");
  await nextPush(p, "/ws/policies/P-007");
  const fb = p.getByTestId("policy-feedback");
  await expect(fb).toContainText("The recovery time in section 2");
  await fb.getByRole("button", { name: "Respond to Priya Nair" }).first().click();
  await p.getByRole("dialog").getByLabel(/^Your response/).fill("Section 2 follows the contract from next quarter.");
  await p.getByRole("dialog").getByRole("button", { name: "Send response" }).click();
  await expect(p.locator("#toast")).toContainText("Response sent to Priya Nair");
  await expect(fb).toContainText("Owner responded");
  expect(s.errors).toEqual([]);
  await s.close();
});

test("the approver decides in the same viewer, with the changes marked, only after reading to the end", async ({ browser }, ti) => {
  const s = await openAs(browser, ti, "admin"); const p = s.page;
  await gotoModule(p, "/ws/policies/new");
  await p.getByLabel(/^Policy name/).fill("Reading Gate Policy");
  await p.getByLabel("Policy text").fill(Array.from({ length: 40 }, (_, i) => `Rule ${i + 1}: keep this line in mind.`).join("\n"));
  await p.getByRole("button", { name: "Create policy" }).click();
  await expect(p).toHaveURL(/\/ws\/policies\/P-[\w-]+$/);
  const url = new URL(p.url()).pathname;
  await p.getByRole("button", { name: "Submit for review" }).click();
  await pickOption(p, /^Named approver/, "Owen Hart");
  await p.getByRole("dialog").getByRole("button", { name: "Submit for review" }).click();
  await switchTo(p, "Owen Hart");
  await nextPush(p, url);
  await p.getByRole("button", { name: "Approve", exact: true }).click();
  const dlg = p.getByRole("dialog"); const doc = dlg.getByRole("document");
  await expect(doc).toBeVisible();
  const approve = dlg.getByRole("button", { name: "Approve (immutable)" }); const later = dlg.getByRole("button", { name: "Save and decide later" });
  await expect(approve).toBeDisabled(); await expect(later).toBeDisabled();
  await expect(dlg.getByRole("radiogroup", { name: "Decision" })).toBeVisible();
  await doc.evaluate((el) => { el.scrollTop = el.scrollHeight; el.dispatchEvent(new Event("scroll")); });
  await expect(approve).toBeEnabled();
  await dlg.getByLabel(/^Approval reason/).fill("Read every rule with the owner");
  await approve.click();
  await expect(p.locator("#toast")).toContainText("Approved: version is now immutable");
  // publishing opens the viewer again
  await p.getByRole("button", { name: "Publish", exact: true }).click();
  const doc2 = p.getByRole("dialog").getByRole("document");
  await doc2.evaluate((el) => { el.scrollTop = el.scrollHeight; el.dispatchEvent(new Event("scroll")); });
  await p.getByRole("dialog").getByRole("button", { name: "Publish" }).click();
  await expect(p.locator("#toast")).toContainText("Published");
  expect(s.errors).toEqual([]);
  await s.close();
});

test("an emergency change is approved retrospectively in the viewer, only after its emergency version is read to the end", async ({ browser }, ti) => {
  const s = await openAs(browser, ti, "admin"); const p = s.page; // Jordan Avery writes it and publishes it at once
  await gotoModule(p, "/ws/policies/new");
  await p.getByLabel(/^Policy name/).fill("Emergency Gate Policy");
  await p.getByLabel("Policy text").fill(Array.from({ length: 40 }, (_, i) => `Step ${i + 1}: isolate the affected hosts.`).join("\n"));
  await p.getByRole("button", { name: "Create policy" }).click();
  await expect(p).toHaveURL(/\/ws\/policies\/P-[\w-]+$/);
  const url = new URL(p.url()).pathname;
  await p.getByRole("button", { name: "Emergency publish" }).click();
  await p.getByRole("dialog").getByLabel(/^Emergency justification/).fill("Active ransomware incident, contain now");
  await p.getByRole("dialog").getByRole("button", { name: "Publish now (creates exception)" }).click();
  await expect(p.locator("#toast")).toContainText("Retrospective approval due by");
  // a different owner decides, in the viewer, on the emergency version
  await switchTo(p, "Owen Hart");
  await nextPush(p, url);
  await p.getByRole("button", { name: "Approve retrospectively" }).click();
  const dlg = p.getByRole("dialog"); const doc = dlg.getByRole("document");
  await expect(doc).toContainText("Step 40: isolate the affected hosts.");
  await expect(dlg).toContainText("emergency change"); await expect(dlg).toContainText("Active ransomware incident, contain now");
  await expect(dlg.getByRole("radiogroup", { name: "Decision" })).toBeVisible();
  const approve = dlg.getByRole("button", { name: "Approve retrospectively" });
  await expect(approve).toBeDisabled();
  await expect(approve).toHaveAttribute("aria-describedby", "pv-gate");
  await doc.evaluate((el) => { el.scrollTop = el.scrollHeight; el.dispatchEvent(new Event("scroll")); });
  await expect(approve).toBeEnabled();
  await dlg.getByLabel(/^Approval reason/).fill("Checked the incident record");
  await approve.click();
  await expect(p.locator("#toast")).toContainText("Emergency change approved retrospectively");
  await expect(p.getByRole("button", { name: "Approve retrospectively" })).toHaveCount(0); // nothing left to decide
  expect(s.errors).toEqual([]);
  await s.close();
});
