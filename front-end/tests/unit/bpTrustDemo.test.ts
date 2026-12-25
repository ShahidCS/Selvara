import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it } from "vitest";
import { appStore } from "@/lib/store";
import { DATA } from "@/lib/data";
import { TRUST, viewersOf } from "@/lib/trustData";
import { LegalLinks } from "@/components/kit/LegalLinks";
import { NdaReview } from "@/features/trust/TrustModals";
import { approveRequest, removeDocument, requestAccess, revokeViewer } from "@/features/trust/services/trust";

/* The demonstration follows the same Trust Center rules as the server (BP-034, BP-038), and the shared legal links (BP-022). Synthetic. */
const WHY = "Left the customer last week"; const WHO = { name: "Nia New", company: "Umbrella Test Ltd", relationship: "prospect" };
beforeEach(() => { appStore.set({ role: "admin" }); });

describe("demonstration: who is asking, and one viewer at a time", () => {
  it("a request needs a name, a company and a relationship; they reach the approver and the viewer", async () => {
    const n = TRUST.requests.length;
    await expect(requestAccess("nia@umbrella.example", "Vendor due diligence")).rejects.toThrow("Enter your full name.");
    await expect(requestAccess("nia@umbrella.example", "Vendor due diligence", { ...WHO, company: "" })).rejects.toThrow("Enter your company's name.");
    await expect(requestAccess("nia@umbrella.example", "Vendor due diligence", { ...WHO, relationship: "" })).rejects.toThrow("Choose your relationship"); expect(TRUST.requests).toHaveLength(n);
    await requestAccess("nia@umbrella.example", "Vendor due diligence", WHO); const stated = { name: "Nia New", org: "Umbrella Test Ltd", relationship: "prospect" };
    expect(TRUST.requests[0].stated).toEqual(stated); const pen = DATA.trust.findIndex((t) => /Penetration/.test(t.name));
    await approveRequest(TRUST.requests[0].id, [pen]); expect(viewersOf(TRUST.accounts.find((a) => a.domain === "umbrella.example")!)[0].stated).toEqual(stated);
  });
  it("taking back a document or revoking a viewer needs a reason and leaves the colleague alone", async () => {
    const i = TRUST.accounts.findIndex((a) => a.domain === "globex.example"); const of = (e: string) => viewersOf(TRUST.accounts[i]).find((p) => p.email === e);
    const lee = of("a.lee@globex.example")!; const [first, second] = lee.access!;
    await expect(removeDocument(i, lee, first, "short")).rejects.toThrow(/at least 10 characters/); await expect(removeDocument(i, lee, "Not shared", WHY)).rejects.toThrow(/not shared/);
    await removeDocument(i, lee, first, WHY); expect(of(lee.email)!.access).toEqual([second]); expect(of("r.ortiz@globex.example")!.access).toEqual([first, second]);
    await expect(revokeViewer(i, lee, "")).rejects.toThrow(/at least 10 characters/); appStore.set({ role: "viewer" }); await expect(revokeViewer(i, lee, WHY)).rejects.toThrow(); appStore.set({ role: "admin" });
    await revokeViewer(i, lee, WHY); expect(of(lee.email)).toBeUndefined(); expect(of("r.ortiz@globex.example")!.access).toEqual([first, second]); await expect(revokeViewer(i, lee, WHY)).rejects.toThrow(/no longer has access/);
  });
});

describe("shared parts", () => {
  it("legal links show nothing while empty, and each link once Legal supplies them", () => {
    expect(renderToStaticMarkup(createElement(LegalLinks))).toBe("");
    expect(renderToStaticMarkup(createElement(LegalLinks, { links: [{ label: "Privacy", href: "https://legal.example/privacy" }] }))).toContain('href="https://legal.example/privacy"');
  });
  it("the NDA approver reads each changed line in words, the start date and whether viewers accept again", () => {
    const html = renderToStaticMarkup(createElement(NdaReview, { current: { version: 1, text: "Same\nOld line" }, payload: { text: "Same\nNew line", starts: "2027-01-05", again: false } }));
    expect(html).toContain("Added: </span>New line"); expect(html).toContain("Removed: </span>Old line"); expect(html).toContain("Starts on 2027-01-05"); expect(html).toContain("Current acceptances stay valid"); expect(html).toContain("1 added, 1 removed"); expect(html).not.toContain("replaces the approved version");
    expect(renderToStaticMarkup(createElement(NdaReview, { current: { version: 1, text: "Same" }, payload: { text: "New", replaces: { starts: "2027-01-10", sha256: "x" } } }))).toContain("replaces the approved version that was to start on 2027-01-10"); // the approver is told
  });
});
