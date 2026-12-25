import { expect, test } from "@playwright/test";
import { ApiServer, settle } from "./apiServer";

/* A table's column measurement must settle. The Audit log's Target text is capped by its own max-width, so it stays cut however wide its
   column is; the measurement then asked for 2px more on every pass until React stopped the page ("Maximum update depth exceeded"). An
   ordinary sign-in entry is long enough. Production screens over the real server code (apiServer.ts); synthetic people and company only. */
for (const width of [1440, 1920, 2100, 2200]) {
  test(`the Audit log opens and its columns settle at ${width}px`, async ({ browser, baseURL }) => {
    test.setTimeout(120_000);
    const api = new ApiServer(baseURL!); const jordan = await api.member("jordan@northwind.example", "admin", "Jordan Test"); await api.member("erin@northwind.example", "employee", "Erin Test");
    const at = Date.now();
    for (const target of ["Signed in with an authenticator code · Chrome on Windows", "Signed out", "Signed in with an authenticator code · Safari on an unknown system"])
      await api.store.audit({ at, actor: "Erin Test", action: "auth.signed_in", target, cat: "Access", space: "ws", ip: "198.51.100.7", tenantId: api.company });
    const ctx = await browser.newContext({ viewport: { width, height: 900 } }); const page = await ctx.newPage(); const errors: string[] = [];
    page.on("pageerror", (e) => errors.push(e.message));
    page.on("console", (m) => { if (m.type() === "error" && /Maximum update depth/.test(m.text())) errors.push(m.text().slice(0, 200)); });
    await api.serve(page, jordan.cookie); await page.goto("/ws/auditlog"); await settle(page);
    const table = page.getByRole("table").first();
    await expect(table.getByText("Signed in with an authenticator code · Chrome on Windows").first()).toBeVisible({ timeout: 60_000 });
    const widths = () => table.locator("thead th").evaluateAll((ths) => ths.map((t) => Math.round(t.getBoundingClientRect().width)));
    const first = await widths(); await page.waitForTimeout(300); expect(await widths()).toEqual(first);
    expect(errors).toEqual([]); await ctx.close();
  });
}
