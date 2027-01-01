import { describe, expect, it } from "vitest";
import { createRefresher, RECENT_MS, STALE_MS } from "@/lib/refresher";

/* When the page reads its records again by itself: a newer notice than the last load knew, or the person comes back to the tab after some
   minutes. Never over unsaved text, an open dialog or a hidden tab, and never for a person who has not acted: it waits for them. */
function page() {
  const p = { t: 1_000_000, visible: true, busy: false, loads: 0 };
  const r = createRefresher({ now: () => p.t, visible: () => p.visible, busy: () => p.busy, load: () => { p.loads += 1; } });
  r.loaded(); r.acted(); r.notices("n1"); return { p, r };
}
describe("records are read again", () => {
  it("once for a newer notice, not for the ones known already", () => {
    const { p, r } = page(); r.notices("n1"); expect(p.loads).toBe(0);
    r.notices("n2"); r.notices("n2"); expect(p.loads).toBe(1); r.notices("n3"); expect(p.loads).toBe(2);
    r.notices(null); r.reset(); r.notices("m1"); expect(p.loads).toBe(2); // another company's bell starts anew
  });
  it("when the person returns after some minutes, not sooner", () => {
    const { p, r } = page(); p.t += STALE_MS - 1; r.back(); expect(p.loads).toBe(0); p.t += 1; r.back(); r.back(); expect(p.loads).toBe(1);
    r.loaded(); p.t += STALE_MS - 1; r.back(); expect(p.loads).toBe(1);
  });
  it("not over unsaved text or a dialog, nor in a hidden tab; it runs once that has ended", () => {
    const { p, r } = page(); p.busy = true; r.notices("n2"); expect(p.loads).toBe(0); p.busy = false; r.notices("n2"); expect(p.loads).toBe(1);
    p.visible = false; r.notices("n3"); expect(p.loads).toBe(1); p.visible = true; r.back(); expect(p.loads).toBe(2);
  });
  it("only for a person who acted just now, so the page alone keeps no session open", () => {
    const { p, r } = page(); p.t += RECENT_MS + 1; r.notices("n2"); r.notices("n2"); expect(p.loads).toBe(0); r.acted(); expect(p.loads).toBe(0); r.notices("n2"); expect(p.loads).toBe(1);
  });
  it("a load that ran for another reason counts", () => {
    const { p, r } = page(); p.busy = true; r.notices("n2"); r.loaded(); p.busy = false; r.notices("n2"); expect(p.loads).toBe(0);
  });
});
