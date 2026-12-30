import { expect, test } from "@playwright/test";
import { ApiServer, PW, settle } from "./apiServer";

/* CONTROLS AUTH-31 in the production screens (NEXT_PUBLIC_API_MODE=http), against the real server code over the in-memory stand-ins: a signed-in
   person who opens an invitation to another company sees it, may stay signed in, and accepts it after signing out.
   tests/unit/inviteExisting.test.ts covers the rules. Synthetic people and companies only. */
test("a signed-in person sees an invitation to another company, and joins it after signing out", async ({ browser, baseURL }) => {
  test.setTimeout(240_000);
  const api = new ApiServer(baseURL!); const outbox: { to: string; text: string }[] = [];
  api.d.mail = { provider: "resend", from: "Selvara <no-reply@mail.example.test>", send: async (m) => { outbox.push(m); } };
  const contoso = api.dir.addCompany("contoso", "Contoso Test"); const robin = await api.member("robin@contoso.example", "employee", "Robin Vale");
  const m = api.dir.memberships.find((x) => x.userId === robin.id)!; m.tenantId = contoso; m.role = "admin"; // the only admin of the other company
  const dana = await api.member("dana@northwind.example", "employee", "Dana Reyes");
  await api.dir.createInvitation(contoso, robin.id, { email: "dana@northwind.example", role: "auditor", tokenHash: Buffer.from(await crypto.subtle.digest("SHA-256", new TextEncoder().encode("C".repeat(43)))).toString("hex") }, Date.now(),
    { at: Date.now(), actor: "Robin Vale", action: "member.invited", target: "test", cat: "Access", space: "ws", ip: "test", tenantId: contoso });
  const ctx = await browser.newContext(); const page = await ctx.newPage(); await api.serve(page, dana.cookie);
  await page.goto("/login"); await settle(page);
  await page.goto("about:blank"); await page.goto(`/login#invite=${"C".repeat(43)}`);
  await expect(page.getByText("Robin Vale invited you to Contoso Test")).toBeVisible({ timeout: 60_000 });
  await expect(page.getByText("You are signed in as Dana Reyes")).toBeVisible(); expect(new URL(page.url()).hash).toBe("");
  await page.getByRole("button", { name: "Stay signed in" }).click(); await settle(page); // nothing was accepted
  expect(await api.dir.membership(contoso, dana.id)).toBeNull();
  await page.goto("about:blank"); await page.goto(`/login#invite=${"C".repeat(43)}`);
  await page.getByRole("button", { name: "Sign out and accept" }).click();
  await page.getByLabel("Full name").fill("Dana Reyes"); await page.getByLabel("Work email").fill("dana@northwind.example"); await page.getByLabel("Password", { exact: true }).fill(PW);
  await page.getByRole("button", { name: "Join Contoso Test" }).click();
  await expect(page.getByRole("heading", { name: "Now sign in" })).toBeVisible({ timeout: 30_000 });
  expect((await api.dir.membership(contoso, dana.id))?.status).toBe("Active");
  await ctx.close();
});
