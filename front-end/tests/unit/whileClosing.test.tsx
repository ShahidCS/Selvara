import { renderToStaticMarkup as html } from "react-dom/server";
import { afterEach, describe, expect, it } from "vitest";
import { closingText, WhileClosing } from "@/components/kit/ClosingBanner";
import { appStore } from "@/lib/store";

/* While a company is closing the server refuses every change but the few of closingMay (server/closure.ts); the screens show the button off. */
afterEach(() => appStore.set({ closing: null }));
describe("changes while the company is closing", () => {
  it("are off with the banner's reason, and unchanged otherwise", () => {
    const button = <WhileClosing><button>Transfer role</button></WhileClosing>; expect(html(button)).toBe("<button>Transfer role</button>");
    const until = Date.UTC(2026, 8, 9, 12); appStore.set({ closing: { exportUntil: until } });
    const out = html(button); expect(out).toMatch(/^<fieldset disabled=""/); expect(out).toContain(`title="${closingText(until)}"`); expect(out).toContain("<button>Transfer role</button>");
  });
});
