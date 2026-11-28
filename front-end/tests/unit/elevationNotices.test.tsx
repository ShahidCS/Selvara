import { afterEach, describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup as html } from "react-dom/server";
import { appStore } from "@/lib/store";
import { approvals } from "@/lib/approvals";
import { ELEVATE_TEXT, endElevation, startElevation, type ElevationView } from "@/lib/elevation";
import { adminDecisionsFor, notificationsFor } from "@/lib/notifications";
import { financeRequest } from "@/features/billing/services/billing-admin";
import { requestHeldDecision } from "@/features/rates/services/rates";
import { ELEV_WARN_MS, ElevationChip, elevationWarning } from "@/components/kit/admin/ElevationChip";
import { READ_ONLY_TEXT, useGate } from "@/components/kit/admin/ElevateGate";

/* UI review v0.4, item A7 "Show elevation and four-eyes requests where people look" (findings E2-1, E2-2, E2-5, E2-7). vitest runs without a DOM:
   components are rendered to markup, and the elevation state the chip shows is stubbed (lib/elevation.ts itself is covered by elevation.test.ts). */
const stub = vi.hoisted(() => ({ view: null as unknown }));
vi.mock("@/lib/elevation", async (orig) => {
  const real = await orig<typeof import("@/lib/elevation")>();
  return { ...real, useElevation: () => (stub.view as ElevationView | null) ?? real.useElevation() };
});
vi.mock("@/hooks/useLayer", () => ({ useLayer: () => ({ toast: () => {} }) }));

const as = (role: string) => appStore.set({ role });
const MIN = 60_000;
const view = (o: Partial<ElevationView>): ElevationView => ({
  active: true, until: Date.UTC(2026, 10, 28, 14, 38), reason: "Investigating a billing dispute", remainingMs: 27 * MIN + 13_000, canElevate: true,
  last: null, ticket: "SEC-1234", request: () => ({ ok: false, why: "active" }), end: () => true, ...o,
});
afterEach(() => { stub.view = null; endElevation("ended"); approvals.set({ list: [] }); as("super"); });

describe("elevation chip in the top bar (E2-1)", () => {
  it("shows label, ticket, time left and End while elevated; the timer is not a live region", () => {
    stub.view = view({});
    const m = html(<ElevationChip />);
    expect(m).toContain('role="group"'); expect(m).toContain('aria-label="Elevated session"');
    expect(m).toContain(">Elevated<"); expect(m).toContain("SEC-1234");
    expect(m).toMatch(/role="timer" aria-live="off">27:13/);
    expect(m).toContain('aria-label="End elevation"'); expect(m).toContain(">End<");
    expect(m).not.toMatch(/aria-live="(polite|assertive)"|role="(status|alert)"/); // nothing in the chip is announced on its own
  });
  it("changes label and icon in the last five minutes (never colour alone), and is gone when not elevated", () => {
    stub.view = view({ remainingMs: 4 * MIN });
    const m = html(<ElevationChip />);
    expect(m).toContain(">Ending soon<"); expect(m).toContain('data-warn=""');
    stub.view = view({ active: false });
    expect(html(<ElevationChip />)).toBe("");
  });
});

describe("five-minute warning (E2-2)", () => {
  const until = Date.UTC(2026, 10, 28, 14, 38);
  it("is due from five minutes before the end, and says when", () => {
    expect(elevationWarning(until, ELEV_WARN_MS + 1)).toBeNull();
    expect(elevationWarning(until, ELEV_WARN_MS)).toBe("Your elevated session ends in 5 minutes, at 14:38 UTC. Finish your change now: open forms stay open.");
    expect(elevationWarning(until, 30_000)).toContain("ends in 1 minute,");
  });
  it("is not due without a live elevation", () => {
    expect(elevationWarning(null, 60_000)).toBeNull();
    expect(elevationWarning(until, 0)).toBeNull();
  });
});

describe("support sees no Elevate prompt it cannot use (E2-7)", () => {
  function Locked() { const g = useGate(); return <button disabled={g.locked} title={g.title}>Onboard customer</button>; }
  it("a role that can never elevate gets a plain read-only note; a super admin gets the elevate prompt", () => {
    as("support"); const sup = html(<Locked />);
    expect(sup).toContain(`title="${READ_ONLY_TEXT}"`); expect(sup).not.toContain("Elevate");
    as("super"); expect(html(<Locked />)).toContain(`title="${ELEVATE_TEXT}"`);
  });
});

describe("the bell lists the four-eyes requests the viewer can decide (E2-5)", () => {
  const approvalIds = (role: string) => { as(role); return notificationsFor(role, "admin").filter((n) => n.kind === "approval").map((n) => n.id); };
  const elevate = () => { as("super"); expect(startElevation("super", "Investigating a billing dispute", 15, "FIN-1234").ok).toBe(true); };

  it("the seeded MFA reset reaches its named approver only", () => {
    expect(approvalIds("super")).toContain("ap:AP-S108"); // named approver: Dana Whitfield
    expect(approvalIds("super2")).not.toContain("ap:AP-S108"); // Riley Quinn cannot decide it
    expect(approvalIds("support")).toEqual([]); // support never decides
  });
  it("a write-off reaches the second super admin, never the requester or support", async () => {
    elevate();
    const r = await financeRequest({ kind: "writeoff", cid: "cust-102", invId: "INV-2026-120", amount: 524370, reason: "Customer insolvent, written off under the credit policy", ticket: "FIN-1234" });
    if (r.outcome !== "pending") throw new Error("a write-off always needs a second approver");
    const id = `ap:${r.approval.id}`;
    expect(approvalIds("super")).not.toContain(id);
    expect(approvalIds("support")).not.toContain(id);
    expect(approvalIds("super2")).toContain(id);
    const n = notificationsFor("super2", "admin").find((x) => x.id === id)!;
    expect(n.path).toBe("/admin/billing/cust-102"); expect(n.status).toBe("Awaiting decision"); expect(n.icon).toBe("billing");
  });
  it("a held-rate release reaches the second super admin and opens Rates", async () => {
    elevate();
    const a = await requestHeldDecision("GB", true, "Feed spike checked against two published sources", "OPS-1234");
    expect(approvalIds("super")).not.toContain(`ap:${a.id}`);
    expect(approvalIds("super2")).toContain(`ap:${a.id}`);
    as("super2"); expect(adminDecisionsFor("super2").find((x) => x.a.id === a.id)?.path).toBe("/admin/rates");
  });
  it("lists nothing for a role other than the signed-in one", () => {
    as("super2"); expect(adminDecisionsFor("super")).toEqual([]);
  });
});
