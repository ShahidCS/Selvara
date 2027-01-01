import { expect, it } from "vitest";
import { body, world } from "./identityHarness";

/* Everybody platform staff may reset is on the list, however many there are; only the look at their authenticator is limited. Synthetic people. */
it("lists every company admin, past the number whose authenticator is looked up", async () => {
  const x = world(); const sam = await x.staff("sam@platform.example", "Sam Hayes", "support"); const n = 320;
  for (let i = 0; i < n; i++) { const id = `a0000000-0000-4000-8000-${String(i).padStart(12, "0")}`; const email = `admin${i}@northwind.example`;
    await x.store.insertProfile({ id, email, person: `Admin ${String(i).padStart(3, "0")}`, status: "Active", requestedAt: x.w.clock }); x.dir.addMember(i < n - 1 ? x.NORTH : x.CONTOSO, id, "admin"); }
  const got = body<{ admins: { person: string; company: string; mfa: string }[] }>(await x.call("GET", "admin/mfa", {}, sam.cookie)).admins;
  expect(got).toHaveLength(n); expect(got.filter((a) => a.mfa === "Not checked")).toHaveLength(n - 300); expect(got.some((a) => a.person === "Admin 319" && a.company === "Contoso Test")).toBe(true);
});
