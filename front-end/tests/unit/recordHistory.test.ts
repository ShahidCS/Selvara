import { describe, expect, it } from "vitest";
import { actionText } from "@/lib/activity";
import { demoEntries } from "@/services/activity";
import type { WsEntry } from "@/lib/audit";

/* R23, replaced in WS7 by the record's Activity tab (components/kit/ActivityPanel.tsx). The demonstration still finds a record's entries the
   way the History card did; production serves them from the server by the entries' record columns (tests/unit/activity.test.ts). */
const e = (seq: number, target: string, action = "issue.updated"): WsEntry => ({ seq, prev: "", hash: "", at: `2026-11-0${seq} 10:00`, actor: "Owen Hart", action, target, cat: "Control" });

describe("a record's entries in the demonstration's log (R23, WS7)", () => {
  it("matches the record id as a whole token at the start of the target, newest first", () => {
    const log = [e(1, "R-014 (High) by Owen Hart", "issue.created"), e(2, "R-0145 something"), e(3, "R-014: Open → In progress"), e(4, "P-014 policy"), e(5, "Report about R-014")];
    expect(demoEntries("issue", "R-014", log).map((x) => x.seq)).toEqual([3, 1]);
    expect(demoEntries("issue", "R-01", log)).toEqual([]);
  });
  it("treats regex characters in an id literally, and keeps to the kind's actions", () => {
    expect(demoEntries("control", "A.1", [e(1, "A.1 updated", "control.updated"), e(2, "AX1 updated", "control.updated")]).map((x) => x.seq)).toEqual([1]);
    expect(demoEntries("control", "A.1", [e(1, "A.1 something", "risk.created")])).toEqual([]);
  });
  it("turns an action into a short sentence without the record type", () => {
    expect(actionText("issue.closure.proposed")).toBe("Closure proposed");
    expect(actionText("control.status.followed-tests")).toBe("Status followed tests");
    expect(actionText("exported")).toBe("Exported");
  });
});
