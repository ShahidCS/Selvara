import { beforeEach, describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup as html } from "react-dom/server";
vi.mock("next/router", () => ({ useRouter: () => ({ events: { on: () => undefined, off: () => undefined }, asPath: "/", pathname: "/", push: async () => true }) }));
vi.mock("@/lib/rbac", async (orig) => ({ ...(await orig<typeof import("@/lib/rbac")>()), API_ON: true }));
import { LayerProvider } from "@/components/shell/LayerProvider";
import { WS_AUDIT } from "@/lib/audit";
import { appStore, setModState } from "@/lib/store";
import { g4Meta } from "@/services/ws";
import AuditLogModule from "@/features/auditlog/AuditLogModule";
import { chainStatus, linkState } from "@/features/auditlog/services/auditlog";

/* The audit log's integrity is what the last verification found: nothing is called intact before a check, and a check speaks for the entries it
   read, not for those added since. Production's screens over synthetic entries. */
const entry = (seq: number) => ({ seq, at: "2027-01-15 09:07", atMs: Date.UTC(2027, 0, 15, 9, 7), actor: "Jordan Avery", action: "test.created", target: `T-${seq}`, cat: "Control", hash: `${seq}`.padStart(64, "a"), prev: `${seq - 1}`.padStart(64, "a") });
const last = (x: Partial<ReturnType<typeof g4Meta.get>["auditlog"]>) => g4Meta.set({ auditlog: { firstBad: null, verifiedAt: null, packages: [], ...x } });
beforeEach(() => { WS_AUDIT.length = 0; WS_AUDIT.push(...([1, 2, 3, 4, 5].map(entry) as unknown as typeof WS_AUDIT)); last({}); appStore.set({ role: "admin" }); });
const page = () => { setModState("auditlog.view", "chain"); return html(<LayerProvider><AuditLogModule /></LayerProvider>).replace(/<!-- -->/g, ""); };

describe("chain integrity on the screens", () => {
  it("says that it is not verified yet until a check has run", () => {
    expect(chainStatus()).toEqual({ state: "unchecked", checked: 0, since: 5 });
    expect(WS_AUDIT.map((l, i) => linkState(l, i))).toEqual(Array(5).fill("unchecked"));
    const seen = page(); expect(seen).toContain("Not verified yet"); expect(seen).not.toMatch(/Chain intact|>Intact|Sealed</);
  });
  it("after a check says how many entries it read and how many were added since", () => {
    last({ verifiedAt: "2027-01-15 09:08", verifiedBy: "Jordan Avery", checked: 3 });
    expect(chainStatus()).toEqual({ state: "intact", checked: 3, since: 2 });
    expect(WS_AUDIT.map((l, i) => linkState(l, i))).toEqual(["sealed", "sealed", "sealed", "unchecked", "unchecked"]);
    const seen = page(); expect(seen).toContain("Chain intact"); expect(seen).toContain("3 entries checked, 2 added since"); expect(seen).toContain("Not checked yet");
  });
  it("a break that a check found stays a break", () => {
    last({ verifiedAt: "2027-01-15 09:08", checked: 4, firstBad: 3 });
    expect(chainStatus()).toMatchObject({ state: "broken" });
    expect(WS_AUDIT.map((l, i) => linkState(l, i))).toEqual(["sealed", "sealed", "broken", "broken", "unchecked"]);
    expect(page()).toContain("Chain broken");
  });
  it("a check whose number of entries is not known vouches for no single entry", () => {
    last({ verifiedAt: "2027-01-15 09:08" });
    expect(chainStatus()).toEqual({ state: "intact", checked: null, since: null });
    expect(linkState(WS_AUDIT[0], 0)).toBe("unchecked");
  });
});
