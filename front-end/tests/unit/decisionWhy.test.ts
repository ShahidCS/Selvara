import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Approval } from "@/lib/approvals";
import { NOT_ELIGIBLE_WHY } from "@/lib/rules";

/* Decision buttons follow the server's answer in production (each pending request carries why its reader cannot decide it) and the engine's own
   check in the demonstration. Synthetic people only. */
const ask = (over: object = {}) => ({ id: "AP-1", kind: "issue.close", title: "Close ISS-1", requestedBy: "Ana Silva", payload: {}, needs: 1, approverRoles: ["admin", "owner"], forbid: [], approvals: [], status: "Pending",
  createdAt: Date.now(), expiresAt: Date.now() + 3600_000, domain: "ws", ...over }) as unknown as Approval;
const load = async (mode?: "http") => {
  vi.resetModules(); if (mode) { vi.stubEnv("NEXT_PUBLIC_API_MODE", mode); vi.stubEnv("NEXT_PUBLIC_API_BASE_URL", "https://api.example.test"); }
  const { appStore } = await import("@/lib/store"); appStore.set({ role: "admin", who: mode ? "Jordan Avery" : undefined } as never);
  return (await import("@/lib/decisionWhy")).decisionWhy;
};
beforeEach(() => { vi.unstubAllEnvs(); }); afterEach(() => { vi.unstubAllEnvs(); vi.resetModules(); });

describe("why a decision button is off", () => {
  it("production: the server's answer for this person, whatever their role alone would say", async () => {
    const why = await load("http");
    expect(why(ask({ block: NOT_ELIGIBLE_WHY }))).toBe(NOT_ELIGIBLE_WHY);
    expect(why(ask({ block: null, approverRoles: ["owner"] }))).toBeNull(); // by duty
    expect(why(ask({ block: null, expiresAt: Date.now() - 1 }))).toMatch(/expired/); // ran out since it was read
    expect(why(ask())).toBeNull(); expect(why(ask({ approverRoles: ["owner"] }))).toMatch(/can approve/); // no answer came: the engine's check
  });
  it("the demonstration: the engine's check", async () => {
    const why = await load(); expect(why(ask({ block: NOT_ELIGIBLE_WHY }))).toBeNull(); expect(why(ask({ approverRoles: ["owner"] }))).toMatch(/can approve/);
  });
});
