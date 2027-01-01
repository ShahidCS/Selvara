import { describe, expect, it } from "vitest";
import { SECOND_STEP_FIRST } from "@/lib/vendorPage";
import { body } from "./companyFixture";
import { LEAD, VendorCompany } from "./vendorFixture";
import { NOT_OPEN_TEXT, whyNotOpen } from "@/lib/outsiderPage";

describe("why a page for people outside the company did not open", () => {
  it("only a refused or ended link is gone; a refusal for now and a connection that failed say so", () => {
    expect([400, 401, 404, 410].map((s) => whyNotOpen(s))).toEqual(["gone", "gone", "gone", "gone"]); expect(whyNotOpen(403)).toBe("notnow");
    expect([0, 408, 409, 429, 500, 502, 503].every((s) => whyNotOpen(s) === "retry")).toBe(true);
  });
  it("a session that still needs its second step opens from the link in the email again", async () => {
    expect(whyNotOpen(403, SECOND_STEP_FIRST)).toBe("gone"); const c = await VendorCompany.start(); const token = c.token();
    await c.portal("POST", "verify-email", { token, email: LEAD }); const half = (await c.portal("POST", "verify-code", { token, email: LEAD, code: c.code() })).cookies![0].split(";")[0].split("=")[1];
    const r = await c.portal("GET", "questionnaire", {}, half); expect([r.status, whyNotOpen(r.status, body<{ code?: string }>(r).code)]).toEqual([403, "gone"]);
    c.dir.companies.get(c.id)!.status = "Suspended"; const shut = await c.portal("GET", "questionnaire", {}, half); expect([shut.status, whyNotOpen(shut.status, body<{ code?: string }>(shut).code)]).toEqual([403, "notnow"]);
  });
  it("says nothing about the company or its account", () => { expect(JSON.stringify(NOT_OPEN_TEXT)).not.toMatch(/suspend|clos|billing|account/i); });
});
