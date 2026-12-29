import { describe, expect, it, vi } from "vitest";
vi.mock("next/router", () => ({ useRouter: () => ({ events: { on: () => undefined, off: () => undefined }, asPath: "/", pathname: "/", push: async () => true }) }));
import { renderToStaticMarkup as html } from "react-dom/server";
import { elevationLock, ELEVATE_TEXT, ServerElevationBanner, SUPPORT_READ_ONLY } from "@/components/kit/admin/ServerElevation";
import { RequestsLink, REQUESTED_TEXT } from "@/components/kit/admin/PlatformRequests";
import { TOURS } from "@/data/tours/admin";
import { VARIANTS } from "@/data/tours/variants/support";
import { HELP_ARTICLES } from "@/data/helpArticles";
import { opensFor } from "@/features/help/opensFor";
import { recordNameOf } from "@/lib/recordName";
import { MFA_EFFECTS } from "@/services/mfa";
import { endedText } from "@/services/support";
import { compose } from "@/server/mail";

/* What the Admin Console and the Help centre say to each role. Synthetic names only. */
const state = (over: object) => ({ el: null, canElevate: true, loaded: true, locked: true, reload: () => undefined, ...over });

describe("words for the role that reads them", () => {
  it("a locked change tells a super admin to elevate and support that it only reads", () => {
    expect(elevationLock(state({}))).toBe(ELEVATE_TEXT); expect(elevationLock(state({ canElevate: false }))).toBe(SUPPORT_READ_ONLY); expect(elevationLock(state({ locked: false }))).toBeUndefined();
  });
  it("the banner says what support does on a page where it does more than read", () => {
    const own = html(<ServerElevationBanner s={state({ canElevate: false })} support="You can ask for an MFA reset here." />); expect(own).toContain("You can ask for an MFA reset here."); expect(own).not.toMatch(/Read-only|browse only|Elevate/);
    expect(html(<ServerElevationBanner s={state({ canElevate: false })} />)).toContain("Support accounts browse only");
    expect(html(<ServerElevationBanner s={state({})} support="You can ask for an MFA reset here." />)).toMatch(/Read-only.*Elevate to make changes/);
  });
  it("platform requests are named by the menu item and tab that hold them, with a link", () => {
    expect(REQUESTED_TEXT).toMatch(/in Customers & Usage, Requests$/); expect(html(<RequestsLink />)).toBe('<a href="/admin/customers/requests">Customers &amp; Usage, Requests</a>');
  });
  it("an MFA reset says that passkeys are removed too: the form and both tours", () => {
    expect(MFA_EFFECTS.join(" ")).toMatch(/passkeys/); for (const steps of [TOURS.mfa.steps, VARIANTS.mfa.steps]) expect(steps.find((x) => x.title === "What a reset does")!.body).toContain("authenticators, recovery codes and passkeys are removed");
  });
  it("a support session that is over says who or what ended it", () => {
    const e = { id: "s1", company: { ref: "northwind", name: "Northwind Test" } }; expect(endedText({ ...e, why: "company" })).toMatch(/^Northwind Test ended this access\./); expect(endedText({ ...e, why: "time" })).toMatch(/ran out\./);
  });
  it("a record is named by its name, never by a technical id", () => {
    const id = "f0000000-0000-4000-8000-000000000001"; expect(recordNameOf(id, { param: id, name: "Northwind Test" })).toBe("Northwind Test");
    expect(recordNameOf(id, null)).toBeNull(); expect(recordNameOf(id, { param: "other", name: "Contoso Test" })).toBeNull(); expect(recordNameOf("plans", null)).toBe("plans"); expect(recordNameOf(null, null)).toBeNull();
  });
});

describe("a help article's button", () => {
  const opens = (role: string) => HELP_ARTICLES.filter((a) => a.open && opensFor(role, a.open.href)).map((a) => a.open!.href);
  it("leads only to pages the role opens; the person's account and the Help centre are everybody's", () => {
    expect([...new Set(opens("billing"))].sort()).toEqual(["/auth/delegation", "/auth/security", "/help/ask", "/ws/billingws", "/ws/work?tab=tasks"]);
    expect(opens("admin")).toContain("/ws/overview"); for (const staff of ["super", "support"]) expect(opens(staff).filter((h) => h.startsWith("/ws/"))).toEqual([]);
  });
  it("the billing article and the invoice email name both roles that see invoices", () => {
    expect(HELP_ARTICLES.find((a) => a.id === "billing")!.body[0]).toMatch(/^Company Admins and Billing admins see invoices/);
    expect(compose("blair@northwind.example", { t: "invoice", id: "INV-1", amount: "100.00 USD", due: "2027-01-31", link: "https://app.example.test/ws/billingws", resent: false }).text).toContain("Your Company Admins and Billing admins can see it and pay it in Selvara");
  });
});
