import { afterEach, describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup as html } from "react-dom/server";
vi.mock("next/router", () => ({ useRouter: () => ({ events: { on: () => undefined, off: () => undefined }, asPath: "/", pathname: "/", push: async () => true }) }));
vi.mock("@/services/audits", async (orig) => ({ ...(await orig<typeof import("@/services/audits")>()), inAuditorScope: () => true }));
import { LayerProvider } from "@/components/shell/LayerProvider";
import { DATA } from "@/lib/data";
import { appStore } from "@/lib/store";
import { ControlDetail } from "@/features/controls/ControlDetail";

/* BP-007: a hand-set Pass that lost its evidence while an engagement holds the control frozen says so on the control's page, to the company
   and never to its external auditor. Demonstration data only. */
type Held = { id: string; backingLost?: string };
const c = DATA.controls[0] as unknown as Held;
afterEach(() => { delete c.backingLost; appStore.set({ role: "admin" }); });
const page = (role: string) => { appStore.set({ role }); return html(<LayerProvider><ControlDetail id={c.id} /></LayerProvider>); };

describe("a Pass held during an audit, on the control's page", () => {
  it("is explained to the company, not to the auditor, and only while it is held", () => {
    expect(page("admin")).not.toContain("Held during an audit");
    c.backingLost = "evidence EV-210 was deleted";
    expect(page("admin")).toContain("Held during an audit: evidence EV-210 was deleted.");
    const seen = page("auditor"); expect(seen).toContain(c.id); expect(seen).not.toContain("EV-210");
  });
});
