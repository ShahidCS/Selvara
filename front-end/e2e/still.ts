import type { Page } from "@playwright/test";

/** Waits until nothing on the page has moved or faded for 100 ms (dialogs fade in over a quarter of a second). An accessibility check before that
 *  measures the contrast of a half visible dialog. Animations that never end (a spinner) do not count. */
export async function still(page: Page) {
  await page.waitForFunction(() => {
    const w = window as unknown as { __still?: number }; const now = performance.now();
    const moving = document.getAnimations().some((a) => a.playState === "running" && Number.isFinite(Number(a.effect?.getComputedTiming().endTime)));
    if (moving || w.__still === undefined) { w.__still = now; return false; }
    return now - w.__still >= 100;
  }, undefined, { polling: "raf", timeout: 10_000 });
  await page.evaluate(() => { delete (window as unknown as { __still?: number }).__still; });
}
