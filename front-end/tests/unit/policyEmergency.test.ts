import { describe, expect, it } from "vitest";
import { nextMinor } from "@/lib/rulesWs";
import { emergencyRepeatBlock, emergencyVersionOf, emergencyWaitingBlock, inForceUntil, previousVersion, startedText, unapprovedInForce, unwindEmergency, unwoundText, waitsForOwner, type EmergencyVersion } from "@/lib/policyEmergency";

/* src/lib/policyEmergency.ts: a rejected or lapsed emergency change is taken out of force, and an emergency change that was never approved
   is never made live again (synthetic versions). */
type V = { ver: string; status: string; emergency?: boolean; exceptionId?: string; withdrawn?: "rejected" | "lapsed"; supersededAt?: string };
const vs = (): V[] => [{ ver: "1.0", status: "Superseded" }, { ver: "1.1", status: "Superseded", emergency: true }, { ver: "1.2", status: "Published", emergency: true }];

describe("unwindEmergency", () => {
  it("two chained emergency changes that both lapse bring back the last approved version, never the first emergency change", () => {
    const v = vs(); const ex = [{ ver: "1.1", status: "Expired" }, { ver: "1.2", status: "Expired" }];
    expect(unwindEmergency(v, { ver: "1.1" }, ex, "2027-01-10", "lapsed")).toEqual({ changed: false }); // already replaced: only marked
    const u = unwindEmergency(v, { ver: "1.2" }, ex, "2027-01-10", "lapsed");
    expect(u).toMatchObject({ changed: true, toDraft: null }); expect(u.changed && u.restored?.ver).toBe("1.0");
    expect(v.map((x) => `${x.ver}:${x.status}${x.withdrawn ? `:${x.withdrawn}` : ""}`)).toEqual(["1.0:Published", "1.1:Superseded:lapsed", "1.2:Superseded:lapsed"]);
  });
  it("a still-pending earlier emergency change is not brought back either; an approved one is", () => {
    const pending = vs(); unwindEmergency(pending, { ver: "1.2" }, [{ ver: "1.1", status: "Pending" }, { ver: "1.2", status: "Rejected" }], "2027-01-10", "rejected");
    expect(pending.find((x) => x.status === "Published")!.ver).toBe("1.0");
    const approved = vs(); unwindEmergency(approved, { ver: "1.2" }, [{ ver: "1.1", status: "Approved" }, { ver: "1.2", status: "Rejected" }], "2027-01-10", "rejected");
    expect(approved.find((x) => x.status === "Published")!.ver).toBe("1.1");
  });
  it("with nothing approved before it and no draft in progress, the change returns to draft, under a new number", () => {
    const v: V[] = [{ ver: "1.0", status: "Published", emergency: true }];
    const u = unwindEmergency(v, { ver: "1.0" }, [{ ver: "1.0", status: "Expired" }], "2027-01-10", "lapsed"); expect(u).toEqual({ changed: true, restored: null, toDraft: "1.1" });
    expect(v[0]).toEqual({ ver: "1.1", status: "Draft" }); expect(unwoundText({ ver: "1.0" }, u, "lapsed")).toMatch(/^Emergency change v1\.0 returned to draft because .* the draft is now v1\.1/);
  });
});

describe("an emergency version and its exception", () => {
  const two = (): V[] => [{ ver: "1.0", status: "Superseded" }, { ver: "1.1", status: "Superseded", emergency: true, exceptionId: "PX-1", withdrawn: "rejected" }, { ver: "1.1", status: "Published", emergency: true, exceptionId: "PX-2" }];
  const px = (a: string, b: string) => [{ id: "PX-1", ver: "1.1", status: a }, { id: "PX-2", ver: "1.1", status: b }];
  it("belong together by the exception's id when two versions have the same number", () => {
    const v = two(); const ex = px("Rejected", "Rejected");
    expect(emergencyVersionOf(v, ex[1], ex)).toBe(v[2]); expect(emergencyVersionOf(v, ex[0], ex)).toBe(v[1]);
    expect(unwindEmergency(v, ex[1], ex, "2027-01-10", "rejected")).toMatchObject({ changed: true, toDraft: null });
    expect(v.map((x) => x.status)).toEqual(["Published", "Superseded", "Superseded"]);
  });
  it("a version without an exception id is matched by its number only when one version and one exception can be meant", () => {
    const one: V[] = [{ ver: "1.0", status: "Superseded" }, { ver: "1.1", status: "Published", emergency: true }];
    expect(emergencyVersionOf(one, { id: "PX-1", ver: "1.1" }, [{ id: "PX-1", ver: "1.1", status: "Pending" }])).toBe(one[1]);
    const both = two().map(({ exceptionId, ...x }) => { void exceptionId; return x; }) as V[]; const ex = px("Rejected", "Expired");
    expect(emergencyVersionOf(both, ex[1], ex)).toBeUndefined();
    const u = unwindEmergency(both, ex[1], ex, "2027-01-10", "lapsed"); expect(u).toEqual({ changed: false, unmatched: true });
    expect(unwoundText(ex[1], u, "lapsed")).toMatch(/does not say which version it published, so nothing was changed and a company admin decides/);
    expect(unapprovedInForce(both, ex)).toMatchObject({ outcome: "lapsed", approved: { ver: "1.0" } }); // not known to be approved: the admins decide
    const half = two(); delete half[1].exceptionId; expect(emergencyVersionOf(half, ex[0], ex)).toBe(half[1]); // PX-2 is taken, so PX-1 is the only one left
  });
  it("in force without an approval: only a rejected or expired exception, never a pending or approved one", () => {
    expect(unapprovedInForce(two(), px("Rejected", "Rejected"))).toMatchObject({ version: { exceptionId: "PX-2" }, outcome: "rejected", approved: { ver: "1.0" }, working: null, underWay: false });
    expect(unapprovedInForce(two(), px("Rejected", "Expired"))?.outcome).toBe("lapsed");
    for (const s of ["Pending", "Approved"]) expect(unapprovedInForce(two(), px("Rejected", s))).toBeNull();
    expect(unapprovedInForce([{ ver: "1.0", status: "Published" }], [])).toBeNull(); expect(unapprovedInForce(undefined, undefined)).toBeNull();
  });
  it("a normal approval of it is under way until it goes back to draft or its text changes", () => {
    const at = (draft: Partial<EmergencyVersion> | null) => {
      const v: EmergencyVersion[] = two(); Object.assign(v[2], { name: "Policy", body: "Text", normalApproval: { ver: "1.2", by: "Casey Morgan", at: "2027-01-10" } });
      if (draft) v.push({ ver: "1.2", status: "Draft", name: "Policy", body: "Text", ...draft }); const s = unapprovedInForce(v, px("Rejected", "Rejected"))!;
      return [s.started, s.underWay, waitsForOwner(s), startedText(s), inForceUntil(s)];
    };
    const wait = "It stays in force until v1.2 is approved and published."; const either = "It stays in force until a company admin decides or v1.2 is approved and published.";
    expect(at(null)).toEqual([false, false, false, "", "It stays in force until a company admin decides."]);
    expect(at({})).toEqual([true, true, true, "", wait]);
    expect(at({ status: "In review", submittedAt: "2027-01-11" })).toEqual([true, true, false, "", wait]);
    expect(at({ submittedAt: "2027-01-11" })).toEqual([true, false, true, "The normal approval that was started, v1.2, went back to draft without an approval.", either]);
    expect(at({ body: "Other text" })).toEqual([true, false, true, "The normal approval that was started, v1.2, no longer has the text in force.", either]);
    expect(at({ ver: "1.3" })).toEqual([false, false, false, "", "It stays in force until a company admin decides or v1.3 is approved and published."]);
  });
  it("a version is compared with the last one in force that was not rejected or lapsed", () => {
    const v = [...two(), { ver: "1.2", status: "Draft" }];
    expect(previousVersion(v, v[3], px("Rejected", "Rejected"))).toBe(v[0]); expect(previousVersion(v, v[3], px("Rejected", "Approved"))).toBe(v[2]);
  });
  it("a new draft is numbered after the highest number ever used", () => {
    expect(nextMinor(["1.0", "1.1"])).toBe("1.2"); expect(nextMinor(["1.10", "1.9", "0.4"])).toBe("1.11"); expect(nextMinor(["2.0", "1.7"])).toBe("2.1");
  });
});

describe("one emergency change waits at a time", () => {
  it("the latest that waits is named, on an older record without an id or a deadline too; none waits once each is decided or ran out", () => {
    const x = (ver: string, status: string, more = {}) => ({ ver, status, ...more });
    expect(emergencyWaitingBlock([x("1.1", "Pending", { id: "PX-1", dueBy: "2027-01-08" }), x("1.2", "Rejected", { id: "PX-2" })])).toMatch(/^Emergency change PX-1 \(v1\.1\) of this policy still waits for its retrospective approval, due by 2027-01-08\./);
    expect(emergencyWaitingBlock([x("1.1", "Pending"), x("1.2", "Pending")])).toMatch(/^Emergency change v1\.2 of this policy still waits for its retrospective approval\. Only one waits at a time\./);
    for (const xs of [undefined, [], [x("1.1", "Approved"), x("1.2", "Rejected"), x("1.3", "Expired")]]) expect(emergencyWaitingBlock(xs)).toBeNull();
    expect(emergencyRepeatBlock([], [x("1.1", "Pending")])).toBeNull(); // the other rule starts with a rejection or a lapse
  });
});
