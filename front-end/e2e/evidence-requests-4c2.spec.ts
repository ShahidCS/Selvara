import { test, expect, type Page } from "@playwright/test";
import { gotoModule, heading, nextPush, openAs, switchTo } from "./helpers";

/* Phase 4c follow-up (WS4, owner decisions A and B), in the demonstration build: an external auditor who asks the same person for the same
   evidence as an open request joins it as a co-requester, and the earlier due date wins; an auditor asks for evidence of the engagement itself
   ("Q3 board minutes") from the engagement page, the assignee submits it, and the evidence is shared with the engagement
   once a reviewer accepts it (BP-013). Follow-up 3: a
   company admin adds an auditor to an open request and removes them. Synthetic people, files and records only. */
const INSTRUCTIONS = "Upload the signed Q4 user access review record for the payments platform.";
const AUDITOR_NOTE = "Please include the reviewer sign-off page for the sampled quarter.";
const idOf = (p: Page) => new URL(p.url()).pathname.split("/").pop()!;
const status = (p: Page) => p.locator("main .meta-grid dt:text-is('Status') + dd");
const dayPlus = (day: string, n: number) => { const d = new Date(`${day}T00:00:00Z`); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };

async function fillRequest(p: Page, person: string, opts: { instructions?: string; title?: string; dueInDays?: number } = {}) {
  const dlg = p.getByRole("dialog", { name: "Request evidence" });
  if (opts.title) await dlg.getByLabel("What is needed").fill(opts.title);
  await dlg.getByLabel("Find a person").fill(person.split(" ")[0]);
  await dlg.getByLabel("Who should provide it").selectOption({ label: person });
  let due = await dlg.getByLabel("Due date").inputValue();
  if (opts.dueInDays !== undefined) { due = dayPlus(String(await dlg.getByLabel("Due date").getAttribute("min")), opts.dueInDays); await dlg.getByLabel("Due date").fill(due); }
  await dlg.getByLabel("Instructions").fill(opts.instructions ?? INSTRUCTIONS);
  await dlg.getByRole("button", { name: "Send request" }).click();
  await expect(dlg).toBeHidden();
  return due;
}
/** Management gives Morgan Blake live access to AUD-01 (and shares `control` with it when given). */
async function grantAud01(p: Page, control?: string) {
  await gotoModule(p, "/ws/audits/AUD-01");
  await p.getByRole("button", { name: "Send to auditor" }).click();
  await p.getByRole("dialog", { name: "Send to auditor" }).getByRole("button", { name: "Grant access" }).click();
  await expect(p.getByText("Auditor access granted", { exact: true }).first()).toBeVisible();
  if (!control) return;
  await p.getByRole("tab", { name: "Shared with the auditor" }).click();
  await p.getByLabel("Controls to share").selectOption(control);
  await p.getByRole("button", { name: "Share control" }).click();
  await expect(p.getByRole("button", { name: `Stop sharing ${control}` })).toBeVisible();
}

test("an auditor's duplicate request joins the open one, and the earlier due date wins", async ({ browser }, ti) => {
  test.setTimeout(120_000);
  const s = await openAs(browser, ti, "admin"); const p = s.page;
  await grantAud01(p, "GOV-1");
  // management asks Priya for GOV-1 evidence, due in 14 days (the form's default)
  await nextPush(p, "/ws/controls/GOV-1");
  await p.getByRole("button", { name: "Request evidence" }).click();
  const first = await fillRequest(p, "Priya Nair");
  await p.waitForURL(/\/ws\/work\/ER-\d+$/); const er = idOf(p);
  await expect(p.getByTestId("er-due").locator("time")).toHaveAttribute("datetime", first);

  // the auditor asks Priya for the same control's evidence, due in 7 days: they join the open request instead of making another
  await switchTo(p, "Morgan Blake");
  await nextPush(p, "/ws/controls/GOV-1");
  await p.getByRole("button", { name: "Request evidence" }).click();
  const earlier = await fillRequest(p, "Priya Nair", { instructions: AUDITOR_NOTE, dueInDays: 7 });
  expect(earlier < first).toBe(true);
  await expect(p.locator("#toast")).toContainText(`you joined ${er}`);
  await p.waitForURL(new RegExp(`/ws/evidence/${er}$`));
  await expect(heading(p)).toHaveText(/^Evidence for GOV-1 /);
  await expect(p.getByRole("main")).toContainText("Requested by Jordan Avery, assigned to Priya Nair");
  await expect(p.getByTestId("er-due").locator("time")).toHaveAttribute("datetime", earlier);
  await expect(p.getByTestId("er-co")).toContainText("Morgan Blake");
  await expect(p.getByTestId("er-co")).toContainText(AUDITOR_NOTE);
  await expect(p.getByRole("button", { name: "Withdraw" })).toBeEnabled();
  await expect(p.getByRole("button", { name: "Reassign" })).toHaveCount(0);
  // one request in their list
  await nextPush(p, "/ws/evidence");
  await p.getByRole("tab", { name: "Requests" }).click();
  const table = p.getByRole("table", { name: "Evidence requests" });
  await expect(table.locator("tbody tr")).toHaveCount(1);
  await expect(table.locator("tbody tr").first()).toContainText(er);

  // the assignee sees one request, with the auditor's note and the earlier date
  await switchTo(p, "Priya Nair");
  await nextPush(p, `/ws/work/${er}`);
  await expect(p.getByTestId("er-co")).toContainText(AUDITOR_NOTE);
  await expect(p.getByTestId("er-due").locator("time")).toHaveAttribute("datetime", earlier);
  await expect(status(p)).toContainText("Open");
  expect(s.errors).toEqual([]);
  await s.close();
});

test("an auditor requests evidence for the engagement itself; the assignee submits it, and it is shared with the engagement once accepted", async ({ browser }, ti) => {
  test.setTimeout(120_000);
  const s = await openAs(browser, ti, "admin"); const p = s.page;
  await grantAud01(p);

  await switchTo(p, "Morgan Blake");
  await nextPush(p, "/ws/audits/AUD-01");
  await p.getByRole("button", { name: "Request evidence", exact: true }).click();
  await fillRequest(p, "Priya Nair", { title: "Q3 board minutes" });
  await p.waitForURL(/\/ws\/evidence\/ER-\d+$/); const er = idOf(p);
  await expect(heading(p)).toHaveText("Q3 board minutes");
  await expect(p.getByTestId("er-engagement")).toContainText("AUD-01");
  // their requests list names the engagement
  await nextPush(p, "/ws/evidence");
  await p.getByRole("tab", { name: "Requests" }).click();
  const row = p.getByRole("table", { name: "Evidence requests" }).locator("tbody tr", { hasText: er });
  await expect(row.getByTestId("er-row-engagement")).toContainText("AUD-01");

  // the assignee submits a file
  await switchTo(p, "Priya Nair");
  await nextPush(p, `/ws/work/${er}`);
  await expect(heading(p)).toHaveText("Q3 board minutes");
  await p.getByLabel("Add a file").setInputFiles({ name: "board-minutes-q3.txt", mimeType: "text/plain", buffer: Buffer.from("Synthetic board minutes, third quarter.", "utf8") });
  await p.getByRole("button", { name: "Upload file" }).click();
  await expect(p.getByTestId("er-files").getByTestId("attachment")).toContainText("board-minutes-q3.txt");
  await p.getByRole("button", { name: "Submit evidence" }).click();
  await expect(p.locator("#toast")).toContainText(/Submitted as EV-\d+ v1/);
  await expect(status(p)).toContainText("Submitted");
  const ev = (await p.getByRole("main").getByText(/^EV-\d+ v1$/).first().innerText()).split(" ")[0];

  // BP-013: until a reviewer accepts it, the auditor sees only that the request was answered: no file, no evidence
  await switchTo(p, "Morgan Blake");
  await nextPush(p, `/ws/evidence/${er}`);
  await expect(status(p)).toContainText("Submitted");
  await expect(p.getByRole("main")).toContainText("Under the company's review");
  await expect(p.getByRole("main")).not.toContainText("board-minutes-q3.txt");
  await expect(p.getByRole("main")).not.toContainText(ev);
  await nextPush(p, `/ws/evidence/${ev}`);
  await expect(heading(p)).toHaveText("Evidence not found");
  // a reviewer accepts it, knowing the file was not scanned (BP-016)
  await switchTo(p, "Casey Morgan");
  await nextPush(p, `/ws/evidence/${ev}`);
  await p.getByRole("button", { name: "Accept", exact: true }).click();
  const ask = p.getByRole("dialog", { name: "Accept evidence" });
  await ask.getByRole("checkbox", { name: /not scanned for malware/ }).check();
  await ask.getByRole("button", { name: "Accept" }).click();
  await expect(p.locator("#toast")).toContainText("Evidence accepted");

  // the auditor sees the evidence in the engagement (shared with it) and can open it
  await switchTo(p, "Morgan Blake");
  await nextPush(p, "/ws/audits/AUD-01");
  await p.getByRole("tab", { name: "Shared with the auditor" }).click();
  const evLink = p.getByRole("link", { name: ev, exact: true });
  await expect(evLink).toBeVisible();
  await evLink.click();
  await p.waitForURL(new RegExp(`/ws/evidence/${ev}$`));
  await expect(heading(p)).toHaveText("Q3 board minutes");
  // and the request shows it accepted
  await nextPush(p, `/ws/evidence/${er}`);
  await expect(status(p)).toContainText("Accepted");
  expect(s.errors).toEqual([]);
  await s.close();
});

test("a company admin adds an auditor to a request, the auditor finds it in their list, and the admin removes them", async ({ browser }, ti) => {
  test.setTimeout(120_000);
  const s = await openAs(browser, ti, "admin"); const p = s.page;
  await grantAud01(p, "GOV-1");
  await nextPush(p, "/ws/controls/GOV-1");
  await p.getByRole("button", { name: "Request evidence" }).click();
  const due = await fillRequest(p, "Priya Nair");
  await p.waitForURL(/\/ws\/work\/ER-\d+$/); const er = idOf(p);

  // Add auditor: the eligible auditors (a live engagement) and an optional note; the due date does not change
  await p.getByRole("button", { name: "Add auditor" }).click();
  const dlg = p.getByRole("dialog", { name: "Add an external auditor" });
  await dlg.getByLabel("External auditor").click(); // the shared listbox (SelectList), not a native select
  await p.getByRole("option", { name: "Morgan Blake" }).click();
  await dlg.getByLabel("Note for the auditor (optional)").fill("Morgan samples GOV-1 for the surveillance audit.");
  await dlg.getByRole("button", { name: "Add auditor" }).click();
  await expect(dlg).toBeHidden();
  await expect(p.locator("#toast")).toContainText(`Morgan Blake added to ${er}`);
  await expect(p.getByTestId("er-co")).toContainText("added by Jordan Avery");
  await expect(p.getByTestId("er-due").locator("time")).toHaveAttribute("datetime", due);
  await expect(p.getByRole("button", { name: "Add auditor" })).toBeDisabled(); // the only eligible auditor is on it now

  // the auditor finds it in their list and opens it
  await switchTo(p, "Morgan Blake");
  await nextPush(p, "/ws/evidence");
  await p.getByRole("tab", { name: "Requests" }).click();
  const table = p.getByRole("table", { name: "Evidence requests" });
  await expect(table.locator("tbody tr", { hasText: er })).toHaveCount(1);
  await nextPush(p, `/ws/evidence/${er}`);
  await expect(heading(p)).toHaveText(/^Evidence for GOV-1 /);
  await expect(p.getByTestId("er-co")).toContainText("Morgan samples GOV-1");
  await expect(p.getByRole("button", { name: "Add auditor" })).toHaveCount(0);

  // the admin removes them, with a reason
  await switchTo(p, "Jordan Avery");
  await nextPush(p, `/ws/work/${er}`);
  await p.getByRole("button", { name: "Remove Morgan Blake" }).click();
  const rm = p.getByRole("dialog", { name: "Remove Morgan Blake" });
  await rm.getByLabel("Why are they removed?").fill("Added to the wrong request by mistake.");
  await rm.getByRole("button", { name: "Remove", exact: true }).click();
  await expect(rm).toBeHidden();
  await expect(p.getByTestId("er-co")).toContainText("Removed by Jordan Avery");
  await expect(p.getByTestId("er-due").locator("time")).toHaveAttribute("datetime", due);

  // the request has left the auditor's list
  await switchTo(p, "Morgan Blake");
  await nextPush(p, "/ws/evidence");
  await p.getByRole("tab", { name: "Requests" }).click();
  await expect(p.getByRole("main")).not.toContainText(er);
  expect(s.errors).toEqual([]);
  await s.close();
});
