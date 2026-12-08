import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { appStore } from "@/lib/store";
import { DATA } from "@/lib/data";
import { WS_AUDIT } from "@/lib/audit";
import { acceptRisk, acceptRoleBlock, closeBlock, closeRisk } from "@/features/risk/services/risks";

/* PR 267 remaining item: the demonstration refuses closing or accepting a risk while its review is Submitted, as server/ws/risk.ts does
   ("The risk is awaiting approval. Decide the review first."). Synthetic data only. */
const AWAITING = "The risk is awaiting approval. Decide the review first.";
/* eslint-disable @typescript-eslint/no-explicit-any */
const clone = <T,>(x: T): T => JSON.parse(JSON.stringify(x));
const START = clone(DATA.risks);
beforeEach(() => { DATA.risks = clone(START); appStore.set({ role: "admin" }); });
afterEach(() => { appStore.set({ role: "admin" }); });
const risk = (review: string, id = "RK-AW1") => { const r: any = { id, title: "Test risk", status: review === "Submitted" ? "In review" : "Open", review, owner: "A. Rivera", lastEditedBy: "A. Rivera", submittedBy: review === "Submitted" ? "A. Rivera" : undefined, l: 2, i: 2, rl: 1, ri: 1, cl: 1, ci: 1, treat: "Accept", actions: [], linked: [], log: [] }; DATA.risks.push(r); return r; };
const logged = (action: string) => WS_AUDIT.filter((e) => e.action === action).length;

describe("a submitted risk is neither closed nor accepted in the demonstration until the review is decided", () => {
  it("close: the disabled action says why and the service refuses without closing or logging", async () => {
    const r = risk("Submitted"); const n = logged("risk.closed");
    expect(closeBlock(r)).toBe(AWAITING);
    expect(await closeRisk(r.id, "No longer relevant")).toEqual({ ok: false, msg: AWAITING });
    expect(r.status).toBe("In review"); expect(logged("risk.closed")).toBe(n);
  });
  it("accept: the form says why and the service refuses without accepting", async () => {
    const r = risk("Submitted");
    expect(acceptRoleBlock(r)).toBe(AWAITING);
    const res = await acceptRisk(r.id, { why: "Within appetite after review", until: "2027-06-30", comp: "" });
    expect(res).toEqual({ ok: false, msg: AWAITING });
    expect(r.status).toBe("In review");
  });
  it("once the review is decided (Approved or Changes requested) the same risk can be closed", async () => {
    for (const review of ["Approved", "Changes requested", "Draft"]) {
      const r = risk(review, `RK-AW-${review.length}`);
      expect(closeBlock(r), review).toBeNull();
      expect(await closeRisk(r.id, "Risk retired with the system"), review).toEqual({ ok: true });
    }
  });
});
