import { describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup as html } from "react-dom/server";
import { BOX, OVER } from "@/components/kit/StepUp";
import { tourFit } from "@/components/kit/Tour";
import { KpiTile } from "@/components/ui";
import { ApiAdminLog } from "@/features/adminlog/ApiAdminLog";
import { Repair } from "@/features/platformsecurity/ApiJobs";

/* Release 0.7.0 review: what a short, narrow or zoomed window must still show. vitest runs without a DOM, so these check the styles that make it
   so; the sizes themselves (683x325, 390x500) were measured in Chromium. */
vi.mock("@/hooks/useLayer", () => ({ useLayer: () => ({ toast: () => {}, openModal: () => {} }), LayerFoot: ({ children }: { children: React.ReactNode }) => <div>{children}</div> }));
vi.mock("@/components/shell/LayerProvider", () => ({ LayerFoot: ({ children }: { children: React.ReactNode }) => <div>{children}</div> }));
vi.mock("next/router", () => ({ useRouter: () => ({ query: {}, pathname: "/admin/[...slug]", asPath: "/admin/adminlog", push: () => {}, events: { on: () => {}, off: () => {} } }) }));

describe("short and narrow screens", () => {
  it("the confirmation prompt scrolls and is centred by its margins, so nothing above or below the window is out of reach", () => {
    expect(OVER).toMatchObject({ position: "fixed", overflow: "auto" }); expect(OVER).not.toHaveProperty("placeItems"); expect(BOX.margin).toBe("auto");
  });
  it("the tour bubble is never taller than the window and scrolls when it has no arrow", () => {
    expect(tourFit(false)).toEqual({ maxHeight: "calc(100dvh - 32px)", overflowY: "auto" }); expect(tourFit(true).overflowY).toBeUndefined();
  });
  it("a KPI caption that is cut can be read in full", () => {
    const text = "Not closed or accepted (includes in review); 12 on the register";
    expect(html(<KpiTile label="Open risks" value={3} caption={text} />)).toContain(`<div class="kpi-cap" title="${text}">${text}</div>`);
    expect(html(<KpiTile label="Open risks" value={3} />)).toContain('<div class="kpi-cap"></div>');
  });
  it("the platform log's header buttons wrap", () => {
    expect(html(<ApiAdminLog />)).toMatch(/<div class="r" style="flex-wrap:wrap"[^>]*><button[^>]*>.*?Check an export/);
  });
});
describe("recording the repair of an audit chain", () => {
  it("offers no way to accept a loss, and says what happens when the entry cannot be restored", () => {
    const m = html(<Repair x={{ scope: "s", companyRef: "acme-eu", n: 3, reason: "entry", at: 0, pending: false }} close={() => {}} />);
    expect(m).not.toMatch(/loss|accept/i); expect(m).toContain("is recorded as broken again"); expect(m).toMatch(/stays failed until the platform(&#x27;|')s owner decides/);
  });
});
