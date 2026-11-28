import { test, expect } from "@playwright/test";
import { gotoModule, openAs } from "./helpers";

/* Small fixes after the second UI review (v0.4.3): regressions that came back (B2-3, D2-42), the Trust Center preview address (D2-23) and kit
   tables on phones (F-32). Measured in the browser, synthetic demo personas only. */

test("B2-3: the Overview panels show all their content, with no inner scroll box", async ({ browser }, ti) => {
  for (const vp of [{ width: 1280, height: 900 }, { width: 390, height: 844 }]) {
    const s = await openAs(browser, ti, "admin", vp);
    await gotoModule(s.page, "/ws/overview");
    const grid = s.page.locator('[data-tour="overview-panels"]');
    await expect(grid).toBeVisible();
    const hidden = await grid.evaluate((g) => [...g.querySelectorAll(":scope > .card > .c-body")].map((b) => b.scrollHeight - b.clientHeight).filter((d) => d > 1));
    expect(hidden, `${vp.width}px: card bodies that hide content`).toEqual([]);
    // "Audits in motion" sits inside the Needs attention card, not below its fold
    const inside = await s.page.locator('[data-tour="overview-attention"]').evaluate((card) => {
      const t = [...card.querySelectorAll(".sectitle")].find((e) => e.textContent === "Audits in motion"); if (!t) return false;
      const c = card.getBoundingClientRect(), r = t.getBoundingClientRect(); return r.top >= c.top && r.bottom <= c.bottom;
    });
    expect(inside).toBe(true);
    expect(s.errors).toEqual([]);
    await s.close();
  }
});

test("D2-42: Team › Members has no empty band when nothing is pending", async ({ browser }, ti) => {
  let emptySeen = 0;
  for (const role of ["admin", "owner"]) {
    const s = await openAs(browser, ti, role);
    await gotoModule(s.page, "/ws/team");
    const box = s.page.locator('[data-tour="team-approvals"]');
    if (!(await box.count())) { await s.close(); continue; }
    const m = await box.evaluate((el) => ({ kids: el.childElementCount, display: getComputedStyle(el).display, h: el.getBoundingClientRect().height }));
    if (m.kids === 0) { emptySeen++; expect(m, role).toEqual({ kids: 0, display: "none", h: 0 }); }
    else expect(m.display, role).toBe("flex"); // with something pending it still lays out as a column
    await s.close();
  }
  expect(emptySeen, "at least one role sees the empty state").toBeGreaterThan(0);
});

test("D2-23: the Trust Center preview has its own address; Back and re-entering return to the admin view", async ({ browser }, ti) => {
  const s = await openAs(browser, ti, "admin"); const p = s.page;
  await gotoModule(p, "/ws/trust");
  await p.getByRole("button", { name: "Preview public page" }).click();
  await expect(p).toHaveURL(/\/ws\/trust\/preview$/);
  const banner = p.getByRole("status").filter({ hasText: "You are previewing what customers see." });
  await expect(banner).toBeVisible();
  await p.goBack();
  await expect(p).toHaveURL(/\/ws\/trust$/);
  await expect(p.getByRole("button", { name: "Preview public page" })).toBeVisible();
  // leaving and coming back opens the admin view, not the preview
  await p.getByRole("button", { name: "Preview public page" }).click();
  await expect(p).toHaveURL(/\/ws\/trust\/preview$/);
  await gotoModule(p, "/ws/overview");
  await gotoModule(p, "/ws/trust");
  await expect(p.getByRole("button", { name: "Preview public page" })).toBeVisible();
  await expect(banner).toHaveCount(0);
  expect(s.errors).toEqual([]);
  await s.close();
});

test("F-32: on a phone, the Actions column of a kit table stays in view (MFA: Approve, Reject, Reset MFA)", async ({ browser }, ti) => {
  const s = await openAs(browser, ti, "super", { width: 390, height: 844 }); const p = s.page;
  await gotoModule(p, "/admin/mfa");
  const btns = p.locator("main .tbl-wrap .tbl td:last-child button:visible");
  await expect(btns.first()).toBeVisible();
  const out = await btns.evaluateAll((els) => els.map((b) => {
    const wrap = b.closest(".tbl-wrap")!.getBoundingClientRect(); const r = b.getBoundingClientRect();
    return { name: (b.getAttribute("aria-label") || b.textContent || "").trim(), inView: r.left >= wrap.left - 1 && r.right <= wrap.right + 1 };
  }).filter((x) => !x.inView));
  expect(out, "buttons outside the visible part of their table").toEqual([]);
  expect(s.errors).toEqual([]);
  await s.close();
});
