import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { GovernanceFacts } from "@/components/kit/serverRequests";
import { GOVERNANCE, governanceDiff } from "@/lib/governance";

const [a, b] = GOVERNANCE;
describe("what a request about a company's tier and locks changes", () => {
  const diff = governanceDiff({ tier: "standard", locks: { [a.key]: "Agreed in the contract" } }, { tier: "regulated", locks: { [b.key]: "Required by the regulator" } });
  it("names each lock with its reason, the released ones and both tiers", () => {
    expect(diff).toEqual({ from: "standard", to: "regulated", locks: [{ label: b.label, area: b.area, reason: "Required by the regulator", isNew: true }], released: [a.label] });
    expect(governanceDiff({ tier: "standard", locks: { "old.key": "x" } }, { tier: "standard", locks: {} }).released).toEqual(["old.key"]); // a setting that no longer exists
  });
  it("is shown to the approver before the decision", () => {
    const html = renderToStaticMarkup(<GovernanceFacts g={diff} />); for (const t of ["Standard → ", "Regulated", "Required by the regulator", "New lock", "Lock removed: "]) expect(html).toContain(t);
  });
});
