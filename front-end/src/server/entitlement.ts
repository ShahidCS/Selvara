/* Server-only. What a company's plan includes, read from its billing account (the platform's own records, platstore.ts, migration 0010). Read
   before any workspace unit of work (connGuard.ts). No account: nothing beyond the base product (deny by default). */
import { SSO_PLANS } from "@/lib/ssoDomains";
import type { Account } from "./billing";
import { MemoryPlatStore, type PlatStore } from "./platstore";
import type { Deps } from "./types";

const pstoreOf = (d: Deps): PlatStore => (d.pstore ??= new MemoryPlatStore(d.store));

/** The company's billing account, or null when it has none. `a`: the acting member of that company. */
export async function billingAccountOf(d: Deps, a: { tenantId: string; id: string }): Promise<Account | null> {
  const accounts = await pstoreOf(d).company(a.tenantId, a.id, d.now(), (v) => v.list<Account>("billing-account"));
  return accounts[0]?.data ?? null;
}

/** SSO and SCIM (owner decision D1): the company's plan is Professional or Enterprise, active or in its trial. */
export const ssoEntitled = (acc: Account | null) => !!acc && SSO_PLANS.includes(acc.plan) && (acc.status === "Active" || acc.status === "Trial");
