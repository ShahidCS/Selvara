import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { clearAnswers, keepAnswers, takeAnswers } from "@/features/vendorportal/lib/keptAnswers";
import { answerTabs, closeOtherTabs, saveOtherTabs } from "@/features/vendorportal/lib/portalTabs";

/* Answers of the vendor portal that wait for the next sign-in, and the tabs of one browser that save before the session changes. The screens:
   e2e/api/vendor-links.api.spec.ts. Synthetic data only. */
const box = new Map<string, string>(); vi.stubGlobal("sessionStorage", { getItem: (k: string) => box.get(k) ?? null, setItem: (k: string, v: string) => { box.set(k, v); }, removeItem: (k: string) => { box.delete(k); } });
vi.stubGlobal("window", globalThis); afterAll(() => { vi.unstubAllGlobals(); });
const V = (comment: string) => ({ answer: "N", comment }); const edit = (comment: string, dirty = true) => ({ value: V(comment), rev: 2, dirty });
beforeEach(() => { box.clear(); vi.useRealTimers(); });

describe("answers kept for the next sign-in", () => {
  it("come back once, for the same contact on the same questionnaire, with the revision they were typed on", () => {
    keepAnswers("mark-one", { G1: edit("Typed"), G2: edit("Saved before", false) }); expect(box.size).toBe(1);
    expect(takeAnswers("mark-one", ["G1", "G2"])).toEqual({ G1: edit("Typed") }); expect(box.size).toBe(0); expect(takeAnswers("mark-one", ["G1"])).toEqual({});
  });
  it("are removed unread for another contact or questionnaire, after two hours, or when the question can no longer change", () => {
    keepAnswers("mark-one", { G1: edit("Typed") }); expect(takeAnswers("mark-two", ["G1"])).toEqual({}); expect(box.size).toBe(0);
    keepAnswers("mark-one", { G1: edit("Typed") }); expect(takeAnswers("", ["G1"])).toEqual({}); expect(box.size).toBe(0);
    keepAnswers("mark-one", { G1: edit("Typed") }); expect(takeAnswers("mark-one", ["G3"])).toEqual({});
    vi.useFakeTimers(); keepAnswers("mark-one", { G1: edit("Typed") }); vi.setSystemTime(Date.now() + 2 * 3_600_000 + 1); expect(takeAnswers("mark-one", ["G1"])).toEqual({});
    box.set("selvara.vendor-answers", "not json"); expect(takeAnswers("mark-one", ["G1"])).toEqual({});
  });
  it("nothing is kept without a questionnaire or without unsaved answers, and clearing removes them", () => {
    keepAnswers("", { G1: edit("Typed") }); keepAnswers("mark-one", { G1: edit("Saved", false) }); expect(box.size).toBe(0);
    keepAnswers("mark-one", { G1: edit("Typed") }); clearAnswers(); expect(box.size).toBe(0);
  });
});

describe("the tabs of one browser", () => {
  it("each open questionnaire saves when asked, and names what it could not save; then it hears that the session changed", async () => {
    expect(await saveOtherTabs(50, 500)).toEqual({ left: [], sure: true }); // no other tab
    let closed = 0; const stop = [answerTabs({ save: async () => [], closed: () => { closed++; } }, "two"), answerTabs({ save: () => new Promise((r) => setTimeout(() => r(["G1"]), 150)), closed: () => { closed++; } }, "three")];
    expect(await saveOtherTabs(50, 2_000)).toEqual({ left: ["G1"], sure: true });
    closeOtherTabs(); await vi.waitFor(() => expect(closed).toBe(2)); stop.forEach((s) => s());
  });
  it("a tab does not answer or close on its own message", async () => {
    let heard = 0; const stop = answerTabs({ save: async () => { heard++; return ["G1"]; }, closed: () => { heard++; } });
    expect(await saveOtherTabs(100, 500)).toEqual({ left: [], sure: true }); closeOtherTabs(); await new Promise((r) => setTimeout(r, 100)); expect(heard).toBe(0); stop();
  });
  it("a tab that does not finish in time is not counted as saved", async () => {
    const stop = answerTabs({ save: () => new Promise(() => undefined), closed: () => undefined }, "two"); expect(await saveOtherTabs(50, 200)).toEqual({ left: [], sure: false }); stop();
  });
});
