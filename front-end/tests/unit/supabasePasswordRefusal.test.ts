import { beforeEach, describe, expect, it, vi } from "vitest";

/* GAP-075: the Supabase adapter turns Supabase Auth's weak-password refusal into a PasswordRefused on both calls that set a password (create a
   user, update a user), and leaves every other Supabase error an UpstreamError (a 500 the operator diagnoses). supabase-js is replaced by a
   stub whose admin calls answer what each test says; its error classes are the real ones. */
const admin = vi.hoisted(() => ({ createUser: vi.fn(), updateUserById: vi.fn() }));
vi.mock("@supabase/supabase-js", async (orig) => ({ ...(await orig<typeof import("@supabase/supabase-js")>()), createClient: () => ({ auth: { admin } }) }));

import { AuthApiError, AuthWeakPasswordError } from "@supabase/supabase-js";
import { SupabaseAuth } from "@/server/supabase";
import { PasswordRefused, UpstreamError } from "@/server/errors";

const sb = new SupabaseAuth({ url: "https://project.example.test", anonKey: "anon-placeholder", serviceKey: "service-placeholder" });
const pwned = () => new AuthWeakPasswordError("Password is known to be weak and easy to guess, please choose a different one.", 422, ["pwned"]);
beforeEach(() => { admin.createUser.mockReset(); admin.updateUserById.mockReset(); });

describe("GAP-075: the Supabase adapter", () => {
  it("create user: a breached password is a PasswordRefused, not an UpstreamError", async () => {
    admin.createUser.mockResolvedValue({ data: { user: null }, error: pwned() });
    const e = await sb.createUser("john.doe@acme.example", "Harbour-lantern-Plum-93", "John Doe").catch((x: unknown) => x);
    expect(e).toBeInstanceOf(PasswordRefused); expect((e as PasswordRefused).breached).toBe(true);
  });
  it("set password: the same", async () => {
    admin.updateUserById.mockResolvedValue({ data: { user: null }, error: pwned() });
    const e = await sb.setPassword("00000000-0000-4000-8000-000000000001", "Harbour-lantern-Plum-93").catch((x: unknown) => x);
    expect(e).toBeInstanceOf(PasswordRefused);
    expect(admin.updateUserById).toHaveBeenCalledWith("00000000-0000-4000-8000-000000000001", { password: "Harbour-lantern-Plum-93" });
  });
  it("any other refusal stays an UpstreamError with Supabase's code", async () => {
    admin.updateUserById.mockResolvedValue({ data: { user: null }, error: new AuthApiError("Password cannot be longer than 72 characters", 400, "validation_failed") });
    const e = await sb.setPassword("00000000-0000-4000-8000-000000000001", "x").catch((x: unknown) => x);
    expect(e).toBeInstanceOf(UpstreamError); expect([(e as UpstreamError).step, (e as UpstreamError).code]).toEqual(["auth.set-password", "validation_failed"]);
    admin.createUser.mockResolvedValue({ data: { user: null }, error: new AuthApiError("A user with this email address has already been registered", 422, "email_exists") });
    expect(await sb.createUser("john.doe@acme.example", "Lantern-orbit-Quince-71", "John Doe").catch((x: unknown) => x)).toBeInstanceOf(UpstreamError);
  });
  it("a success is unchanged", async () => {
    admin.createUser.mockResolvedValue({ data: { user: { id: "00000000-0000-4000-8000-000000000002" } }, error: null });
    expect(await sb.createUser("john.doe@acme.example", "Lantern-orbit-Quince-71", "John Doe")).toBe("00000000-0000-4000-8000-000000000002");
  });
});
