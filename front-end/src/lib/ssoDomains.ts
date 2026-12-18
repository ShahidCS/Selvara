/* SSO phase S1 (docs/architecture/SSO_SCIM_PLAN.md section 4.1; migration 0040): a company proves it owns an email domain before single sign-on
   or SCIM may use it. Shared by the server (the rules) and Settings › Single sign-on (the same checks before sending). The server also refuses
   disposable domains (server/disposable.ts) and, through the database, a domain another company has already verified. */
import { isDomain, isWebmail } from "./emailDomains";

export type DomainStatus = "Pending" | "Verified" | "Unverified";
export interface CompanyDomain {
  id: string; domain: string; /** The value the TXT record must hold (random, made by the server). */ challenge: string; status: DomainStatus;
  createdBy: string; createdAt: number; verifiedAt: number | null; lastCheckAt: number | null; /** Failed re-checks in a row while Verified. */ failures: number;
}

/** The most domains one company may list. */
export const MAX_COMPANY_DOMAINS = 20;
/** A verified domain is checked again when its last check is this old (scheduler job 22, daily). */
export const RECHECK_DAYS = 7;
/** Failed re-checks in a row that unverify a domain (the admins are told). */
export const UNVERIFY_AFTER = 3;
/** The plans single sign-on and SCIM come with (owner decision D1, 2026-12-18). */
export const SSO_PLANS: readonly string[] = ["Professional", "Enterprise"];
export const SSO_PLAN_REFUSED = "Single sign-on and verified domains come with the Professional and Enterprise plans. Change the plan in Billing first.";

/** The DNS name of the TXT record that proves ownership. */
export const challengeHost = (domain: string) => `_selvara-challenge.${domain}`;
/** The value the record holds: a prefix (so it is recognisable among other TXT records) and the company's random value. */
export const challengeValue = (challenge: string) => `selvara-domain-verification=${challenge}`;

/** The domain as typed (any case, an optional leading @ or trailing dot) in the stored form. */
export const normalDomain = (input: unknown) => (typeof input === "string" ? input.trim().toLowerCase().replace(/^@/, "").replace(/\.$/, "") : "");

/** Why the company cannot add this domain, or null. `listed`: the domains it already has (any status). */
export function domainClaimBlock(domain: string, listed: readonly string[]): string | null {
  if (!domain) return "Enter a domain, for example acme.example.";
  if (!isDomain(domain)) return `"${domain.slice(0, 60)}" is not an email domain (for example acme.example).`;
  if (isWebmail(domain)) return `${domain} is a public email provider, not your company's own domain.`;
  if (listed.includes(domain)) return `${domain} is already listed.`;
  if (listed.length >= MAX_COMPANY_DOMAINS) return `List at most ${MAX_COMPANY_DOMAINS} domains. Remove one you no longer use first.`;
  return null;
}

/** Whether the TXT records found (each a list of strings, joined as DNS splits long values) hold the expected value. */
export const txtProves = (records: readonly (readonly string[])[], challenge: string) => records.some((r) => r.join("").trim() === challengeValue(challenge));

/** Whether a verified domain is due for its weekly re-check at `now`. */
export const recheckDue = (d: Pick<CompanyDomain, "status" | "lastCheckAt" | "verifiedAt">, now: number) =>
  d.status === "Verified" && now - (d.lastCheckAt ?? d.verifiedAt ?? 0) >= RECHECK_DAYS * 86_400_000;

/** Whether an email address is in one of the company's verified domains (exactly, not a subdomain: each subdomain is verified on its own). */
export const inVerifiedDomain = (email: string, domains: readonly Pick<CompanyDomain, "domain" | "status">[]) => {
  const d = email.trim().toLowerCase().split("@").pop()!.replace(/\.$/, "");
  return domains.some((x) => x.status === "Verified" && x.domain === d);
};
