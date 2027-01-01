import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { LEAD_MS, sessionSeen, watchIdle } from "@/features/vendorportal/lib/idle";
import { IDLE_MS } from "@/features/vendorportal/lib/vendorSubmission";

/* The vendor portal page signs out when its session ends: 15 minutes after the last request the server answered. */
beforeEach(() => {
  vi.useFakeTimers(); vi.setSystemTime(1_800_000_000_000); const kept = new Map<string, string>();
  vi.stubGlobal("localStorage", { getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => { kept.set(k, v); } });
  vi.stubGlobal("window", Object.assign(new EventTarget(), { setTimeout: (f: () => void, ms: number) => setTimeout(f, ms), clearTimeout: (t: ReturnType<typeof setTimeout>) => clearTimeout(t) })); vi.stubGlobal("document", new EventTarget());
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });
const MIN = 60_000;

describe("the page's sign-out follows the session", () => {
  it("typing and scrolling do not move it; a request the server answered does", () => {
    const end = vi.fn(); sessionSeen(); const stop = watchIdle(end);
    vi.advanceTimersByTime(10 * MIN); for (const e of ["keydown", "scroll", "pointerdown"]) window.dispatchEvent(new Event(e)); sessionSeen();
    vi.advanceTimersByTime(14 * MIN); expect(end).not.toHaveBeenCalled(); window.dispatchEvent(new Event("keydown"));
    vi.advanceTimersByTime(IDLE_MS - LEAD_MS - 14 * MIN); expect(end).toHaveBeenCalledTimes(1); vi.advanceTimersByTime(IDLE_MS); expect(end).toHaveBeenCalledTimes(1); stop();
  });
  it("a save in another tab counts, and a tab that slept looks again when it is shown", () => {
    const end = vi.fn(); sessionSeen(); const stop = watchIdle(end);
    vi.advanceTimersByTime(10 * MIN); localStorage.setItem("selvara.vendor-seen", String(Date.now())); vi.advanceTimersByTime(10 * MIN); expect(end).not.toHaveBeenCalled();
    vi.setSystemTime(Date.now() + 60 * MIN); document.dispatchEvent(new Event("visibilitychange")); expect(end).toHaveBeenCalledTimes(1); stop();
  });
  it("a time in the future (the clock was changed) does not keep the page open", () => {
    const end = vi.fn(); localStorage.setItem("selvara.vendor-seen", String(Date.now() + 86_400_000)); sessionSeen(); localStorage.setItem("selvara.vendor-seen", String(Date.now() + 86_400_000));
    const stop = watchIdle(end); vi.advanceTimersByTime(3 * IDLE_MS); expect(end).toHaveBeenCalled(); stop();
  });
});
