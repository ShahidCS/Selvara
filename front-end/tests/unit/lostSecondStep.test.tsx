import { afterEach, describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { LostHelp } from "@/features/auth/LostSecondStep";
import { HELP_ARTICLES } from "@/data/helpArticles";
import { body, world } from "./identityHarness";

/* "Lost your authenticator and recovery codes?" on the two-step page (SOD_MATRIX section 4): the same words for everybody, and a support address
   only when the operator published one. Synthetic address only. */
afterEach(() => { delete process.env.SUPPORT_CONTACT_EMAIL; });
describe("the way back without an authenticator or recovery codes", () => {
  it("gives everybody the published support address, signed in or not, and none when it is missing or malformed", async () => {
    const x = world(); const robin = await x.member("robin@north.example", "Robin Vale", [x.NORTH, "admin"]);
    const ask = async (cookie?: string) => body<{ email: string | null }>(await x.plain("GET", "auth/support-contact", {}, cookie)).email;
    expect(await ask()).toBeNull();
    process.env.SUPPORT_CONTACT_EMAIL = " help@support.example.test "; expect([await ask(), await ask(robin.cookie)]).toEqual(["help@support.example.test", "help@support.example.test"]);
    for (const bad of ["not an address", "a@b.example\nBcc: c@d.example", "javascript:alert(1)"]) { process.env.SUPPORT_CONTACT_EMAIL = bad; expect(await ask(), bad).toBeNull(); }
  });
  it("sends a member to a company admin and an admin to support, with the address or the company's agreement", () => {
    const none = renderToStaticMarkup(<LostHelp email={null} />); const some = renderToStaticMarkup(<LostHelp email="help@support.example.test" />);
    for (const h of [none, some]) { expect(h).toContain("Ask a company admin"); expect(h).toContain("contact Selvara support"); }
    expect(none).toContain("agreement with Selvara"); expect(none).not.toContain("@"); expect(some).toContain('href="mailto:help@support.example.test"');
  });
  it("has a help article that names no address", () => {
    const a = HELP_ARTICLES.find((x) => x.id === "lost-authenticator")!; const text = a.body.flat().join(" ");
    expect(text).toMatch(/second person approves/); expect(text).not.toMatch(/@/);
  });
});
