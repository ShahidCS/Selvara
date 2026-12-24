import { afterEach, describe, expect, it } from "vitest";
import { codeFor, forgetSecrets, realAccount } from "./signinHelper";
import { completeSignIn, openMagicLink, requestMagicLink, resetMembers, resetSignInState, signOut } from "@/lib/session";
import { appStore } from "@/lib/store";
import { resetAcct } from "@/lib/accountSecurity";
import { resetIpGuard } from "@/lib/ipGuard";
import { MAGIC_BAD, MAGIC_LINK } from "@/lib/magicLink";

/* CONTROLS AUTH-30 in the demonstration build (the browser runs the checks; the production rule is tested in magicLink.test.ts). */
const PW = "Lantern-orbit-Quince-71"; const EMAIL = "alex.kim@company.example";
afterEach(() => { forgetSecrets(); resetAcct(); resetSignInState(); signOut(false); resetMembers(); resetIpGuard(false); appStore.set({ role: "super" }); });

describe("sign-in links in the demonstration build", () => {
  it("replaces the password, not the second step, and works once", async () => {
    await realAccount("Alex Kim", EMAIL, PW);
    const { token } = requestMagicLink(EMAIL);
    const st = openMagicLink(token); expect(st).toEqual(expect.objectContaining({ step: "mfa", method: "totp" }));
    expect(appStore.get().signedIn).toBe(false); // the link alone signs nobody in
    await expect(completeSignIn(st.ticket, "000000")).rejects.toThrow(/not correct/);
    await completeSignIn(st.ticket, await codeFor(EMAIL)); expect(appStore.get().signedIn).toBe(true);
    expect(() => openMagicLink(token)).toThrow(MAGIC_BAD);
  });
  // A Company Admin gets no link either. In this build the only admins are shared demo accounts (a real account always joins as Member),
  // so the admin rule itself is tested on the server (magicLink.test.ts).
  it("answers the same for an unknown address and a shared demo account (the admin persona included), whose link leads nowhere", () => {
    for (const e of ["nobody@company.example", "jordan.avery@demo.selvara.test"]) { const { token } = requestMagicLink(e); expect(token).toMatch(/^[0-9a-f]{64}$/); expect(() => openMagicLink(token)).toThrow(MAGIC_BAD); }
  });
  it("a new link ends the one before it, and requests are limited per person", async () => {
    await realAccount("Alex Kim", EMAIL, PW);
    const first = requestMagicLink(EMAIL).token; const second = requestMagicLink(EMAIL).token;
    expect(() => openMagicLink(first)).toThrow(MAGIC_BAD); expect(openMagicLink(second).step).toBe("mfa");
    requestMagicLink(EMAIL); const over = requestMagicLink(EMAIL).token; // the fourth in an hour: answered, not issued
    expect(MAGIC_LINK.MAX_PER_HOUR).toBe(3); expect(() => openMagicLink(over)).toThrow(MAGIC_BAD);
  });
});
