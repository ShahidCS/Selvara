import { expect, test, type Browser, type ConsoleMessage } from "@playwright/test";
import { ApiServer, settle } from "./apiServer";
import type { Actor } from "@/server/ws/store";
import type { AiSystem } from "@/server/ws/ai";

/* Low findings, batch 4b (owner decision), in the production screens (NEXT_PUBLIC_API_MODE=http) against the real server code over the
   in-memory stand-ins (apiServer.ts). GAP-028: an employee who owns an issue and a treatment action (their role cannot open Issues or Risk)
   updates them from My Work: progress notes, a closure proposal, "done". GAP-045: the same employee owns an AI system and, from My Work, edits
   its description and dismisses a signal with a reason. tests/unit/lowBatch4b.test.ts covers every rule. Synthetic people and company only. */
const DEV_ONLY = /_clientMiddlewareManifest/;
const push = (page: import("@playwright/test").Page, to: string) => page.evaluate((p) => (window as unknown as { next: { router: { push: (u: string) => Promise<boolean> } } }).next.router.push(p), to);

async function as(browser: Browser, api: ApiServer, cookie: string, to = "/ws/work") {
  const ctx = await browser.newContext(); const page = await ctx.newPage(); const errors: string[] = [];
  page.on("console", (m: ConsoleMessage) => { if (m.type() === "error" && !DEV_ONLY.test(m.text())) errors.push(m.text().slice(0, 400)); });
  page.on("pageerror", (e) => errors.push(e.message));
  await api.serve(page, cookie);
  await page.goto("/ws/work"); await settle(page);
  await expect(page.locator("main#content h1").first()).toBeVisible({ timeout: 60_000 });
  await page.waitForLoadState("networkidle", { timeout: 15_000 }).catch(() => undefined);
  await push(page, to);
  return { page, errors, close: () => ctx.close() };
}
const log = (api: ApiServer, action: string) => api.store.auditLog.filter((x) => x.action === action).map((x) => `${x.actor}: ${x.target}`);
const VIA = "by the owner from My Work";

test("GAP-028 and GAP-045: an employee updates the issue, treatment action and AI system they own from My Work", async ({ browser, baseURL }) => {
  test.setTimeout(240_000);
  const api = new ApiServer(baseURL!);
  const jordan = await api.member("jordan@northwind.example", "admin", "Jordan Avery");
  const owen = await api.member("owen@northwind.example", "owner", "Owen Hart");
  const ana = await api.member("ana@northwind.example", "analyst", "Ana Silva");
  const priya = await api.member("priya@northwind.example", "employee", "Priya Nair");
  const due = new Date(Date.now() + 5 * 86_400_000).toISOString().slice(0, 10);
  expect((await api.call("POST", "ws/issues", { title: "Patch the VPN gateway", sev: "Medium", ownerId: priya.id, due }, ana.cookie)).status).toBeLessThan(300);
  expect((await api.call("POST", "ws/risks", { title: "VPN exposure", ownerId: owen.id }, ana.cookie)).status).toBeLessThan(300);
  expect((await api.call("POST", "ws/risks/RK-01/actions", { text: "Apply the vendor patch", ownerId: priya.id, due }, ana.cookie)).status).toBeLessThan(300);
  expect((await api.call("POST", "ws/ai/systems", { name: "Ticket triage model", purpose: "Routes support tickets", ownerId: priya.id }, jordan.cookie)).status).toBe(200);
  const seed: Actor = { id: "seed", name: "Seed", role: "admin", tenantId: api.company, ip: "198.51.100.7", committed: [] };
  await api.d.ws.tx(seed, Date.now(), async (t) => {
    const rec = (await t.get<AiSystem>("ai-system", "AI-01"))!;
    rec.data.signals.push({ id: "SG-1", at: Date.now(), sev: "Review", source: "PII blocker", text: "A question named a person", rec: "Remind the team not to paste personal data", status: "Open" });
    await t.update("ai-system", rec.id, rec.data, rec.version);
  });

  const p = await as(browser, api, priya.cookie);
  const tasks = p.page.getByRole("list", { name: "Open tasks" });
  await expect(tasks.getByText("AI signals")).toBeVisible({ timeout: 30_000 });

  // the issue: a progress note, then a closure proposal that waits for a colleague to verify it
  await tasks.getByRole("button", { name: "Update: R-61 Patch the VPN gateway" }).click();
  const issue = p.page.getByRole("dialog", { name: "Update your issue" });
  await issue.getByLabel("Add a progress note").fill("Vendor patch downloaded; change window booked for Friday.");
  await issue.getByRole("button", { name: "Add note" }).click();
  await expect(issue.getByRole("list", { name: "Progress notes, newest first" }).getByText("Vendor patch downloaded; change window booked for Friday.")).toBeVisible({ timeout: 30_000 });
  await issue.getByRole("button", { name: "Propose closure" }).click();
  await expect(issue.getByText("Describe the fix in at least 10 characters.")).toBeVisible();
  await issue.getByLabel("What was fixed").fill("Patched to 9.4.2 and rescanned clean.");
  await issue.getByRole("button", { name: "Propose closure" }).click();
  await expect(issue.getByText("Awaiting verification.")).toBeVisible({ timeout: 30_000 });
  await expect(issue.getByRole("button", { name: "Withdraw proposal" })).toBeVisible();
  await issue.getByRole("button", { name: "Close", exact: true }).last().click(); // the footer button (the header has the X)

  // the treatment action: a note, then done (it leaves My tasks)
  await tasks.getByRole("button", { name: "Update: Apply the vendor patch" }).click();
  const action = p.page.getByRole("dialog", { name: "Update your treatment action" });
  await action.getByLabel("Add a progress note").fill("Patch staged on the standby gateway.");
  await action.getByRole("button", { name: "Add note" }).click();
  await expect(action.getByText("Patch staged on the standby gateway.")).toBeVisible({ timeout: 30_000 });
  await action.getByRole("button", { name: "Mark done" }).click();
  await expect(action).toBeHidden({ timeout: 30_000 });
  await expect(tasks.getByRole("button", { name: "Update: Apply the vendor patch" })).toHaveCount(0);

  // the AI system: its description, and a signal dismissed with a reason
  const card = p.page.getByTestId("your-ai-systems");
  await card.getByRole("button", { name: "Update AI-01 Ticket triage model" }).click();
  const ai = p.page.getByRole("dialog", { name: "Update your AI system" });
  await ai.getByLabel("Purpose").fill("Routes and tags support tickets");
  await ai.getByRole("button", { name: "Save description" }).click();
  await expect.poll(() => log(api, "ai.updated")).toEqual([`Priya Nair: AI-01 Ticket triage model; ${VIA}`]);
  await ai.getByRole("button", { name: "Dismiss", exact: true }).click();
  await ai.getByLabel("Why dismiss it?").fill("Test question from the training session");
  await ai.getByRole("button", { name: "Dismiss signal" }).click();
  await expect(ai.getByText("No open signals.")).toBeVisible({ timeout: 30_000 });
  await ai.getByRole("button", { name: "Close", exact: true }).last().click(); // the footer button (the header has the X)
  await expect(tasks.getByText("AI signals")).toHaveCount(0);

  expect(log(api, "issue.progress.noted")).toEqual([`Priya Nair: R-61: Vendor patch downloaded; change window booked for Friday.; ${VIA}`]);
  expect(log(api, "issue.closure.proposed")).toEqual([expect.stringMatching(new RegExp(`^Priya Nair: R-61 \\(Medium\\) .*; ${VIA}$`))]);
  expect(log(api, "risk.action.noted")).toEqual([`Priya Nair: RK-01: Apply the vendor patch: Patch staged on the standby gateway.; ${VIA}`]);
  expect(log(api, "risk.action.done")).toEqual([`Priya Nair: RK-01: Apply the vendor patch; ${VIA}`]);
  expect(log(api, "ai.signal.dismissed")).toEqual([`Priya Nair: AI-01 Ticket triage model: SG-1: Test question from the training session; ${VIA}`]);
  expect(p.errors).toEqual([]); expect(api.failures).toEqual([]); await p.close();

  // the analyst who opens Issues reads the owner's notes on the issue's page and verifies the closure there
  const a = await as(browser, api, ana.cookie, "/ws/issues/R-61");
  const notes = a.page.getByTestId("issue-progress-notes");
  await expect(notes.getByText("Vendor patch downloaded; change window booked for Friday.")).toBeVisible({ timeout: 30_000 });
  await expect(notes.getByText(/^Priya Nair,/)).toBeVisible();
  expect(a.errors).toEqual([]); expect(api.failures).toEqual([]); await a.close();
});
