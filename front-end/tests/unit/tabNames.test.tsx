import { beforeEach, describe, expect, it, vi } from "vitest";
const at = vi.hoisted(() => ({ path: "/", named: [] as (readonly [string | null | undefined, string | undefined])[] }));
vi.mock("next/router", () => ({ useRouter: () => ({ events: { on: () => undefined, off: () => undefined }, asPath: at.path, pathname: at.path, push: async () => true }) }));
vi.mock("@/lib/recordName", async (orig) => ({ ...(await orig<typeof import("@/lib/recordName")>()), useNameRecord: (param: string | null, name?: string) => { at.named.push([param, name]); } }));
import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { LayerProvider } from "@/components/shell/LayerProvider";
import { appStore, setModState } from "@/lib/store";
import AccessModule from "@/features/access/AccessModule";
import { ApiBilling } from "@/features/billing/ApiBilling";
import { ApiCustomers } from "@/features/customers/ApiCustomers";
import { ApiTeam } from "@/features/team/ApiTeam";
import TeamModule from "@/features/team/TeamModule";

/* A page with tabs that have their own address names the tab it shows for the breadcrumb and the browser title (lib/recordName.ts), also after
   another tab was chosen, which does not change the address. */
const shown = (path: string, key: string, view: string, page: ReactNode) => { at.path = path; at.named = []; setModState(key, view); renderToStaticMarkup(<LayerProvider>{page}</LayerProvider>); return at.named.at(-1); };
beforeEach(() => { appStore.set({ role: "admin" }); });

describe("the name of a tab with its own address", () => {
  it("is the tab's label, and follows the tab that is shown: Team & Rules in production and in the demonstration, and Access", () => {
    expect(shown("/ws/team/requests", "team.api.view", "requests", <ApiTeam />)).toEqual(["requests", "Requests"]); expect(shown("/ws/team/requests", "team.api.view", "duties", <ApiTeam />)).toEqual(["requests", "Duties"]);
    expect(shown("/ws/team/scim", "team.api.view", "scim", <ApiTeam />)).toEqual(["scim", "Provisioning"]); expect(shown("/ws/team/sso", "team.api.view", "sso", <ApiTeam />)).toEqual(["sso", "Single sign-on"]);
    expect(shown("/ws/team/exports", "team.view", "vendors", <TeamModule />)).toEqual(["exports", "Vendor rules"]);
    expect(shown("/ws/access/requests", "access.view", "requests", <AccessModule />)).toEqual(["requests", "Access requests"]); expect(shown("/ws/access/requests", "access.view", "inventory", <AccessModule />)).toEqual(["requests", "Account inventory"]);
  });
  it("in the Admin Console: Customers & Usage and Billing", () => {
    appStore.set({ role: "super" });
    expect(shown("/admin/customers/requests", "customers.api.view", "requests", <ApiCustomers param="requests" />)).toEqual(["requests", "Requests"]); expect(shown("/admin/customers/requests", "customers.api.view", "closures", <ApiCustomers param="requests" />)).toEqual(["requests", "Closures"]);
    expect(shown("/admin/billing/plans", "billing.api.view", "plans", <ApiBilling param="plans" />)).toEqual(["plans", "Plan requests"]); expect(shown("/admin/billing/plans", "billing.api.view", "ledger", <ApiBilling param="plans" />)).toEqual(["plans", "Ledger"]);
  });
});
