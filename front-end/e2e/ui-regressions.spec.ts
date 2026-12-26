import { test, expect, type Page } from "@playwright/test";
import { DEMO_PASS, demoEmail, gotoModule, openAs, enterEmail } from "./helpers";

/* Geometry checks that keep four fixed UI faults from coming back (measured in the browser, so they do not depend on screenshots that change
   with the platform's fonts). Synthetic demo personas only. */

test("demo code notice: heading, statement, centred monospace code and closing line, one line apart; the code stays selectable", async ({ browser }, ti) => {
  for (const [w, h] of [[1280, 900], [390, 844]]) {
    const ctx = await browser.newContext({ baseURL: ti.project.use.baseURL, viewport: { width: w, height: h } });
    const p = await ctx.newPage();
    await p.goto("/login");
    await enterEmail(p, demoEmail("Casey Morgan"));
    await p.getByLabel("Password", { exact: true }).fill(DEMO_PASS);
    await p.getByRole("button", { name: "Sign in", exact: true }).click();
    const box = p.getByTestId("demo-code-notice");
    await expect(box).toBeVisible();
    await expect(box.locator(".demo-code-h")).toHaveText("Demo account.");
    const m = await box.evaluate((el) => {
      const body = el.querySelector(".demo-code-body")!; const [st, code, tail] = [...body.children] as HTMLElement[];
      const r = (e: Element) => e.getBoundingClientRect(); const b = r(el); const c = r(code); const fs = parseFloat(getComputedStyle(body).fontSize);
      const sel = getSelection()!; const rg = document.createRange(); rg.selectNodeContents(code); sel.removeAllRanges(); sel.addRange(rg);
      return { st: st.textContent, code: code.textContent, tail: tail.textContent, centre: Math.abs((c.left + c.right) / 2 - (b.left + b.right) / 2),
        gap1: r(code).top - r(st).bottom, gap2: r(tail).top - r(code).bottom, fs, mono: /mono/i.test(getComputedStyle(code).fontFamily),
        tabular: getComputedStyle(code).fontVariantNumeric.includes("tabular-nums"), bigger: parseFloat(getComputedStyle(code).fontSize) > fs,
        justify: getComputedStyle(tail).textAlign, selected: sel.toString(), brs: el.querySelectorAll("br").length };
    });
    expect(m.st).toBe("Demo accounts have no authenticator, so the code is shown here:");
    expect(m.code).toMatch(/^\d{6}$/); expect(m.selected).toBe(m.code);
    expect(m.tail).toBe("Real accounts use an authenticator app.");
    expect(m.centre).toBeLessThan(1.5);
    for (const g of [m.gap1, m.gap2]) { expect(g).toBeGreaterThanOrEqual(m.fs * 0.9); expect(g).toBeLessThanOrEqual(m.fs * 1.5); }
    expect([m.mono, m.tabular, m.bigger, m.justify, m.brs]).toEqual([true, true, true, "justify", 0]);
    // the demonstration build says so under the card
    await expect(p.getByText("Demonstration build. Accounts and data are synthetic and nothing is sent to a server.")).toBeVisible();
    await ctx.close();
  }
});

/** Every option of an open listbox lies inside the list's padding box, and the list is not a pill. */
async function listboxIsBox(p: Page) {
  return p.locator(".lb-list").evaluate((l) => {
    const lr = l.getBoundingClientRect(); const cs = getComputedStyle(l); const rad = parseFloat(cs.borderTopLeftRadius);
    const opts = [...l.querySelectorAll('[role="option"]')] as HTMLElement[];
    l.scrollTop = 0; const first = opts[0].getBoundingClientRect(); l.scrollTop = l.scrollHeight; const last = opts.at(-1)!.getBoundingClientRect();
    // a corner of radius r cuts into a row whose corner is closer than r to the list's corner: the row must start beyond the curve
    const inset = (o: DOMRect) => Math.min(o.left - lr.left, lr.right - o.right);
    return { rad, optRad: parseFloat(getComputedStyle(opts[0]).borderTopLeftRadius), inset: Math.min(inset(first), inset(last)),
      firstTop: first.top - lr.top, lastBottom: lr.bottom - last.bottom, n: opts.length, firstText: opts[0].textContent, btnRad: parseFloat(getComputedStyle(document.querySelector(".btn")!).borderTopLeftRadius) };
  });
}

test("menus are boxes, not pills: small fixed radius, first and last options unclipped; buttons keep the pill; keyboard unchanged", async ({ browser }, ti) => {
  for (const theme of ["light", "dark"] as const) for (const vp of [{ width: 1280, height: 900 }, { width: 390, height: 844 }]) {
    const s = await openAs(browser, ti, "admin", vp);
    await s.page.emulateMedia({ colorScheme: theme });
    await gotoModule(s.page, "/ws/team");
    await s.page.getByRole("row", { name: /Active/ }).getByRole("button", { name: /^More actions for / }).first().click(); await s.page.getByRole("menuitem", { name: /^Change role of / }).click();
    const dlg = s.page.getByRole("dialog");
    await dlg.getByRole("button", { name: /^New role: / }).click();
    await expect(dlg.getByRole("listbox", { name: "New role" })).toBeVisible();
    const m = await listboxIsBox(s.page);
    expect(m.rad).toBeGreaterThanOrEqual(6); expect(m.rad).toBeLessThanOrEqual(12);
    expect(m.optRad).toBeLessThan(m.rad);
    expect(m.inset).toBeGreaterThanOrEqual(0); expect(m.firstTop).toBeGreaterThanOrEqual(0); expect(m.lastBottom).toBeGreaterThanOrEqual(0);
    expect(m.firstText).toBe("Company Admin"); expect(m.n).toBe(7); // the six company roles and the Billing admin (owner decision 2026-12-06)
    expect(m.btnRad).toBeGreaterThan(100); // pill stays on buttons
    await s.page.keyboard.press("ArrowDown"); await s.page.keyboard.press("Escape");
    await expect(dlg.getByRole("listbox")).toBeHidden(); await expect(dlg).toBeVisible();
    await s.close();
  }
});

test("KPI values are never clipped: 0, 8, 9, 11, 121, 100%, 27% and the empty dash", async ({ browser }, ti) => {
  for (const vp of [{ width: 1280, height: 900 }, { width: 390, height: 844 }]) {
    const s = await openAs(browser, ti, "admin", vp);
    await gotoModule(s.page, "/ws/overview");
    const v = s.page.locator(".kpi-strip .kpi-v").first(); await expect(v).toBeVisible();
    const out = await v.evaluate((el) => {
      const cs = getComputedStyle(el); const fs = parseFloat(cs.fontSize); const res: { t: string; over: boolean }[] = [];
      for (const t of ["0", "8", "9", "11", "121", "100%", "27%", "—"]) { el.textContent = t; res.push({ t, over: el.scrollWidth > el.clientWidth }); }
      return { res, ls: parseFloat(cs.letterSpacing) / fs, pad: parseFloat(cs.paddingInlineEnd), tab: cs.fontVariantNumeric };
    });
    expect(out.res.filter((x) => x.over)).toEqual([]);
    expect(out.ls).toBeGreaterThanOrEqual(-0.011); // tracking no tighter than -0.01em
    expect(out.pad).toBeGreaterThan(0);            // room for the display font's overhang inside the clip box
    expect(out.tab).toContain("tabular-nums");
    await s.close();
  }
});

test("Overview date line: weekday, DD Month YYYY · Overall Security Posture, the month once", async ({ browser }, ti) => {
  const s = await openAs(browser, ti, "admin");
  await gotoModule(s.page, "/ws/overview");
  const line = (await s.page.locator(".page-eyebrow").first().textContent()) ?? "";
  expect(line).toMatch(/^(Monday|Tuesday|Wednesday|Thursday|Friday|Saturday|Sunday), \d{2} [A-Z][a-z]+ \d{4} · Overall Security Posture$/);
  const month = line.split(" ")[2]; expect(line.split(month).length - 1).toBe(1);
  await s.close();
});

/* ---------- Second UI review (docs/architecture/UI_REVIEW_2.md), A10: one geometry check per earlier fix, so it cannot come back unnoticed ---------- */

/** Status chips whole and inside their cell, row actions inside the visible table area, KPI labels not squeezed or cut. */
async function geometry(p: Page) {
  return p.evaluate(() => {
    const out = { chips: [] as string[], acts: [] as string[], kpi: [] as string[] };
    document.querySelectorAll(".tbl.dt-fixed").forEach((t) => {
      const wrap = t.closest(".tbl-wrap")!.getBoundingClientRect();
      t.querySelectorAll("td .chip").forEach((c) => { const td = c.closest("td")!.getBoundingClientRect(); const r = c.getBoundingClientRect(); if (c.scrollWidth > c.clientWidth + 1 || r.right > td.right + 1) out.chips.push(c.textContent!.trim()); });
      t.querySelectorAll("td[data-k='act'] .dt-c-act > *").forEach((b) => { const r = b.getBoundingClientRect(); if (r.right > wrap.right + 1) out.acts.push(b.getAttribute("aria-label") || b.textContent!); });
    });
    document.querySelectorAll(".kpi-head .eyebrow").forEach((e) => { if (e.scrollWidth > e.clientWidth + 1 || e.getBoundingClientRect().width < 24) out.kpi.push(e.textContent!.trim()); });
    return out;
  });
}
const REGISTERS: [string, string][] = [
  ["admin", "/ws/controls"], ["admin", "/ws/frameworks"], ["admin", "/ws/issues"], ["admin", "/ws/vendors"], ["admin", "/ws/ai"], ["admin", "/ws/people"], ["admin", "/ws/access"],
  ["admin", "/ws/team"], ["admin", "/ws/integrations"], ["admin", "/ws/api"], ["admin", "/ws/auditlog"], ["admin", "/ws/billingws"],
  ["super", "/admin/customers"], ["super", "/admin/billing"], ["super", "/admin/rates"], ["super", "/admin/adminlog"],
];
for (const [role, path] of REGISTERS) {
  test(`A3/A2 at 1280: ${path} shows status chips and row actions whole, KPI labels unsqueezed (B2-35, D2-1, E2-27/F-18)`, async ({ browser }, ti) => {
    const s = await openAs(browser, ti, role);
    await gotoModule(s.page, path); await s.page.waitForTimeout(400);
    expect(await geometry(s.page)).toEqual({ chips: [], acts: [], kpi: [] });
    await s.close();
  });
}
test("A2: KPI labels are readable at 390px (the badge moves under the label instead of cutting it)", async ({ browser }, ti) => {
  for (const [role, path] of [["admin", "/ws/overview"], ["admin", "/ws/controls"], ["admin", "/ws/issues"], ["super", "/admin/rates"], ["super", "/admin/adminlog"]] as const) {
    const s = await openAs(browser, ti, role, { width: 390, height: 844 });
    await gotoModule(s.page, path); await s.page.waitForTimeout(300);
    expect((await geometry(s.page)).kpi, path).toEqual([]);
    await s.close();
  }
});
test("A3 (C-41, C2-37): the risk register is the shared table; rows keep table semantics and Status is in view at 1280", async ({ browser }, ti) => {
  const s = await openAs(browser, ti, "admin");
  await gotoModule(s.page, "/ws/risk"); await s.page.getByRole("tab", { name: /Register/ }).first().click();
  const t = s.page.getByRole("table", { name: "Risk register" });
  await expect(t).toBeVisible();
  expect(await t.locator("tbody tr[role]").count()).toBe(0);
  expect(await geometry(s.page)).toEqual({ chips: [], acts: [], kpi: [] });
  const fits = await t.evaluate((el) => el.getBoundingClientRect().width <= el.closest(".tbl-wrap")!.clientWidth + 1);
  expect(fits).toBe(true);
  await s.close();
});
test("A4 (C2-34, C-40): Add risk offers every likelihood and impact score, and saves the scores chosen", async ({ browser }, ti) => {
  const s = await openAs(browser, ti, "admin"); const p = s.page;
  await gotoModule(p, "/ws/risk"); await p.getByRole("tab", { name: /Register/ }).first().click();
  await p.getByRole("button", { name: /^Add risk/ }).first().click();
  const dlg = p.getByRole("dialog");
  await dlg.locator("#rk-title").fill("Synthetic test risk for scores");
  const pick = async (id: string, option: string) => { await dlg.locator(`#${id}`).click(); const lb = dlg.getByRole("listbox"); await expect(lb.getByRole("option")).toHaveCount(5); await lb.getByRole("option", { name: option }).click(); };
  await pick("rk-l", "5 · Almost certain");
  await pick("rk-i", "4 · Major");
  await dlg.getByRole("button", { name: "Add as draft" }).click();
  await expect(p.getByText(/added as draft/)).toBeVisible();
  await expect(p.getByRole("table", { name: "Risk register" }).getByText("Synthetic test risk for scores")).toBeVisible();
  await s.close();
});
/** Opens a risk's details from the register. */
async function openRisk(p: Page, id: string) {
  await gotoModule(p, "/ws/risk"); await p.getByRole("tab", { name: /Register/ }).first().click();
  await p.getByRole("table", { name: "Risk register" }).locator("tbody tr", { hasText: id }).first().click();
  await expect(p.locator(`#${id}-l`)).toBeVisible();
}
test("A6 (C2-35, owner decision): risk scores change only on Save, Save says it makes you the last editor, and Undo restores them", async ({ browser }, ti) => {
  const s = await openAs(browser, ti, "admin"); const p = s.page;
  await openRisk(p, "RK-02");
  const bar = p.getByRole("group", { name: "Unsaved score changes" });
  // a stray change (an arrow key on a focused select) only changes the draft: nothing is saved, and Discard puts it back
  await p.locator("#RK-02-l").focus(); await p.keyboard.press("ArrowDown");
  await expect(bar).toBeVisible();
  await bar.getByRole("button", { name: "Discard changes" }).click();
  await expect(bar).toHaveCount(0); await expect(p.locator("#RK-02-l")).toHaveValue("3");
  // the draft says what changes and the segregation-of-duties effect; the field shows the saved value
  await p.locator("#RK-02-l").selectOption("5");
  await expect(bar).toContainText("Inherent: High (12) → Extreme (20)");
  await expect(bar).toContainText("Saving makes you this risk's last editor, so a different person must then approve it, record its acceptance and close it.");
  await expect(p.getByText("Saved: 3")).toBeVisible();
  await bar.getByRole("button", { name: "Save scores" }).click();
  const toast = p.locator("#toast");
  await expect(toast).toContainText("Scores saved for RK-02. You are now its last editor.");
  await expect(bar).toHaveCount(0); await expect(p.locator("#RK-02-l")).toHaveValue("5");
  await toast.getByRole("button", { name: "Undo" }).click();
  await expect(toast).toContainText("Score change undone for RK-02");
  await expect(p.locator("#RK-02-l")).toHaveValue("3");
  expect(s.errors).toEqual([]);
  await s.close();
});
test("A6: a score change that would withdraw an acceptance is confirmed first, says so, and offers no Undo", async ({ browser }, ti) => {
  const s = await openAs(browser, ti, "admin"); const p = s.page;
  await openRisk(p, "RK-11"); // accepted at a Medium residual
  await p.locator("#RK-11-rl").selectOption("5"); await p.locator("#RK-11-ri").selectOption("5");
  const bar = p.getByRole("group", { name: "Unsaved score changes" });
  await expect(bar).toContainText("Saving withdraws the acceptance: the residual rose to Extreme (25), above the accepted band.");
  await bar.getByRole("button", { name: "Save scores" }).click();
  const dlg = p.getByRole("dialog", { name: "Save scores and withdraw the acceptance?" });
  await expect(dlg).toContainText("This cannot be undone.");
  await expect(dlg.getByRole("button", { name: "Cancel" })).toBeFocused(); // Enter does not withdraw by accident
  await dlg.getByRole("button", { name: "Cancel" }).click();
  await expect(bar).toBeVisible(); // still a draft: nothing was saved
  await bar.getByRole("button", { name: "Save scores" }).click();
  await p.getByRole("dialog").getByRole("button", { name: "Save and withdraw acceptance" }).click();
  await expect(p.locator("#toast")).toContainText("Scores saved for RK-11. The acceptance was withdrawn and the risk is Open again.");
  await expect(p.locator("#toast").getByRole("button", { name: "Undo" })).toHaveCount(0);
  expect(s.errors).toEqual([]);
  await s.close();
});
test("B3 (B2-14): Acknowledge in My tasks opens the policy text first, as My Work › Policies does", async ({ browser }, ti) => {
  const s = await openAs(browser, ti, "employee"); const p = s.page;
  await gotoModule(p, "/ws/work");
  const row = p.locator("li", { hasText: "Cryptography & Key Management Policy" }).filter({ has: p.getByRole("button", { name: "Acknowledge" }) }).first();
  await row.getByRole("button", { name: "Acknowledge" }).click();
  const dlg = p.getByRole("dialog");
  await expect(dlg.getByRole("document")).toBeVisible(); // the text is shown before anything is recorded
  await expect(row.getByRole("button", { name: "Acknowledge" })).toBeEnabled(); // nothing recorded yet
  await dlg.getByRole("button", { name: "Acknowledge" }).click();
  await expect(p.locator("#toast")).toContainText("Acknowledged Cryptography & Key Management Policy");
  expect(s.errors).toEqual([]);
  await s.close();
});
test("A6 (B2-13, owner decision): a My tasks button opens the task instead of completing it", async ({ browser }, ti) => {
  const s = await openAs(browser, ti, "employee"); const p = s.page;
  await gotoModule(p, "/ws/work");
  const card = p.locator(".card", { has: p.getByRole("heading", { name: "Tasks", exact: true }) });
  await expect(card.getByText("Annual security & privacy awareness")).toHaveCount(0); // Training and Reply have no page, so they are not tasks
  await expect(card.getByRole("button", { name: "View reply" })).toHaveCount(0);
  const row = card.locator("li", { hasText: "Third-Party Risk Management Policy" });
  await row.getByRole("button", { name: "Open review" }).click();
  await expect(p).toHaveURL(/\/ws\/policies\/P-011$/);
  await p.goBack();
  await expect(card.locator("li", { hasText: "Third-Party Risk Management Policy" }).getByRole("button", { name: "Open review" })).toBeEnabled(); // still open
  expect(s.errors).toEqual([]);
  await s.close();
});
test("D1: the Settings menu is a tab row below 1440px and a side menu on wide screens", async ({ browser }, ti) => {
  for (const [w, want] of [[1280, "row"], [1500, "side"]] as const) {
    const s = await openAs(browser, ti, "admin", { width: w, height: 900 });
    await gotoModule(s.page, "/ws/team");
    const shape = await s.page.locator(".settings-menu").evaluate((m) => { const r = m.getBoundingClientRect(); return r.width > r.height ? "row" : "side"; });
    expect(shape, `${w}px`).toBe(want);
    await s.close();
  }
});
test("E-38 (D2-50): the chain links table shows every column at 1280", async ({ browser }, ti) => {
  const s = await openAs(browser, ti, "admin");
  await gotoModule(s.page, "/ws/auditlog");
  await s.page.getByRole("tab", { name: /Chain/ }).first().click();
  const cut = await s.page.locator("main table").first().evaluate((t) => { const w = t.closest(".tbl-wrap")!.getBoundingClientRect(); return [...t.querySelectorAll("th")].filter((h) => h.getBoundingClientRect().right > w.right + 1).map((h) => h.textContent); });
  expect(cut).toEqual([]);
  await s.close();
});
test("B-30 (B2-32): Not applicable has a hatched swatch, distinct from Not assessed", async ({ browser }, ti) => {
  const s = await openAs(browser, ti, "admin");
  await gotoModule(s.page, "/ws/frameworks/iso27001");
  const li = s.page.locator(".legend li", { hasText: "Not applicable" }).first();
  if (await li.count()) await expect(li.locator(".legend-sw.hatch")).toHaveCount(1);
  await s.close();
});
test("A9 (B2-40): at 200% text, record details put each label above its value (no word broken letter by letter)", async ({ browser }, ti) => {
  for (const path of ["/ws/controls/IAM-1", "/ws/policies/P-001", "/ws/issues"]) {
    const s = await openAs(browser, ti, "admin");
    const c = await s.page.context().newCDPSession(s.page); await c.send("Page.enable"); await c.send("Page.setFontSizes", { fontSizes: { standard: 32, fixed: 26 } });
    await gotoModule(s.page, path); await s.page.waitForTimeout(400);
    const narrow = await s.page.evaluate(() => [...document.querySelectorAll(".rec-side .meta-grid dd, .rec-side .kv-list dd")].filter((d) => d.textContent!.trim().length > 3 && d.getBoundingClientRect().width < 60).map((d) => d.textContent!.trim()));
    expect(narrow, path).toEqual([]);
    await s.close();
  }
});
