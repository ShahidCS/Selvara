import { beforeEach, describe, expect, it, vi } from "vitest";
import { ApiError } from "@/services/http";
import { g4Meta, type WsVendorQ } from "@/services/ws";
import { appStore } from "@/lib/store";
import type { AnswerChange, AnswersSaved } from "@/features/questionnaires/services/questionnaires";
import { memberSheets, pickAnswer, sendAnswers, sheetOf, shownAnswers, typeAnswer } from "@/features/questionnaires/lib/memberAnswers";

/* What a member typed in a questionnaire, kept beside the screen: a save rebuilds the screen while the data reloads. The server's own decisions
   are in vendorAnswers.test.ts; the screens in e2e/api/vendor-answers.api.spec.ts. Synthetic people and answers only. */
type Call = { how: "save" | "submit"; changes: AnswerChange[]; answer: (r: AnswersSaved) => void; refuse: (e: unknown) => void };
const calls = vi.hoisted(() => [] as Call[]);
vi.mock("@/features/questionnaires/services/questionnaires", () => {
  const to = (how: "save" | "submit") => (_id: string, changes: AnswerChange[]) => new Promise<AnswersSaved>((answer, refuse) => { calls.push({ how, changes, answer, refuse }); });
  return { saveAssigned: to("save"), submitAssigned: to("submit") };
});
const q = (answers: string[], revs: number[], status = "Sent") => ({ id: "VQ-1", status, questions: [{ q: "One", required: true }, { q: "Two", required: true }], answers, marks: revs.map((rev) => ({ rev })) }) as unknown as WsVendorQ;
const load = (x: WsVendorQ) => { g4Meta.set({ assigned: [x] }); return x; };
const wait = () => new Promise((r) => setTimeout(r, 0));
const sign = (who: string) => appStore.set({ signedIn: true, role: "vendor", who, company: { ref: "northwind", name: "Northwind Payments" } });
beforeEach(() => { calls.length = 0; appStore.set({ signedIn: false }); sign("Vee Marsh"); });

describe("a member's answers while a save is under way", () => {
  it("a submission asked for during a save waits for it, then sends what was typed on the revision that save made", async () => {
    let now = load(q(["", ""], [0, 0])); typeAnswer(now, 0, "Answer 1"); typeAnswer(now, 1, "Answer 2"); const save = sendAnswers("VQ-1", false);
    await wait(); typeAnswer(now, 0, "Answer 1 with more"); const submit = sendAnswers("VQ-1", true); await wait();
    expect(calls.map((c) => c.how)).toEqual(["save"]); expect(sheetOf("VQ-1").busy).toBe("submitting");
    now = load(q(["Answer 1", "Answer 2"], [1, 1])); calls[0].answer({ missing: 0, revs: [1, 1] }); expect(await save).toMatchObject({ ok: true }); await wait();
    expect(shownAnswers(now, sheetOf("VQ-1"))).toEqual(["Answer 1 with more", "Answer 2"]); // kept while the screen is rebuilt
    expect(calls[1]).toMatchObject({ how: "submit", changes: [{ i: 0, a: "Answer 1 with more", rev: 1 }] });
    now = load(q(["Answer 1 with more", "Answer 2"], [2, 1], "Submitted")); calls[1].answer({ missing: 0, revs: [2, 1] }); expect(await submit).toMatchObject({ ok: true }); expect(sheetOf("VQ-1")).toMatchObject({ edits: {}, busy: "" });
  });
  it("a save that meets a newer answer stops the submission behind it until the person chooses", async () => {
    const now = load(q(["", ""], [0, 0])); typeAnswer(now, 0, "Mine"); const save = sendAnswers("VQ-1", false); const submit = sendAnswers("VQ-1", true); await wait();
    calls[0].refuse(new ApiError(409, "Choose which one to keep.", undefined, undefined, { conflicts: [0], answers: ["Theirs", ""], revs: [3, 0] }));
    expect(await save).toEqual({ ok: false, message: "Choose which one to keep.", miss: [] }); expect(await submit).toEqual({ ok: false, message: "", miss: [] }); expect(calls).toHaveLength(1);
    pickAnswer(now, 0, true); void sendAnswers("VQ-1", true); await wait(); expect(calls[1].changes).toEqual([{ i: 0, a: "Mine", rev: 3 }]);
  });
  it("a change made after a save goes on from the revision that save made, also when the data could not be loaded again", async () => {
    const now = load(q(["", ""], [0, 0])); typeAnswer(now, 0, "First"); const save = sendAnswers("VQ-1", false); await wait(); calls[0].answer({ missing: 1, revs: [1, 0] }); await save;
    expect(shownAnswers(now, sheetOf("VQ-1"))[0]).toBe("First"); typeAnswer(now, 0, "Second"); void sendAnswers("VQ-1", false); await wait(); expect(calls[1].changes).toEqual([{ i: 0, a: "Second", rev: 1 }]);
  });
  it("a refused submission names the blank questions; what was typed is dropped when another person opens the page or the person signs out", async () => {
    const now = load(q(["", ""], [0, 0])); typeAnswer(now, 0, "Only one"); const submit = sendAnswers("VQ-1", true); await wait(); calls[0].refuse(new ApiError(400, "1 required question still needs answers"));
    expect(await submit).toMatchObject({ ok: false, miss: [1] }); expect(shownAnswers(now, sheetOf("VQ-1"))[0]).toBe("Only one");
    appStore.set({ collapsed: true }); expect(sheetOf("VQ-1").edits[0].value).toBe("Only one");
    sign("Sam Lee"); expect(memberSheets.get().by).toEqual({}); typeAnswer(now, 0, "Sam's text"); appStore.set({ signedIn: false }); expect(memberSheets.get().by).toEqual({});
  });
});
