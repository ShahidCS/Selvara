import { afterEach, describe, expect, it } from "vitest";
import { approvals } from "@/lib/approvals";
import { DATA } from "@/lib/data";
import { SodError } from "@/lib/sod";
import { appStore } from "@/lib/store";
import { ANSWER_LIB } from "@/lib/trustData";
import { advanceQuestionnaire, answersOf, gateOf, requestSend } from "@/features/questionnaires/services/questionnaires";
import { decide } from "@/services/sodApprovals";

/* B3 (D2-27): every answered question has an answer the author and the reviewer can read, with its library source; what is sent is what the
   reviewer saw. Demonstration data (synthetic). Personas: employee = Priya Nair (the author), admin = Jordan Avery (the reviewer). */
const as = (role: string) => appStore.set({ role });
const snapshot = JSON.stringify(DATA.questionnaires);
afterEach(() => { DATA.questionnaires = JSON.parse(snapshot); approvals.set({ list: [] }); as("admin"); });

describe("questionnaire answers", () => {
  it("drafts an answer from the library for each answered question, and Answer next 10 adds the next ten", async () => {
    as("employee");
    const i = DATA.questionnaires.findIndex((q) => q.name === "Globex, vendor due diligence"); const q = DATA.questionnaires[i];
    expect(q.prog).toBe("18 / 144");
    const first = answersOf(q)!.map((x) => ({ ...x }));
    expect(first).toHaveLength(18);
    expect(first.map((x) => x.n)).toEqual(Array.from({ length: 18 }, (_, k) => k + 1));
    for (const x of first) {
      const lib = ANSWER_LIB.find((l) => l.q === x.q)!;
      expect(lib).toBeTruthy(); expect(x.a).toBe(lib.a); expect(x.verified).toBe(!!lib.verified); expect(x.source).not.toBe("");
    }
    await advanceQuestionnaire(i);
    expect(q.prog).toBe("28 / 144");
    expect(answersOf(q)!.map((x) => x.n)).toEqual(Array.from({ length: 28 }, (_, k) => k + 1));
    expect(answersOf(q)!.slice(0, 18)).toEqual(first); // earlier answers do not change
    expect(answersOf(DATA.questionnaires.find((x) => x.name === "Contoso, CAIQ"))).toEqual([]); // nothing answered yet
  });

  it("what is sent is what the reviewer saw: approving the send does not add answers", async () => {
    as("employee");
    const i = DATA.questionnaires.findIndex((q) => q.name === "Globex, vendor due diligence"); const q = DATA.questionnaires[i];
    await advanceQuestionnaire(i);
    await expect(requestSend(i)).rejects.toThrow("116 questions still need an answer: 116 unanswered"); // item 10: every question first
    while (gateOf(q).undrafted) await advanceQuestionnaire(i);
    await requestSend(i);
    const seen = JSON.stringify(answersOf(q));
    await expect(decide(q.pendingSend, "approve", "Read every answer, fine to send")).rejects.toBeInstanceOf(SodError); // the author cannot approve
    as("admin");
    await decide(q.pendingSend, "approve", "Read every answer, fine to send");
    expect(q.status).toBe("Complete");
    expect(q.prog).toBe("144 / 144");
    expect(JSON.stringify(answersOf(q))).toBe(seen);
  });
});
