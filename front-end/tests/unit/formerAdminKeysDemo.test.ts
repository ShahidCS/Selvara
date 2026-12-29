import { afterEach, describe, expect, it } from "vitest";
import { appStore } from "@/lib/store";
import { approvals } from "@/lib/approvals";
import { CREATOR_LEFT } from "@/lib/apiKeys";
import { DATA } from "@/lib/data";
import { demoNoticesFor } from "@/lib/demoNotices";
import { WS_AUDIT } from "@/lib/audit";
import { ADMIN_ROLE, memberRole } from "@/lib/teamRoles";
import { API, createKey, endFormerAdminKeys } from "@/features/api/services/api";

/* The demonstration follows the server (adminsLeft.test.ts): the keys of an admin who stops being one end for good. Synthetic personas only. */
const as = (role: string) => appStore.set({ role });
afterEach(() => as("admin"));
describe("the keys of a former admin in the demonstration", () => {
  it("are revoked with their open requests, the reason stays with them, and the remaining admins are told once", async () => {
    as("admin"); const read = await createKey({ label: "Reporting", scope: "Read" }); const write = await createKey({ label: "Writer", scope: "Read/Write" }); expect(endFormerAdminKeys()).toBe(0);
    const me = API.keys.find((k) => k.id === read.id)!.requestedBy!; const p = DATA.people.find((x) => x.name === me)!; p.suspended = { at: Date.now(), reason: "Synthetic reason" };
    expect(endFormerAdminKeys()).toBe(2); expect(endFormerAdminKeys()).toBe(0);
    for (const id of [read.id, write.id]) expect(API.keys.find((k) => k.id === id)).toMatchObject({ status: "Revoked", endedWhy: CREATOR_LEFT });
    expect(approvals.get().list.find((a) => a.id === API.keys.find((k) => k.id === write.id)!.approvalId)!.status).toBe("Withdrawn");
    const others = DATA.people.filter((x) => memberRole(x) === ADMIN_ROLE && !x.suspended); expect(others.length).toBeGreaterThan(0);
    for (const o of others) expect(demoNoticesFor(o.name).filter((n) => /"Reporting"/.test(n.text))).toHaveLength(1); expect(demoNoticesFor(me).filter((n) => /revoked for good/.test(n.text))).toEqual([]);
    expect(WS_AUDIT.filter((e) => e.action === "api.key.revoked")).toHaveLength(2);
    delete p.suspended; expect(API.keys.find((k) => k.id === read.id)!.status).toBe("Revoked");
  });
});
