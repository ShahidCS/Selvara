import { vi } from "vitest";

/* Every unit test draws the same authenticator secrets, in the same order, in every run. A code that was just used is refused, and two codes of
   one random secret are equal about once in a million; across the whole suite that would stop a run now and then for no fault. */
vi.mock("@/lib/totp", async (original) => {
  const real = await original<typeof import("@/lib/totp")>(); const { createHash } = await import("node:crypto"); let n = 0;
  return { ...real, newSecret: () => real.base32Encode(new Uint8Array(createHash("sha256").update(`unit-test-secret-${n++}`).digest().subarray(0, real.TOTP.SECRET_BYTES))) };
});
