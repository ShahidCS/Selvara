import { expect, test, type Browser, type ConsoleMessage } from "@playwright/test";
import { ApiServer, settle } from "./apiServer";

/* Owner decision of 2026-12-06, item 10, in the production screens (NEXT_PUBLIC_API_MODE=http) against the real server code over the in-memory
   stand-ins (apiServer.ts): a questionnaire is sent only when every question is answered or marked N/A with a note, and a mandatory question
   needs a real answer. Submit for review stays visible but disabled with the reason, What's missing links to each question, then the
   questions are answered and it is sent. Synthetic people and company only. */
const DEV_ONLY = /_clientMiddlewareManifest/;
const push = (page: import("@playwright/test").Page, to: string) => page.evaluate((p) => (window as unknown as { next: { router: { push: (u: string) => Promise<boolean> } } }).next.router.push(p), to);

async function as(browser: Browser, api: ApiServer, cookie: string, to: string) {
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
const ok = async (api: ApiServer, method: string, path: string, body: Record<string, unknown>, cookie: string) => {
  const r = await api.call(method, path, body, cookie); expect(r.status, JSON.stringify(r.body)).toBeLessThan(300); return r.body as Record<string, unknown>;
};

test("item 10: Submit for review is disabled with the reason, What's missing links to each question, then the answers are completed and it is sent", async ({ browser, baseURL }) => {
  test.setTimeout(240_000);
  const api = new ApiServer(baseURL!);
  const casey = await api.member("casey@northwind.example", "admin", "Casey Morgan");
  const owen = await api.member("owen@northwind.example", "owner", "Owen Hart");
  const priya = await api.member("priya@northwind.example", "employee", "Priya Nair");
  const lib = (await ok(api, "POST", "ws/answer-library", { q: "Do you encrypt data at rest?", a: "Yes, AES-256 with managed keys." }, owen.cookie)).id as string;
  await ok(api, "POST", `ws/answer-library/${lib}/verify`, {}, casey.cookie); // BP-036: only a verified library answer counts
  const qid = (await ok(api, "POST", "ws/questionnaires", { name: "Globex, CAIQ", total: 3, questions: ["Do you encrypt data at rest?", "Do you run a bug bounty?", "Where are your data centres?"] }, priya.cookie)).qid as string;
  await ok(api, "POST", `ws/questionnaires/${qid}/advance`, {}, priya.cookie); // Q1 from the library; Q2 and Q3 have no answer
  await ok(api, "POST", `ws/questionnaires/${qid}/answers/2`, { na: true }, priya.cookie); // N/A, no note yet

  const p = await as(browser, api, priya.cookie, `/ws/questionnaires/${qid}`);
  const page = p.page;
  // the button stays visible, disabled, and says why
  const submit = page.getByRole("button", { name: "Submit for review" });
  await expect(submit).toBeVisible({ timeout: 60_000 });
  await expect(submit).toBeDisabled();
  await expect(page.getByText("2 questions still need an answer: 1 unanswered, 1 marked N/A without a note.")).toBeVisible();
  await expect(submit).toHaveAccessibleDescription(/Submit for review is not available yet\.\s+2 questions still need an answer: 1 unanswered, 1 marked N\/A without a note\./);
  // progress in three numbers
  const progress = page.getByRole("group", { name: "Progress" });
  await expect(progress.getByText("Answered", { exact: true })).toBeVisible();
  await expect(progress.getByText("N/A with a note", { exact: true })).toBeVisible();
  await expect(progress.getByText("Missing", { exact: true })).toBeVisible();
  // What's missing: each question, with the reason in words, a link to it
  await expect(page.getByRole("heading", { name: "What's missing" })).toBeVisible();
  const missing = page.getByRole("list", { name: "Questions that still need an answer" });
  await expect(missing.getByRole("listitem")).toHaveCount(2);
  await expect(missing.getByRole("listitem").filter({ hasText: "Do you run a bug bounty?" }).getByText("N/A needs a note")).toBeVisible();
  await expect(missing.getByRole("listitem").filter({ hasText: "Where are your data centres?" }).getByText("No answer yet")).toBeVisible();
  await missing.getByRole("button", { name: /Where are your data centres\?/ }).click();
  await expect(page.locator("#qa-q3")).toBeFocused();

  // Priya marks Q3 mandatory: it carries the marker (icon and word), and N/A is refused for it
  await page.getByRole("button", { name: "Mark question 3 mandatory" }).click();
  await expect(page.getByText("Question 3 is mandatory: it needs a real answer")).toBeVisible({ timeout: 30_000 });
  await expect(page.locator("#qa-q3").getByText("Mandatory", { exact: true })).toBeVisible();
  expect(log(api, "questionnaire.mandatory.marked")).toEqual(['Priya Nair: Globex, CAIQ Q3: "Where are your data centres?" marked mandatory by Priya Nair']);
  await page.getByRole("button", { name: "Edit the answer to question 3" }).click();
  let dlg = page.getByRole("dialog", { name: "Answer to question 3" });
  await dlg.getByRole("radio", { name: "Not applicable (N/A)" }).click();
  await expect(dlg.getByText("Question 3 is mandatory, so it needs a real answer. N/A is not enough.")).toBeVisible();
  await expect(dlg.getByRole("button", { name: "Save answer" })).toBeDisabled();
  await dlg.getByRole("radio", { name: "Write the answer" }).click();
  await dlg.getByLabel("Answer", { exact: true }).fill("Two regions of our cloud provider, both in the EU.");
  await dlg.getByRole("button", { name: "Save answer" }).click();
  await expect(page.getByText("Answer saved")).toBeVisible({ timeout: 30_000 });
  await expect(page.getByText("1 question still needs an answer: 1 marked N/A without a note.")).toBeVisible({ timeout: 30_000 });

  // the N/A gets its note from the What's missing link
  await page.getByRole("list", { name: "Questions that still need an answer" }).getByRole("button", { name: /Do you run a bug bounty\?/ }).click();
  await expect(page.locator("#qa-q2")).toBeFocused();
  await page.getByRole("button", { name: "Edit the answer to question 2" }).click();
  dlg = page.getByRole("dialog", { name: "Answer to question 2" });
  await expect(dlg.getByRole("radio", { name: "Not applicable (N/A)" })).toHaveAttribute("aria-checked", "true");
  await dlg.getByLabel("Why it does not apply").fill("We run a coordinated disclosure policy instead of a paid programme.");
  await dlg.getByRole("button", { name: "Save answer" }).click();
  await expect(page.getByText("Marked N/A with your note")).toBeVisible({ timeout: 30_000 });

  // complete: nothing missing, the button works
  await expect(page.getByRole("heading", { name: "What's missing" })).toHaveCount(0, { timeout: 30_000 });
  await expect(submit).toBeEnabled();
  await submit.click();
  await expect(page.getByText("Submitted for review; a different admin or owner must approve sending it")).toBeVisible({ timeout: 30_000 });
  expect(log(api, "questionnaire.send_requested")).toHaveLength(1);
  // a different admin approves: sent
  const ap = ((await api.call("GET", "ws/data/questionnaires", {}, casey.cookie)).body as { approvals: { id: string; kind: string }[] }).approvals.find((a) => a.kind === "q.send")!;
  await ok(api, "POST", `ws/four-eyes/${ap.id}/approve`, { reason: "Read every answer and its note" }, casey.cookie);
  const q = ((await api.call("GET", "ws/data/questionnaires", {}, casey.cookie)).body as { questionnaires: { qid: string; status: string; prog: string }[] }).questionnaires.find((x) => x.qid === qid)!;
  expect(q).toMatchObject({ status: "Complete", prog: "3 / 3" });
  expect(log(api, "questionnaire.completed")[0]).toMatch(/: Globex, CAIQ \(sent externally; 3 answers \(1 N\/A with a note\), content [0-9a-f]{12}; author Priya Nair; reviewed by Casey Morgan\)$/);
  expect(p.errors).toEqual([]);
  await p.close();
});
