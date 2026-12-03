import { test, expect, type Locator, type Page } from "@playwright/test";
import { gotoModule, nextPush, openAs } from "./helpers";

/* WS8 (owner decision D11): every native select is the kit's Select (components/ui/Select.tsx). Measured in the browser, so the checks do not
   depend on the platform's fonts: the chevron sits inside the field, in a gutter the text box ends before (the chosen text cannot run under
   it), centred on the field's height; a choice longer than the field ends in an ellipsis; the field never leaves its row at a narrow width;
   hover, focus and disabled come from the tokens; the keyboard still chooses. Synthetic demo personas only. */
interface Geometry { overlap: number; centre: number; inside: boolean; ellipsis: boolean; native: boolean; wider: boolean; longer: boolean; label: string }
/** For each Select in `scope`: how far the text box runs into the chevron (<= 0 is clear), the chevron's offset from the field's centre line,
 *  whether it lies inside the field, and whether the chosen text is longer than the text box (then it is cut with an ellipsis). */
const measure = (scope: Locator) => scope.locator(".sel").evaluateAll((els) => els.map((el) => {
  const s = el.querySelector("select")!; const c = el.querySelector(".sel-chev")!; const cs = getComputedStyle(s);
  const r = s.getBoundingClientRect(); const v = c.getBoundingClientRect(); const rtl = cs.direction === "rtl";
  const px = (x: string) => parseFloat(x) || 0;
  const textEnd = rtl ? r.left + px(cs.borderLeftWidth) + px(cs.paddingLeft) : r.right - px(cs.borderRightWidth) - px(cs.paddingRight);
  const ctx = document.createElement("canvas").getContext("2d")!; ctx.font = `${cs.fontWeight} ${cs.fontSize} ${cs.fontFamily}`;
  const text = s.selectedOptions[0]?.text ?? ""; const box = r.width - px(cs.borderLeftWidth) - px(cs.borderRightWidth) - px(cs.paddingLeft) - px(cs.paddingRight);
  return {
    overlap: rtl ? textEnd - v.right : textEnd - v.left,
    centre: Math.abs((v.top + v.bottom) / 2 - (r.top + r.bottom) / 2),
    inside: v.left >= r.left && v.right <= r.right && v.top >= r.top && v.bottom <= r.bottom,
    ellipsis: cs.textOverflow === "ellipsis" && cs.whiteSpace === "nowrap",
    native: cs.appearance === "none",
    wider: r.right > document.documentElement.clientWidth + 0.5,
    longer: ctx.measureText(text).width > box,
    label: s.id || s.getAttribute("aria-label") || text,
  };
}));
function clear(g: Geometry[], where: string) {
  expect(g.length, `${where}: Selects found`).toBeGreaterThan(0);
  for (const x of g) {
    expect(x.overlap, `${where} ${x.label}: the text box ends before the chevron`).toBeLessThanOrEqual(0.5);
    expect(x.centre, `${where} ${x.label}: the chevron is centred on the field`).toBeLessThanOrEqual(1);
    expect([x.inside, x.ellipsis, x.native, x.wider], `${where} ${x.label}: inside, ellipsis, kit chevron, within the page`).toEqual([true, true, true, false]);
  }
}
const noNative = (p: Page) => p.evaluate(() => [...document.querySelectorAll("main select")].filter((s) => !s.parentElement?.classList.contains("sel")).map((s) => s.id || s.outerHTML.slice(0, 80)));

test("Select at 320px: the chosen text never runs under the chevron, a long choice ends in an ellipsis, the chevron is centred", async ({ browser }, ti) => {
  test.setTimeout(120_000);
  const s = await openAs(browser, ti, "admin", { width: 320, height: 760 }); const p = s.page;
  // Delegate to and For (Your account › Out of office & delegation): two Selects side by side that wrap at this width
  await gotoModule(p, "/auth/delegation");
  const form = p.locator("form").filter({ has: p.getByLabel("Delegate to") });
  await expect(form.getByLabel("Delegate to")).toBeVisible();
  clear(await measure(form), "delegation");
  expect(await noNative(p)).toEqual([]);
  // the framework requirement's mapping select: the longest choices of the app ("IAM-1 — <control title>")
  await nextPush(p, "/ws/frameworks/iso27001");
  await p.getByRole("button", { name: /^A\.5\.18 / }).first().click();
  const map = p.getByLabel("Add or remove a control mapping");
  await expect(map).toBeVisible();
  const longest = await map.evaluate((el: HTMLSelectElement) => [...el.options].reduce((a, o) => (o.text.length > a.text.length ? o : a)).value);
  await map.selectOption(longest);
  const g = await measure(p.locator("label.field").filter({ has: map }));
  clear(g, "mapping");
  expect(g[0].longer, "the longest control title is longer than the field at 320px, so the case is real").toBe(true);
  // Rows per page under a register: the compact, inline Select
  await nextPush(p, "/ws/issues");
  const rows = p.locator(".dt-rows");
  await expect(rows.locator("select")).toBeVisible();
  clear(await measure(rows), "rows per page");
  expect(s.errors).toEqual([]);
  await s.close();
});

test("Select states: hover and focus from the tokens, disabled looks disabled, and the keyboard chooses", async ({ browser }, ti) => {
  const s = await openAs(browser, ti, "admin"); const p = s.page;
  await gotoModule(p, "/auth/delegation");
  const sel = p.getByLabel("For");
  const look = () => sel.evaluate((el) => { const cs = getComputedStyle(el); return { border: cs.borderTopColor, shadow: cs.boxShadow, bg: cs.backgroundColor, cursor: cs.cursor }; });
  const token = (name: string) => p.evaluate((n) => { const d = document.createElement("div"); d.style.color = `var(${n})`; document.body.append(d); const c = getComputedStyle(d).color; d.remove(); return c; }, name);
  const rest = await look();
  expect(rest.border).toBe(await token("--line-2"));
  await sel.hover();
  await expect.poll(async () => (await look()).border).toBe(await token("--muted"));
  await sel.focus();
  const focused = await look();
  expect(focused.border).toBe(await token("--accent"));
  expect(focused.shadow).not.toBe("none");
  // the keyboard: arrow keys change the choice on a focused native select
  const before = await sel.inputValue();
  await p.keyboard.press("ArrowDown");
  await expect.poll(() => sel.inputValue()).not.toBe(before);
  // disabled: the subtle surface, the quiet edge and the not-allowed cursor; hovering does not light it up
  await sel.evaluate((el: HTMLSelectElement) => { el.blur(); el.disabled = true; });
  await p.mouse.move(0, 0); await sel.hover({ force: true });
  expect(await look()).toMatchObject({ bg: await token("--surface-2"), border: await token("--line"), cursor: "not-allowed" });
  await sel.evaluate((el: HTMLSelectElement) => { el.disabled = false; });
  expect(s.errors).toEqual([]);
  await s.close();
});
