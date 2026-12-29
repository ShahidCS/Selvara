import { describe, expect, it } from "vitest";
import { NOT_OPEN_TEXT, whyNotOpen } from "@/lib/outsiderPage";

describe("why a page for people outside the company did not open", () => {
  it("only a refused or ended link is gone; a refusal for now and a connection that failed say so", () => {
    expect([400, 401, 404, 410].map(whyNotOpen)).toEqual(["gone", "gone", "gone", "gone"]); expect(whyNotOpen(403)).toBe("notnow");
    expect([0, 408, 409, 429, 500, 502, 503].every((s) => whyNotOpen(s) === "retry")).toBe(true);
  });
  it("says nothing about the company or its account", () => { expect(JSON.stringify(NOT_OPEN_TEXT)).not.toMatch(/suspend|clos|billing|account/i); });
});
