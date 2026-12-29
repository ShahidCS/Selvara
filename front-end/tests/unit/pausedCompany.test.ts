import { beforeEach, describe, expect, it } from "vitest";
import { COMPANY_PAUSED, NO_COMPANY } from "@/server/core";
import { body, error, PW, world, type World } from "./identityHarness";

/* Owner decision 2026-12-29: after a correct password, someone whose company is suspended or closing reads that access is paused and whom to
   contact, never why. Every other answer stays the same. */
let x: World;
beforeEach(() => { x = world(); });
const signIn = (email: string, password = PW) => x.call("POST", "auth/sign-in", { email, password });
const suspend = (id: string) => { x.dir.companies.get(id)!.status = "Suspended"; };

describe("signing in to a paused company", () => {
  it("says access is paused after a correct password, and nothing more to anybody else", async () => {
    await x.member("casey@northwind.example", "Casey Morgan", [x.NORTH, "admin"]); await x.person("robin@northwind.example", "Robin Vale", [x.NORTH, "employee"]); await x.person("noah@elsewhere.example", "Noah Kim");
    suspend(x.NORTH);
    for (const who of ["casey@northwind.example", "robin@northwind.example"]) {
      const r = await signIn(who); expect(r.status).toBe(409); expect(error(r)).toBe(COMPANY_PAUSED); expect(error(r)).toBe("Access to this company's workspace is paused. Contact Selvara support.");
      const wrong = await signIn(who, "Not-the-password-9"); expect(wrong.status).toBe(401); expect(error(wrong)).toBe("Email or password is incorrect.");
    }
    expect(error(await signIn("noah@elsewhere.example"))).toBe(NO_COMPANY);
  });
  it("says the same when the company is paused between the password and the second step", async () => {
    await x.member("casey@northwind.example", "Casey Morgan", [x.NORTH, "admin"]);
    const st = body<{ ticket: string }>(await signIn("casey@northwind.example")); suspend(x.NORTH);
    const r = await x.call("POST", "auth/sign-in/verify", { ticket: st.ticket, code: await x.code("casey@northwind.example") }); expect(r.status).toBe(409); expect(error(r)).toBe(COMPANY_PAUSED);
  });
  it("lets someone with another, active company in, and tells a former or suspended member nothing about the company", async () => {
    await x.person("dana@both.example", "Dana Whitfield", [x.NORTH, "employee"], [x.CONTOSO, "employee"]); await x.person("lee@northwind.example", "Lee Park", [x.NORTH, "employee"]);
    suspend(x.NORTH); expect((await signIn("dana@both.example")).status).toBe(200);
    x.dir.memberships.find((m) => m.tenantId === x.NORTH && m.role === "employee" && m.userId !== x.dir.memberships.find((n) => n.tenantId === x.CONTOSO)!.userId)!.status = "Removed";
    expect(error(await signIn("lee@northwind.example"))).toBe(NO_COMPANY);
  });
});
