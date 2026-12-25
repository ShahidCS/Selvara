import { test, expect, type Page } from "@playwright/test";
import { gotoModule, heading, nextPush, openAs, switchTo } from "./helpers";

/* WS4 (evidence requests) and WS9 (My Work counts), in the demonstration build: request from a control → the assignee is told in the bell
   → uploads → submits → a reviewer accepts → the request is closed; return-and-resubmit; the restricted assignee view; the bell's unread
   state and Mark all read; and My Work's counts equal the sidebar badge and the header pill. Synthetic people and files only. */
const text = (s: string) => Buffer.from(s, "utf8");
const INSTRUCTIONS = "Upload the signed Q4 user access review record for the payments platform.";

/** Jordan (or whoever is signed in) asks `person` for evidence from an open request form. */
async function fillRequest(p: Page, person: string, opts: { types?: string[] } = {}) {
  const dlg = p.getByRole("dialog", { name: "Request evidence" });
  await dlg.getByLabel("Find a person").fill(person.split(" ")[0]);
  await dlg.getByLabel("Who should provide it").selectOption({ label: person });
  await dlg.getByLabel("Instructions").fill(INSTRUCTIONS);
  for (const t of opts.types ?? []) await dlg.getByRole("checkbox", { name: t, exact: true }).check();
  await dlg.getByRole("button", { name: "Send request" }).click();
  await expect(dlg).toBeHidden();
}
async function upload(p: Page, name: string, body: string, mime = "text/plain") {
  await p.getByLabel("Add a file").setInputFiles({ name, mimeType: mime, buffer: text(body) });
  await p.getByRole("button", { name: "Upload file" }).click();
}
const status = (p: Page) => p.locator("main .meta-grid dt:text-is('Status') + dd");

test("evidence request lifecycle: request from a control → assignee told → upload → submit → reviewer accepts → closed", async ({ browser }, ti) => {
  test.setTimeout(120_000);
  const s = await openAs(browser, ti, "admin"); const p = s.page;
  await gotoModule(p, "/ws/controls/IAM-2");
  await p.getByRole("button", { name: "Request evidence" }).click();
  await fillRequest(p, "Priya Nair", { types: ["txt"] });
  await p.waitForURL(/\/ws\/work\/ER-\d+$/); const url = new URL(p.url()).pathname; const id = url.split("/").pop()!;
  await expect(heading(p)).toHaveText("Evidence for IAM-2 User access is reviewed on a defined cycle");
  await expect(status(p)).toContainText("Open");
  // the assignee: told in the bell, the request is in My tasks (client-side navigation: the demonstration keeps its data in this tab)
  await switchTo(p, "Priya Nair");
  await nextPush(p, "/ws/work"); await expect(heading(p)).toHaveText("My Work");
  const tasks = p.getByTestId("my-tasks");
  await expect(tasks.locator("li", { hasText: "Evidence for IAM-2" })).toContainText("Evidence request");
  const bell = p.getByRole("button", { name: /^Notifications, \d+\+? unread$/ });
  await bell.click();
  const panel = p.getByRole("dialog", { name: "Notifications" });
  await panel.getByRole("button", { name: /Jordan Avery asked you for evidence: Evidence for IAM-2/ }).click();
  await p.waitForURL(new RegExp(`${url}$`));
  await expect(p.getByTestId("er-instructions")).toHaveText(INSTRUCTIONS);
  // the expected type is enforced; the right one is kept as a draft, then submitted
  await upload(p, "owners.csv", "system,owner\nledger,Priya Nair\n", "text/csv");
  await expect(p.getByTestId("er-files").getByRole("alert")).toContainText("This request expects txt files.");
  await upload(p, "access-review-q4.txt", "Synthetic access review: 42 accounts reviewed, 3 removed.");
  await expect(p.getByTestId("er-files").getByTestId("attachment")).toContainText("access-review-q4.txt");
  await p.getByLabel("Note for the reviewer (optional)").fill("Signed by the payments platform owner");
  await p.getByRole("button", { name: "Submit evidence" }).click();
  await expect(p.locator("#toast")).toContainText(/Submitted as EV-\d+ v1/);
  await expect(status(p)).toContainText("Submitted");
  await expect(p.getByRole("button", { name: "Submit evidence" })).toBeDisabled();
  const ev = (await p.getByRole("main").getByText(/^EV-\d+ v1$/).first().innerText()).split(" ")[0];
  // a reviewer who is neither a contributor nor the assignee accepts: the request closes
  await switchTo(p, "Casey Morgan");
  await nextPush(p, `/ws/evidence/${ev}`);
  await expect(heading(p)).toHaveText("Evidence for IAM-2 User access is reviewed on a defined cycle");
  await p.getByRole("button", { name: "Accept", exact: true }).click();
  const ask = p.getByRole("dialog", { name: "Accept evidence" });
  await ask.getByRole("button", { name: "Accept" }).click(); // BP-016: the file was not scanned, and the reviewer has not said they know
  await expect(ask.getByRole("alert")).toContainText("not scanned for malware");
  await ask.getByRole("checkbox", { name: /not scanned for malware/ }).check();
  await ask.getByRole("button", { name: "Accept" }).click();
  await expect(p.locator("#toast")).toContainText("Evidence accepted");
  await nextPush(p, url);
  await expect(status(p)).toContainText("Accepted");
  await expect(p.getByRole("status").filter({ hasText: "The request is closed." })).toBeVisible();
  // the Activity tab shows the whole lifecycle
  await p.getByRole("tab", { name: "Activity" }).click();
  for (const step of ["Request created", "Request submitted", "Request accepted"]) await expect(p.getByRole("main")).toContainText(step);
  expect(id).toMatch(/^ER-\d+$/);
  expect(s.errors).toEqual([]);
  await s.close();
});

test("evidence request returned with a reason, then submitted again and accepted (from a framework requirement)", async ({ browser }, ti) => {
  test.setTimeout(120_000);
  const s = await openAs(browser, ti, "admin"); const p = s.page;
  await gotoModule(p, "/ws/frameworks/iso27001");
  await p.getByRole("button", { name: /^A\.5\.18 / }).first().click();
  await p.getByRole("button", { name: "Request evidence for IAM-2" }).click();
  await fillRequest(p, "Sam Lee");
  // the framework page stays open; the toast names the request
  const toast = await p.locator("#toast").filter({ hasText: "Evidence requested from Sam Lee" }).innerText();
  const url = `/ws/work/${toast.match(/\((ER-\d+)\)/)![1]}`;
  await switchTo(p, "Sam Lee");
  await nextPush(p, url);
  await upload(p, "review-v1.txt", "First draft of the access review.");
  await p.getByRole("button", { name: "Submit evidence" }).click();
  await expect(p.locator("#toast")).toContainText(/Submitted as EV-\d+ v1/);
  // GAP-013: a Risk Analyst opens Evidence, so their submission is a link to the evidence, not plain text
  const ev = (await p.getByRole("main").getByRole("button", { name: /^Open EV-\d+ v1$/ }).first().innerText()).match(/EV-\d+/)![0];
  // the requester (also the reviewer) returns it: a reason is required
  await switchTo(p, "Jordan Avery");
  await nextPush(p, `/ws/evidence/${ev}`);
  await p.getByRole("button", { name: "Reject", exact: true }).click();
  const dlg = p.getByRole("dialog", { name: "Reject evidence" });
  await dlg.getByRole("button", { name: "Reject" }).click();
  await expect(dlg.getByRole("alert")).toContainText(/at least 10 characters/);
  await dlg.getByLabel(/What needs fixing/).fill("The reviewer's signature is missing");
  await dlg.getByRole("button", { name: "Reject" }).click();
  await expect(dlg).toBeHidden();
  // the assignee sees why, and submits again: a new version of the same evidence
  await switchTo(p, "Sam Lee");
  await nextPush(p, url);
  await expect(p.getByTestId("er-returned")).toContainText("The reviewer's signature is missing");
  await expect(status(p)).toContainText("Returned");
  await upload(p, "review-v2.txt", "Signed access review.");
  await p.getByRole("button", { name: "Submit evidence" }).click();
  await expect(p.locator("#toast")).toContainText(new RegExp(`Submitted as ${ev} v2`));
  await switchTo(p, "Jordan Avery");
  await nextPush(p, `/ws/evidence/${ev}`);
  await p.getByRole("button", { name: "Accept", exact: true }).click();
  const ask = p.getByRole("dialog", { name: "Accept evidence" });
  await ask.getByRole("checkbox", { name: /not scanned for malware/ }).check();
  await ask.getByRole("button", { name: "Accept" }).click();
  await nextPush(p, url);
  await expect(status(p)).toContainText("Accepted");
  expect(s.errors).toEqual([]);
  await s.close();
});

test("an assignee without the Evidence library sees only their own request (the Evidence page lists every request for admins)", async ({ browser }, ti) => {
  test.setTimeout(120_000);
  const s = await openAs(browser, ti, "admin"); const p = s.page;
  await gotoModule(p, "/ws/evidence");
  await p.getByRole("tab", { name: "Requests" }).click();
  for (const who of ["Priya Nair", "Sam Lee"]) {
    await p.getByRole("button", { name: "Request evidence" }).click();
    await p.getByRole("dialog", { name: "Request evidence" }).getByLabel(/^Control/).selectOption({ index: 1 });
    await fillRequest(p, who);
    await p.waitForURL(/\/ws\/work\/ER-\d+$/);
    await nextPush(p, "/ws/evidence");
  }
  await expect(p.getByRole("table", { name: "Evidence requests" }).getByRole("row")).toHaveCount(3); // the header and two requests
  const ids = await p.getByRole("table", { name: "Evidence requests" }).locator("tbody tr td:first-child").allInnerTexts();
  await switchTo(p, "Priya Nair");
  await nextPush(p, "/ws/work"); await expect(heading(p)).toHaveText("My Work");
  await expect(p.getByTestId("my-tasks").locator("li[data-kind='evidence-request']")).toHaveCount(1);
  // the other request does not exist for her: one page is hers, the other "not found"
  const seen: string[] = [];
  for (const id of ids) {
    await nextPush(p, `/ws/work/${id}`); await expect(heading(p)).not.toHaveText("");
    seen.push(await heading(p).innerText() === "Evidence request not found" ? "not found" : (await p.getByRole("main").innerText()).includes("assigned to Priya Nair") ? "hers" : "other");
  }
  expect(seen.sort()).toEqual(["hers", "not found"]);
  // the Evidence library stays closed to her
  await expect(p.getByRole("navigation", { name: "Company" }).getByText("Evidence", { exact: true })).toHaveCount(0);
  expect(s.errors).toEqual([]);
  await s.close();
});

test("the bell: an evidence request notice is unread until opened; Mark all read clears the count", async ({ browser }, ti) => {
  const s = await openAs(browser, ti, "admin"); const p = s.page;
  await gotoModule(p, "/ws/controls/IAM-2");
  await p.getByRole("button", { name: "Request evidence" }).click();
  await fillRequest(p, "Owen Hart");
  await p.waitForURL(/\/ws\/work\/ER-\d+$/);
  await switchTo(p, "Owen Hart");
  const bell = p.getByRole("button", { name: /^Notifications, \d+\+? unread$/ });
  const before = Number((await bell.getAttribute("aria-label"))!.match(/(\d+)\+? unread/)![1]);
  expect(before).toBeGreaterThan(0);
  await bell.click();
  const panel = p.getByRole("dialog", { name: "Notifications" });
  const item = panel.getByRole("button", { name: /Jordan Avery asked you for evidence/ });
  await expect(item).toContainText("Unread");
  await panel.getByRole("button", { name: "Mark all read" }).click();
  await expect(panel.getByRole("status").first()).toContainText("You are all caught up");
  await expect(item).not.toContainText("Unread");
  await p.keyboard.press("Escape");
  await expect(p.getByRole("button", { name: "Notifications", exact: true })).toBeVisible();
  expect(s.errors).toEqual([]);
  await s.close();
});

/** The figure on the sidebar's My Work entry (0 when it shows none). */
async function badge(p: Page) {
  const cnt = p.locator("#sidebar .nav-item", { hasText: "My Work" }).locator(".cnt");
  return (await cnt.count()) ? Number((await cnt.first().innerText()).match(/^\d+/)![0]) : 0;
}
const tile = async (p: Page, label: string) => Number(await p.getByRole("group", { name: "Your work summary" }).locator(".kpi-tile", { hasText: label }).locator(".kpi-v").innerText());

test("My Work: the cards, Tasks, the header pill and the sidebar badge agree (WS9)", async ({ browser }, ti) => {
  test.setTimeout(120_000);
  for (const role of ["employee", "admin", "owner", "analyst"]) {
    const s = await openAs(browser, ti, role); const p = s.page;
    await gotoModule(p, "/ws/work");
    const open = await tile(p, "Open tasks"); const pol = await tile(p, "Policies to acknowledge"); const dec = await tile(p, "Decisions waiting");
    const tasks = p.getByTestId("my-tasks");
    await expect(tasks.getByRole("list", { name: "Open tasks" }).getByRole("listitem")).toHaveCount(open);
    if (pol) await expect(tasks.getByRole("list", { name: "Policies to acknowledge" }).getByRole("listitem")).toHaveCount(pol);
    expect(await badge(p), role).toBe(open + pol);
    const pill = p.getByRole("button", { name: /approvals? waiting for you$/ });
    if (dec) expect(Number((await pill.getAttribute("aria-label"))!.match(/^\d+/)![0]), role).toBe(dec); else await expect(pill).toHaveCount(0);
    // overdue tasks come first
    const dues = await tasks.getByRole("list", { name: "Open tasks" }).getByRole("listitem").allInnerTexts();
    const firstNotOverdue = dues.findIndex((x) => !/Overdue since/.test(x));
    expect(dues.slice(firstNotOverdue < 0 ? dues.length : firstNotOverdue).some((x) => /Overdue since/.test(x)), role).toBe(false);
    expect(s.errors).toEqual([]);
    await s.close();
  }
});
