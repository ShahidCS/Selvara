/* Server-only. SSO phase S2: SAML 2.0 through Supabase Auth (docs/architecture/SSO_SCIM_PLAN.md sections 3, 4.2 and 4.3; CONTROLS AUTH-26). Draft
   for security review.
   - Supabase Auth is the SAML service provider: it parses the identity provider's metadata, signs the requests, checks the signature, the
     audience, the recipient and the time window of every assertion, and keeps each request id for one response. Selvara never parses an
     assertion. Each company's provider is registered through Supabase Auth's admin API (`/auth/v1/admin/sso/providers`) with the server's
     service key, with a dedicated scope: its own ACS URL and entity id, so one company's identity provider cannot answer for another.
   - Sign-in is the code flow only (PKCE, S256): `POST /auth/v1/sso` with the provider id returns the identity provider's address; Supabase sends
     the browser back to Selvara's callback with a code, which only the holder of the verifier (this server) can exchange. A response the identity
     provider sends unasked (IdP-initiated) gets no code and fails at the callback.
   - After the exchange Selvara reads the identity Supabase made for the assertion (`sso:<provider id>`: issuer, subject, email, names, mapped
     attributes), signs that Supabase session out and deletes the Supabase account it was made for: Supabase keeps a separate account for every SSO
     identity (it never links them to the person's own), Selvara links the identity itself (connection.ts) and keeps one id per person.
   - Unverified until the S0 spike (plan section 10): that Supabase refuses unsigned assertions and replays, the NameID formats, and the ACS and
     entity addresses of a dedicated scope (derived here from the Auth URL, as Supabase's code derives them). */
import { createHash, randomBytes, X509Certificate } from "node:crypto";
import { issuerBlock, type OidcIdentity } from "./oidc";

export class SamlError extends Error {}
export interface SamlProvider { providerId: string; idpEntityId: string; acsUrl: string; spEntityId: string; /** The metadata Supabase holds (it refreshes a metadata URL's copy itself). */ metadataXml: string }
export interface SamlInput { metadataUrl?: string; metadataXml?: string }
/** What a sign-in returned: the identity, and the Supabase account and session it was carried in (signed out and deleted by the broker). */
export interface SamlBroker {
  register(p: SamlInput): Promise<SamlProvider>;
  update(providerId: string, p: SamlInput): Promise<SamlProvider>;
  get(providerId: string): Promise<SamlProvider | null>;
  remove(providerId: string): Promise<void>;
  /** The identity provider's address for the browser (SP-initiated, PKCE S256). */
  start(providerId: string, redirectTo: string, codeChallenge: string): Promise<string>;
  /** Exchanges the code for the identity of this provider, then signs the Supabase session out and deletes its account. */
  exchange(providerId: string, code: string, verifier: string, keep: (userId: string) => Promise<boolean>): Promise<OidcIdentity>;
}

export const SAML_XML_MAX = 256 * 1024;
/** The attributes Selvara asks Supabase to keep (names as Entra ID, Okta, Google and the SAML OID profile send them). The email has Supabase's own
 *  fallbacks too; `amr` carries the identity provider's sign-in methods (Entra ID sends `authnmethodsreferences`), for `sso.mfa = idp`. */
export const SAML_ATTRIBUTES = { keys: {
  email: { names: ["http://schemas.xmlsoap.org/ws/2005/05/identity/claims/emailaddress", "urn:oid:0.9.2342.19200300.100.1.3", "email", "mail", "Email"] },
  name: { names: ["http://schemas.microsoft.com/identity/claims/displayname", "urn:oid:2.16.840.1.113730.3.1.241", "displayName", "name"] },
  given_name: { names: ["http://schemas.xmlsoap.org/ws/2005/05/identity/claims/givenname", "urn:oid:2.5.4.42", "givenName", "firstName", "first_name"] },
  family_name: { names: ["http://schemas.xmlsoap.org/ws/2005/05/identity/claims/surname", "urn:oid:2.5.4.4", "sn", "surname", "lastName", "last_name"] },
  amr: { names: ["http://schemas.microsoft.com/claims/authnmethodsreferences", "amr", "authnmethodsreferences"], array: true },
} } as const;
/** Sign-in methods that mean a second factor was used (RFC 8176 values, and Entra ID's claim URI). */
const MFA_METHODS = ["mfa", "multipleauthn", "http://schemas.microsoft.com/claims/multipleauthn", "otp", "hwk", "swk", "sms", "fido", "face", "fpt", "iris", "retina"];
export const samlMfa = (amr: unknown) => (Array.isArray(amr) ? amr : typeof amr === "string" ? [amr] : []).some((x) => typeof x === "string" && MFA_METHODS.includes(x.trim().toLowerCase()));

/** Why this metadata cannot be used (null: send it to Supabase, which parses it). Selvara only screens it: one identity provider, no DTD. */
export function metadataBlock(xml: string): string | null {
  if (!xml.trim()) return "Paste the identity provider's metadata XML, or give its metadata URL.";
  if (Buffer.byteLength(xml) > SAML_XML_MAX) return "The metadata is larger than 256 KB. Give its metadata URL instead.";
  if (/<!DOCTYPE|<!ENTITY/i.test(xml)) return "The metadata must not contain a DOCTYPE or entities.";
  if (!/<(?:[\w-]+:)?EntityDescriptor[\s>]/.test(xml) || !/<(?:[\w-]+:)?IDPSSODescriptor[\s>]/.test(xml)) return "This is not an identity provider's SAML metadata (no EntityDescriptor with an IDPSSODescriptor).";
  return null;
}
/** The metadata URL: https on port 443 with a host name, as an OpenID Connect issuer (Supabase fetches it, not Selvara; a query is allowed). */
export function metadataUrlBlock(raw: string): string | null {
  let u: URL; try { u = new URL(raw); } catch { return "Enter the metadata URL as an https address."; }
  if (u.hash) return "The metadata URL has no fragment.";
  return issuerBlock(`${u.origin}${u.pathname}`) ? "Enter the metadata URL as an https address with a host name, on port 443." : null;
}
/** The certificates in the metadata, soonest expiry first (for the notices at 30 and 7 days). Unreadable ones are left out. */
export function certificatesOf(xml: string): { notAfter: number; subject: string }[] {
  const out: { notAfter: number; subject: string }[] = [];
  for (const m of xml.matchAll(/<(?:[\w-]+:)?X509Certificate>([^<]{100,20000})<\/(?:[\w-]+:)?X509Certificate>/g)) {
    try { const c = new X509Certificate(Buffer.from(m[1].replace(/\s+/g, ""), "base64")); out.push({ notAfter: Date.parse(c.validTo), subject: c.subject.split("\n").find((l) => l.startsWith("CN="))?.slice(3) ?? "" }); }
    catch { /* not a certificate */ }
  }
  return out.filter((c) => Number.isFinite(c.notAfter)).sort((a, b) => a.notAfter - b.notAfter);
}
/** PKCE for the code flow: the verifier stays on the server. */
export function pkce() { const verifier = randomBytes(48).toString("base64url"); return { verifier, challenge: createHash("sha256").update(verifier).digest("base64url") }; }

/** The identity in a Supabase user that came through this provider (Supabase: provider `sso:<id>`, identity_data = the mapped claims). */
export function identityOfUser(user: { identities?: { provider?: string; identity_data?: Record<string, unknown> }[] }, providerId: string): OidcIdentity {
  const ids = user.identities ?? []; const id = ids.find((x) => x.provider === `sso:${providerId}`);
  if (!id || ids.some((x) => x.provider !== `sso:${providerId}`)) throw new SamlError("The single sign-on answer came from another connection.");
  const c = id.identity_data ?? {}; const custom = (c.custom_claims ?? {}) as Record<string, unknown>;
  const s = (v: unknown) => (typeof v === "string" ? v.trim().slice(0, 320) : "");
  return { issuer: s(c.iss), subject: s(c.sub), email: s(c.email).toLowerCase(), emailVerified: null, name: s(c.name) || s(custom.name), givenName: s(c.given_name), familyName: s(c.family_name),
    mfa: samlMfa(custom.amr ?? c.amr), authTime: null };
}

/* ---------------- Supabase Auth ---------------- */
type Env = { url: string; anonKey: string; serviceKey: string };
type Raw = { id?: string; saml?: { entity_id?: string; metadata_xml?: string } };
const TIMEOUT = 10_000;
/** The addresses of a provider with a dedicated scope (Supabase: `<auth URL>/sso/<id>/saml/acs` and `/saml/metadata`, the entity id). */
export const spOf = (authUrl: string, providerId: string) => { const base = `${authUrl.replace(/\/+$/, "")}/auth/v1/sso/${providerId}/saml`; return { acsUrl: `${base}/acs`, spEntityId: `${base}/metadata` }; };

export class SupabaseSaml implements SamlBroker {
  constructor(private env: Env) {}
  private async call(path: string, init: { method: string; body?: unknown; key?: "service" | "anon"; bearer?: string }): Promise<{ status: number; json: Record<string, unknown> }> {
    const key = init.key === "anon" ? this.env.anonKey : this.env.serviceKey;
    let res: Response;
    try {
      res = await fetch(`${this.env.url.replace(/\/+$/, "")}/auth/v1${path}`, { method: init.method, redirect: "error", signal: AbortSignal.timeout(TIMEOUT),
        headers: { apikey: key, authorization: `Bearer ${init.bearer ?? key}`, ...(init.body ? { "content-type": "application/json" } : {}) }, body: init.body ? JSON.stringify(init.body) : undefined });
    } catch { throw new SamlError("Selvara could not reach its sign-in service. Try again."); }
    const text = await res.text(); let json: Record<string, unknown> = {}; try { json = text ? JSON.parse(text) as Record<string, unknown> : {}; } catch { /* not JSON */ }
    return { status: res.status, json };
  }
  /** Supabase's message for a refused metadata is the admin's to read (it names what is wrong); anything else stays generic. */
  private refused(r: { status: number; json: Record<string, unknown> }, what: string): never {
    const msg = String(r.json.msg ?? r.json.message ?? r.json.error_description ?? "");
    if ((r.status === 400 || r.status === 422) && msg) throw new SamlError(`The sign-in service refused the metadata: ${msg.slice(0, 200)}`);
    throw new SamlError(`Selvara could not ${what} (sign-in service ${r.status}).`);
  }
  private provider(raw: Raw): SamlProvider {
    const id = String(raw.id ?? ""); if (!/^[0-9a-f-]{36}$/i.test(id) || !raw.saml?.entity_id) throw new SamlError("The sign-in service answered without a provider.");
    return { providerId: id, idpEntityId: raw.saml.entity_id, metadataXml: raw.saml.metadata_xml ?? "", ...spOf(this.env.url, id) };
  }
  private body(p: SamlInput) { return p.metadataUrl ? { metadata_url: p.metadataUrl } : { metadata_xml: p.metadataXml }; }
  async register(p: SamlInput) {
    const r = await this.call("/admin/sso/providers", { method: "POST", body: { type: "saml", ...this.body(p), attribute_mapping: SAML_ATTRIBUTES, dedicated_scope: true } });
    if (r.status !== 200 && r.status !== 201) this.refused(r, "register the identity provider"); return this.get(String(r.json.id)).then((x) => x ?? this.provider(r.json as Raw));
  }
  async update(providerId: string, p: SamlInput) {
    const r = await this.call(`/admin/sso/providers/${encodeURIComponent(providerId)}`, { method: "PUT", body: { ...this.body(p), attribute_mapping: SAML_ATTRIBUTES } });
    if (r.status !== 200) this.refused(r, "update the identity provider"); return (await this.get(providerId)) ?? this.provider(r.json as Raw);
  }
  async get(providerId: string) {
    const r = await this.call(`/admin/sso/providers/${encodeURIComponent(providerId)}`, { method: "GET" });
    if (r.status === 404) return null; if (r.status !== 200) this.refused(r, "read the identity provider"); return this.provider(r.json as Raw);
  }
  async remove(providerId: string) {
    const r = await this.call(`/admin/sso/providers/${encodeURIComponent(providerId)}`, { method: "DELETE" });
    if (r.status !== 200 && r.status !== 204 && r.status !== 404) this.refused(r, "remove the identity provider");
  }
  async start(providerId: string, redirectTo: string, codeChallenge: string) {
    const r = await this.call("/sso", { method: "POST", key: "anon", body: { provider_id: providerId, redirect_to: redirectTo, skip_http_redirect: true, code_challenge: codeChallenge, code_challenge_method: "s256" } });
    const url = typeof r.json.url === "string" ? r.json.url : "";
    if (r.status !== 200 || !url.startsWith("https://")) throw new SamlError("Selvara could not start single sign-on with the identity provider.");
    return url;
  }
  async exchange(providerId: string, code: string, verifier: string, keep: (userId: string) => Promise<boolean>) {
    const r = await this.call("/token?grant_type=pkce", { method: "POST", key: "anon", body: { auth_code: code, code_verifier: verifier } });
    const access = typeof r.json.access_token === "string" ? r.json.access_token : ""; const user = r.json.user as { id?: string; identities?: { provider?: string; identity_data?: Record<string, unknown> }[] } | undefined;
    if (r.status !== 200 || !access || !user?.id) throw new SamlError("The identity provider's answer could not be verified. Start again.");
    try { return identityOfUser(user, providerId); }
    finally {
      await this.call("/logout?scope=global", { method: "POST", key: "anon", bearer: access }).catch(() => undefined);
      // only the account Supabase made for this SSO identity: never one a Selvara person signs in with
      if (!(await keep(user.id))) await this.call(`/admin/users/${encodeURIComponent(user.id)}`, { method: "DELETE" }).catch(() => undefined);
    }
  }
}
