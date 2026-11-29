import { describe, expect, it } from "vitest";
import { unwindEmergency } from "@/lib/policyEmergency";

/* src/lib/policyEmergency.ts: a rejected or lapsed emergency change is taken out of force, and an emergency change that was never approved
   is never made live again (synthetic versions). */
type V = { ver: string; status: string; emergency?: boolean; withdrawn?: "rejected" | "lapsed"; supersededAt?: string };
const vs = (): V[] => [{ ver: "1.0", status: "Superseded" }, { ver: "1.1", status: "Superseded", emergency: true }, { ver: "1.2", status: "Published", emergency: true }];

describe("unwindEmergency", () => {
  it("two chained emergency changes that both lapse bring back the last approved version, never the first emergency change", () => {
    const v = vs(); const ex = [{ ver: "1.1", status: "Expired" }, { ver: "1.2", status: "Expired" }];
    expect(unwindEmergency(v, { ver: "1.1" }, ex, "2027-01-10", "lapsed")).toEqual({ changed: false }); // already replaced: only marked
    const u = unwindEmergency(v, { ver: "1.2" }, ex, "2027-01-10", "lapsed");
    expect(u).toMatchObject({ changed: true, toDraft: false }); expect(u.changed && u.restored?.ver).toBe("1.0");
    expect(v.map((x) => `${x.ver}:${x.status}${x.withdrawn ? `:${x.withdrawn}` : ""}`)).toEqual(["1.0:Published", "1.1:Superseded:lapsed", "1.2:Superseded:lapsed"]);
  });
  it("a still-pending earlier emergency change is not brought back either; an approved one is", () => {
    const pending = vs(); unwindEmergency(pending, { ver: "1.2" }, [{ ver: "1.1", status: "Pending" }, { ver: "1.2", status: "Rejected" }], "2027-01-10", "rejected");
    expect(pending.find((x) => x.status === "Published")!.ver).toBe("1.0");
    const approved = vs(); unwindEmergency(approved, { ver: "1.2" }, [{ ver: "1.1", status: "Approved" }, { ver: "1.2", status: "Rejected" }], "2027-01-10", "rejected");
    expect(approved.find((x) => x.status === "Published")!.ver).toBe("1.1");
  });
  it("with nothing approved before it and no draft in progress, the change returns to draft", () => {
    const v: V[] = [{ ver: "1.0", status: "Published", emergency: true }];
    expect(unwindEmergency(v, { ver: "1.0" }, [{ ver: "1.0", status: "Expired" }], "2027-01-10", "lapsed")).toEqual({ changed: true, restored: null, toDraft: true });
    expect(v[0]).toEqual({ ver: "1.0", status: "Draft" });
  });
});
