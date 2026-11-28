import { afterEach, describe, expect, it } from "vitest";
import { DATA } from "@/lib/data";
import { publishedText } from "@/lib/me";

/* B2-14: the acknowledgement dialog shows the published text, from the published version (the policy page's data) or the register's copy
   (what production sends a member without the Policies module). No text means nothing to acknowledge. Synthetic policies only. */
const saved = DATA.policies;
afterEach(() => { DATA.policies = saved; });

describe("publishedText", () => {
  it("reads the published version, never a draft, then the register's copy", () => {
    DATA.policies = [
      { id: "P-T1", name: "Test policy", status: "Active", ver: "2.0", owner: "John Doe", body: "Old copy",
        versions: [{ ver: "2.1", status: "Draft", body: "Unapproved draft" }, { ver: "2.0", status: "Published", body: "  Approved text.\n" }] },
      { id: "P-T2", name: "Member view", status: "Active", ver: "1.0", owner: "John Doe", body: "Text sent to a member" },
      { id: "P-T3", name: "No text yet", status: "Active", ver: "1.0", owner: "John Doe" },
    ];
    expect(publishedText("P-T1")).toBe("Approved text.");
    expect(publishedText("P-T2")).toBe("Text sent to a member");
    expect(publishedText("P-T3")).toBe("");
    expect(publishedText("P-NONE")).toBe("");
  });
});
