import { describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { SetupForm } from "@/features/integrations/ProdIntegrations";

/* The set-up form of a connector that needs a provider's sign-in: the sign-in counts for an hour, and is offered again after a request that was
   not approved. Synthetic data only. */
vi.mock("@/hooks/useLayer", () => ({ useLayer: () => ({ toast: () => undefined, openModal: () => undefined, close: () => undefined }) }));
const conn = (o: object) => ({ id: "INT-1", provider: "github", name: "GitHub", status: "Not approved", instructions: [], fields: [], config: {}, ...o });
const html = (o: object) => renderToStaticMarkup(<SetupForm c={conn(o)} />); const verified = (fresh: boolean) => ({ at: "2027-01-15 09:00", by: "Jordan Avery", fresh });
const verify = { label: "Sign in with GitHub", url: "https://github.com/login/oauth/authorize" }; const test = (h: string) => /<button class="btn btn-primary"( disabled="")?>/.exec(h)?.[1];
describe("the set-up form of a connection that was not approved", () => {
  it("an old sign-in is not shown as confirmed: sign in again first, then test", () => {
    const h = html({ verify, verified: verified(false) }); expect(h).toContain("Confirm again"); expect(h).not.toContain("Organisation confirmed"); expect(h).toContain(`href="${verify.url}"`); expect(test(h)).toBe(' disabled=""');
  });
  it("one within the hour counts; while a request waits nothing asks for a sign-in", () => {
    const h = html({ verify, verified: verified(true) }); expect(h).toContain("Organisation confirmed"); expect(test(h)).toBeUndefined();
    const w = html({ status: "Pending approval", verified: verified(false) }); expect(w).toContain("Organisation confirmed"); expect(w).toContain("Waiting for approval"); expect(w).not.toContain("Confirm again");
  });
});
