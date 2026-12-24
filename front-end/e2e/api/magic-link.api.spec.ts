import { expect, test, type Page } from "@playwright/test";
import { withSetting } from "@/lib/governance";
import type { MailMessage } from "@/server/mail";
import { enterEmail } from "../helpers";
import { ApiServer } from "./apiServer";

/* CONTROLS AUTH-30 and AUTH-31 in the production screens (NEXT_PUBLIC_API_MODE=http), against the real server code over the in-memory
   stand-ins (apiServer.ts): a sign-in link replaces the password and the second step still follows; the invitation page shows who invited
   the person, never the invited address. tests/unit/magicLink.test.ts covers every rule. Synthetic people and company only. */
function mailOn(api: ApiServer): MailMessage[] {
  const outbox: MailMessage[] = [];
  api.d.mail = { provider: "resend", from: "Selvara <no-reply@mail.example.test>", send: async (m) => { outbox.push(m); } };
  return outbox;
}
async function fresh(browser: import("@playwright/test").Browser, api: ApiServer): Promise<{ page: Page; close: () => Promise<void> }> {
  const ctx = await browser.newContext(); const page = await ctx.newPage(); await api.serve(page, "");
  return { page, close: () => ctx.close() };
}

test("a sign-in link replaces the password, the second step still follows, and the link works once", async ({ browser, baseURL }) => {
  test.setTimeout(240_000);
  const api = new ApiServer(baseURL!); const outbox = mailOn(api); await api.member("erin@northwind.example", "employee", "Erin Test");
  const cur = (await api.dir.governanceOf(api.company)).company;
  await api.dir.setGovernance(api.company, "", withSetting(cur, "auth.magicLink", "on", { by: "test", byId: "" }, Date.now()), Date.now(), { at: Date.now(), actor: "test", action: "governance.set", target: "auth.magicLink", cat: "Access", space: "ws", ip: "test", tenantId: api.company });

  const a = await fresh(browser, api);
  await a.page.goto("/login");
  await expect(a.page.getByLabel("Work email")).toBeVisible({ timeout: 60_000 });
  await enterEmail(a.page, "erin@northwind.example");
  await a.page.getByRole("button", { name: "Email me a sign-in link" }).click();
  await expect(a.page.getByRole("heading", { name: "Check your email" })).toBeVisible({ timeout: 30_000 });
  const token = outbox.at(-1)!.text.match(/#magic=([A-Za-z0-9_-]{43})/)![1];
  expect(await a.page.content()).not.toContain(token); // the link goes only by email
  // the link: its token leaves the address at once, and nothing is sent until the person presses Continue
  await a.page.goto(`/login#magic=${token}`); await a.page.reload();
  await expect(a.page.getByRole("heading", { name: "Finish signing in" })).toBeVisible({ timeout: 60_000 });
  expect(new URL(a.page.url()).hash).toBe("");
  expect(api.store.auditLog.some((x) => x.action === "auth.magic_link.opened")).toBe(false);
  await a.page.getByRole("button", { name: "Continue", exact: true }).click();
  await expect(a.page.getByRole("heading", { name: "Two-step verification" })).toBeVisible({ timeout: 30_000 });
  await a.page.getByLabel("Authentication code").fill(await api.code("erin@northwind.example"));
  await a.page.getByRole("button", { name: "Verify" }).click();
  await expect.poll(() => new URL(a.page.url()).pathname, { timeout: 60_000 }).toMatch(/^\/ws\//);
  expect(api.store.auditLog.filter((x) => x.action === "auth.signed_in").at(-1)?.target).toMatch(/emailed sign-in link and an authenticator code/);
  await a.close();

  // a second use of the same link is refused
  const b = await fresh(browser, api);
  await b.page.goto(`/login#magic=${token}`);
  await expect(b.page.getByRole("heading", { name: "Finish signing in" })).toBeVisible({ timeout: 60_000 });
  await b.page.getByRole("button", { name: "Continue", exact: true }).click();
  await expect(b.page.getByRole("alert").filter({ hasText: "This sign-in link is not valid or has expired." })).toBeVisible({ timeout: 30_000 });
  await b.close();
});

test("the invitation page shows who invited the person and to which company, never the invited address", async ({ browser, baseURL }) => {
  test.setTimeout(240_000);
  const api = new ApiServer(baseURL!); const outbox = mailOn(api); const jordan = await api.member("jordan@northwind.example", "admin", "Jordan Test");
  const res = await api.call("POST", "team/invitations", { email: "rae.fox@northwind.example", role: "analyst" }, jordan.cookie); expect(res.status).toBeLessThan(300);
  const token = [...outbox].reverse().find((m) => m.to === "rae.fox@northwind.example")!.text.match(/#invite=([A-Za-z0-9_-]{43})/)![1];

  const a = await fresh(browser, api);
  await a.page.goto(`/login#invite=${token}`);
  await expect(a.page.getByText("Jordan Test invited you to Northwind Payments")).toBeVisible({ timeout: 60_000 });
  await expect(a.page.getByText(/Role: Risk Analyst\./)).toBeVisible();
  await expect(a.page.getByRole("button", { name: "Join Northwind Payments" })).toBeVisible();
  await expect(a.page.getByRole("heading", { name: "What happens next" })).toBeVisible();
  expect(await a.page.content()).not.toContain("rae.fox"); expect(new URL(a.page.url()).hash).toBe("");
  await a.close();

  const b = await fresh(browser, api);
  await b.page.goto(`/login#invite=${"B".repeat(43)}`);
  await expect(b.page.getByRole("heading", { name: "Invitation not valid" })).toBeVisible({ timeout: 60_000 });
  await expect(b.page.getByLabel("Full name")).toHaveCount(0);
  await b.close();
});
