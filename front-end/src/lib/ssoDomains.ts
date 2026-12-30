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

/* "Single sign-on required: Everyone" (owner decision 2026-12-29; SOD_MATRIX section 38): every active member must be in a verified domain when it
   comes into force, and while it is in force nobody outside them is invited, added or let back in. The server decides (server/sso/enforce.ts). */
export interface OutsidePerson { name: string; email: string }
/** The most people a refusal names; it counts the others. */
export const OUTSIDE_NAMED = 20;
const listed = (people: readonly OutsidePerson[]) => `${people.slice(0, OUTSIDE_NAMED).map((p) => `${p.name} (${p.email})`).join(", ")}${people.length > OUTSIDE_NAMED ? ` and ${people.length - OUTSIDE_NAMED} more` : ""}`;
/** Why "Everyone" cannot be required while these members are outside the verified domains, or null. `named` false: how many, not who (for
 *  Selvara platform staff). */
export function outsideBlock(people: readonly OutsidePerson[], named = true): string | null {
  const n = people.length; if (!n) return null;
  const who = named ? `: ${listed(people)}` : "";
  return `${n} active member${n === 1 ? " is" : "s are"} outside ${named ? "your" : "the company's"} verified domains and could not sign in${who}. ${named ? "V" : "The company can v"}erify their domain, give them an account at a verified domain or end their membership first, or choose "People in the verified domains".`;
}
/** Why a verified domain cannot be removed while "Everyone" is required and these members are in no other verified domain, or null. */
export const domainInUse = (domain: string, people: readonly OutsidePerson[]): string | null => (people.length
  ? `${domain} cannot be removed while single sign-on is required for everyone: ${people.length} active member${people.length === 1 ? "" : "s"} could not sign in without it: ${listed(people)}. Give them an account at another verified domain or end their membership first, or choose "People in the verified domains".` : null);
/** Why an address outside the verified domains cannot be invited, added or let back in while "Everyone" is set. `paused`: the plan does not
 *  include single sign-on now, or the requirement waits after its return. */
export const outsideLater = (email: string, paused = false) => paused ? `This company requires single sign-on for everyone. The requirement is paused now, and ${email} is outside its verified domains, so this person could not sign in once it applies again. Use an address at a verified domain, or stop requiring single sign-on first.` : `This company requires single sign-on for everyone, and ${email} is outside its verified domains, so this person could not sign in. Use an address at a verified domain, verify theirs, or require single sign-on only for people in the verified domains.`;
/** The same for the person who opens an invitation sent before it came into force. */
export const outsideInvited = (company: string) => `${company} now requires single sign-on for everyone, and this invitation is for an address outside its verified domains. Ask a company admin of ${company} what to do next; you do not need to do anything here.`;
