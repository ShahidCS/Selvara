import { describe, expect, it } from "vitest";
import {
  NOT_READ, STAFF_REJECT, ackStatusOf, feedbackLabel, noteBlock, policyContentText, policyRejectBlock, scrolledToEnd,
} from "@/lib/policyReading";
import { diffCounts, lineDiff } from "@/lib/textDiff";

/* WS6: the shared rules and texts of reading before acknowledging or deciding (lib/policyReading.ts), and the line diff the approver sees
   (lib/textDiff.ts). Synthetic text only. */
describe("policy reading rules", () => {
  it("hashes the name and the body exactly, never the label or the people", () => {
    expect(policyContentText("Clean desk", "Lock screens.")).toBe(`selvara.policy.content.v1\n["Clean desk","Lock screens."]`);
    expect(policyContentText("a\"b", "c\nd")).toBe(`selvara.policy.content.v1\n["a\\"b","c\\nd"]`); // JSON: no two contents share a text
    expect(policyContentText(undefined, null)).toBe(`selvara.policy.content.v1\n["",""]`);
  });
  it("acknowledged wins; a concern on the version without one is Concern raised", () => {
    expect(ackStatusOf(true, true)).toBe("Acknowledged");
    expect(ackStatusOf(false, true)).toBe("Concern raised");
    expect(ackStatusOf(false, false)).toBe("Not acknowledged");
    expect(feedbackLabel({ type: "concern", status: "Open" })).toBe("Concern raised");
    expect(feedbackLabel({ type: "remark", status: "Open" })).toBe("Sent to owner");
    expect(feedbackLabel({ type: "concern", status: "Answered" })).toBe("Owner responded");
  });
  it("reject: staff are told to raise a concern; the approver rules are the approve ones", () => {
    const base = { role: "owner", workStatus: "In review", approver: "Owen Hart", isEditor: false, actsAsApprover: true, published: true };
    expect(policyRejectBlock({ ...base, role: "employee" })).toBe(STAFF_REJECT);
    expect(policyRejectBlock({ ...base, role: "analyst", published: false })).toMatch(/^Not permitted/);
    expect(policyRejectBlock({ ...base, workStatus: "Approved" })).toBe("Only a version in review can be rejected.");
    expect(policyRejectBlock({ ...base, approver: null })).toBe("No approver has been named yet.");
    expect(policyRejectBlock({ ...base, isEditor: true })).toMatch(/^Segregation of duties/);
    expect(policyRejectBlock({ ...base, actsAsApprover: false })).toBe("Only the named approver (Owen Hart) can do this.");
    expect(policyRejectBlock(base)).toBeNull();
  });
  it("notes: a minimum (trimmed) and a maximum", () => {
    expect(noteBlock("  ", 1, "A remark")).toBe("A remark is required.");
    expect(noteBlock("Too vague here", 15, "A rejection reason")).toBe("A rejection reason of at least 15 characters is required.");
    expect(noteBlock("Scope is missing", 15, "A rejection reason")).toBeNull();
    expect(noteBlock("x".repeat(2001), 1, "A remark")).toBe("A remark can be at most 2000 characters.");
    expect(NOT_READ).toMatch(/not shown to you/);
  });
  it("the end of a scroll box: within a few pixels, and a box that does not scroll is read once shown", () => {
    expect(scrolledToEnd({ scrollTop: 0, scrollHeight: 900, clientHeight: 300 })).toBe(false);
    expect(scrolledToEnd({ scrollTop: 597, scrollHeight: 900, clientHeight: 300 })).toBe(true);
    expect(scrolledToEnd({ scrollTop: 0, scrollHeight: 200, clientHeight: 300 })).toBe(true);
  });
});

describe("lineDiff", () => {
  it("marks added and removed lines and keeps the rest", () => {
    const d = lineDiff("Scope\nLock screens.\nClear desks.", "Scope\nLock screens after 5 minutes.\nClear desks.\nShred waste.");
    expect(d).toEqual([
      { op: "same", text: "Scope" }, { op: "del", text: "Lock screens." }, { op: "add", text: "Lock screens after 5 minutes." },
      { op: "same", text: "Clear desks." }, { op: "add", text: "Shred waste." },
    ]);
    expect(diffCounts(d)).toEqual({ added: 2, removed: 1 });
    expect(lineDiff("", "One line")).toEqual([{ op: "add", text: "One line" }]);
    expect(lineDiff("Same\r\nText", "Same\nText").every((x) => x.op === "same")).toBe(true);
  });
  it("past its size limit, every old line is removed and every new one added (still exact)", () => {
    const a = Array.from({ length: 2100 }, (_, i) => `old ${i}`).join("\n"); const b = Array.from({ length: 2100 }, (_, i) => `new ${i}`).join("\n");
    const d = lineDiff(a, b);
    expect(diffCounts(d)).toEqual({ added: 2100, removed: 2100 });
    expect(d[0]).toEqual({ op: "del", text: "old 0" }); expect(d.at(-1)).toEqual({ op: "add", text: "new 2099" });
  });
});
