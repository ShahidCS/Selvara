import { expect, test } from "@playwright/test";
import { ApiServer, PW, settle } from "./apiServer";

/* SOD_MATRIX section 4 in the production screens (NEXT_PUBLIC_API_MODE=http), against the real server code over the in-memory stand-ins: an admin
   asks to restore a member who never added an authenticator, a second admin approves, and the member sets a password with the emailed link.
   tests/unit/passwordRecovery.test.ts covers the rules. Synthetic people and companies only. */
const NEW = "Harbour-violet-Kettle-93";
test("a password recovery is asked for, approved by a second admin and finished with the emailed link", async ({ browser, baseURL }) => {
  test.setTimeout(240_000);
  const api = new ApiServer(baseURL!); const outbox: { to: string; text: string }[] = [];
  api.d.mail = { provider: "resend", from: "Selvara <no-reply@mail.example.test>", send: async (m) => { outbox.push(m); } };
  const jordan = await api.member("jordan@northwind.example", "admin", "Jordan Reyes"); const casey = await api.member("casey@northwind.example", "admin", "Casey Moss");
  const sam = await api.auth.createUser("sam@northwind.example", "Willow-anchor-Stone-41", "Sam Lee"); await api.auth.confirmUser(sam); // no authenticator yet
  await api.store.insertProfile({ id: sam, email: "sam@northwind.example", person: "Sam Lee", status: "Active", requestedAt: Date.now() }); api.dir.addMember(api.company, sam, "employee");

  const asker = await browser.newContext(); const a = await asker.newPage(); await api.serve(a, jordan.cookie);
  await a.goto(`/ws/people/${sam}`); await settle(a);
  await a.getByRole("button", { name: "Recover password" }).click();
  const form = a.getByRole("dialog").filter({ hasText: "Identity checks" });
  for (const box of await form.getByRole("checkbox").all()) await box.check();
  await form.getByLabel("Ticket reference").fill("SEC-31"); await form.getByLabel("Reason details (at least 10 characters)").fill("Called back on the number on file");
  await form.getByRole("button", { name: "Request recovery" }).click();
  await expect(a.getByText("Password recovery requested for Sam Lee, awaiting approval")).toBeVisible();
  const sent = () => outbox.filter((m) => /#recover=/.test(m.text)); expect(sent()).toHaveLength(0);
  await asker.close();

  const second = await browser.newContext(); const c = await second.newPage(); await api.serve(c, casey.cookie);
  await c.goto("/ws/people"); await settle(c);
  await c.getByRole("button", { name: /^Approve/ }).first().click();
  const review = c.getByRole("dialog"); await expect(review.getByText("SEC-31").first()).toBeVisible(); await expect(review.getByText("Called back on the number on file")).toBeVisible();
  const reason = review.getByRole("textbox"); if (await reason.count()) await reason.first().fill("Read the request and the checks");
  await review.getByRole("button", { name: "Approve", exact: true }).click();
  const confirm = c.getByRole("dialog", { name: "Confirm it's you" }); // the approver confirms it is them, for this request
  await confirm.getByLabel("Password").fill(PW); await confirm.getByLabel("Authentication code").fill(await api.code("casey@northwind.example"));
  expect(sent()).toHaveLength(0); await confirm.getByRole("button", { name: "Confirm and approve" }).click();
  await expect.poll(() => sent().length).toBe(1); expect(sent()[0].to).toBe("sam@northwind.example");
  await second.close();

  const own = await browser.newContext(); const s = await own.newPage(); await api.serve(s, "");
  const hash = sent()[0].text.match(/#recover=[\w-]{43}/)![0];
  await s.goto(`/login${hash}`);
  await expect(s.getByRole("heading", { name: "Choose a new password" })).toBeVisible({ timeout: 60_000 }); expect(new URL(s.url()).hash).toBe("");
  await expect(s.getByLabel("Authentication or recovery code")).toHaveCount(0);
  await s.getByLabel("New password", { exact: true }).fill(NEW); await s.getByRole("button", { name: "Set password" }).click();
  await expect(s.getByRole("heading", { name: "New password set" })).toBeVisible();
  await s.goto("about:blank"); await s.goto(`/login${hash}`); await expect(s.getByRole("heading", { name: "Link not valid" })).toBeVisible({ timeout: 60_000 }); // once
  await own.close();
});
