/* Server-only. SSO phase S2b: OpenID Connect relying party for one company's identity provider (docs/architecture/SSO_SCIM_PLAN.md section 4.2;
   decision D2; the owner approved `openid-client` on 2026-12-18). Selvara is the relying party: authorization code flow with PKCE (S256), a
   `state` bound to the browser and a `nonce`; the library checks the ID token's signature against the provider's keys (JWKS), its issuer,
   audience, expiry, issue time and nonce. Draft for security review.
   Defences against server-side request forgery, because the issuer URL comes from a company admin: https on port 443 only, no IP literal, no
   internal names (lib/security isSafeWebhookUrl); every address the host resolves to must be public, and the connection is pinned to the
   checked address (no second lookup, so no DNS rebinding); redirects are never followed; answers over 1 MB or slower than 10 seconds fail.
   The discovered configuration (and its keys) is kept in memory for at most an hour. Tokens are never stored or logged. */
import { createHash } from "node:crypto";
import { lookup } from "node:dns/promises";
import { request } from "node:https";
import * as oidc from "openid-client";
import { isSafeWebhookUrl } from "@/lib/security";
import { privateAddress } from "../ws/webhooks";

/** The network the relying party uses (the library's custom fetch); tests use a stand-in for the identity provider. */
export type OidcFetch = (url: string, init: { method: string; headers: Record<string, string>; body?: unknown; signal?: AbortSignal; redirect?: string }) => Promise<Response>;
export class OidcError extends Error {}
const MAX_BYTES = 1024 * 1024; const TIMEOUT_MS = 10_000; const CACHE_MS = 3600_000;

/** Why an issuer URL is not acceptable (null: it is). */
export function issuerBlock(raw: string): string | null {
  if (!isSafeWebhookUrl(raw)) return "Enter the issuer as an https address, for example https://login.example.com/tenant-id/v2.0.";
  const u = new URL(raw); if (u.port && u.port !== "443") return "The issuer must use port 443.";
  if (/^\d+\.\d+\.\d+\.\d+$/.test(u.hostname)) return "The issuer must be a host name, not an IP address.";
  if (u.search || u.hash) return "The issuer has no query or fragment.";
  // SSO phase S6: Microsoft's shared endpoints accept every Microsoft tenant (or personal accounts); only the company's own tenant is accepted
  if (u.hostname === "login.microsoftonline.com" && /^\/(common|organizations|consumers|\{tenantid\}|%7btenantid%7d)(\/|$)/i.test(u.pathname))
    return "Use your own Microsoft Entra tenant's issuer, https://login.microsoftonline.com/<tenant id>/v2.0, not common, organizations or consumers.";
  return null;
}

/** Production network: resolve, refuse private addresses, pin, no redirects, size and time limits. */
export const pinnedFetch: OidcFetch = async (raw, init) => {
  const url = new URL(raw);
  if (url.protocol !== "https:" || (url.port && url.port !== "443")) throw new OidcError("The identity provider must be reached over https on port 443.");
  const host = url.hostname.replace(/\.$/, "");
  let addrs: { address: string; family: number }[];
  try { addrs = await lookup(host, { all: true, verbatim: true }); } catch { throw new OidcError("The identity provider's host name does not resolve."); }
  if (!addrs.length || addrs.some((a) => privateAddress(a.address))) throw new OidcError("The identity provider resolves to a private or reserved address.");
  const body = init.body === undefined || init.body === null ? undefined : typeof init.body === "string" ? init.body : init.body instanceof URLSearchParams ? init.body.toString() : String(init.body);
  return new Promise<Response>((resolve, reject) => {
    const req = request({
      host: addrs[0].address, family: addrs[0].family === 6 ? 6 : 4, servername: url.hostname, port: 443, path: `${url.pathname}${url.search}`, method: init.method, timeout: TIMEOUT_MS,
      headers: { ...init.headers, host: url.host, "user-agent": "Selvara-SSO/1", ...(body !== undefined ? { "content-length": String(Buffer.byteLength(body)) } : {}) },
    }, (res) => {
      const parts: Buffer[] = []; let n = 0;
      res.on("data", (c: Buffer) => { n += c.length; if (n > MAX_BYTES) { req.destroy(new Error("too large")); return; } parts.push(c); });
      res.on("end", () => {
        clearTimeout(deadline); const h = new Headers();
        for (const [k, v] of Object.entries(res.headers)) if (v !== undefined) h.set(k, Array.isArray(v) ? v.join(", ") : v);
        resolve(new Response(Buffer.concat(parts), { status: res.statusCode ?? 502, headers: h }));
      });
    });
    const deadline = setTimeout(() => req.destroy(new Error("timed out")), TIMEOUT_MS);
    req.on("timeout", () => req.destroy(new Error("timed out")));
    req.on("error", (e) => { clearTimeout(deadline); reject(new OidcError(/too large/.test(e.message) ? "The identity provider's answer is too large." : "The identity provider did not answer in time.")); });
    init.signal?.addEventListener("abort", () => req.destroy(new Error("timed out")));
    req.end(body);
  });
};

export interface OidcClientInput { issuer: string; clientId: string; clientSecret: string }
const cache = new Map<string, { at: number; config: oidc.Configuration }>();
const keyOf = (c: OidcClientInput) => createHash("sha256").update(`${c.issuer}|${c.clientId}|${c.clientSecret}`).digest("hex");
/** The provider's configuration from its discovery document (its issuer must match exactly), cached for an hour. */
export async function configOf(c: OidcClientInput, net: OidcFetch, now: number): Promise<oidc.Configuration> {
  const k = keyOf(c); const hit = cache.get(k); if (hit && now - hit.at < CACHE_MS) return hit.config;
  try {
    const config = await oidc.discovery(new URL(c.issuer), c.clientId, { client_secret: c.clientSecret, id_token_signed_response_alg: "RS256" }, oidc.ClientSecretPost(c.clientSecret),
      { [oidc.customFetch]: net as unknown as oidc.CustomFetch, timeout: TIMEOUT_MS / 1000 });
    config[oidc.customFetch] = net as unknown as oidc.CustomFetch; config.timeout = TIMEOUT_MS / 1000;
    oidc.enableNonRepudiationChecks(config); // the ID token's signature is checked against the provider's keys (not only TLS)
    if (cache.size > 500) cache.clear();
    cache.set(k, { at: now, config }); return config;
  } catch (e) { throw new OidcError(e instanceof OidcError ? e.message : "Selvara could not read the identity provider's discovery document at this issuer."); }
}
/** Forgets a connection's configuration (after it changed or was disabled). */
export const forgetConfig = (c: OidcClientInput) => cache.delete(keyOf(c));

/** What the sign-in keeps between the start and the callback (never sent to the browser except `state`). */
export interface OidcStart { url: string; state: string; nonce: string; verifier: string }
export async function startOf(config: oidc.Configuration, redirectUri: string, loginHint?: string): Promise<OidcStart> {
  const verifier = oidc.randomPKCECodeVerifier(); const state = oidc.randomState(); const nonce = oidc.randomNonce();
  const url = oidc.buildAuthorizationUrl(config, {
    redirect_uri: redirectUri, scope: "openid email profile", response_type: "code", state, nonce,
    code_challenge: await oidc.calculatePKCECodeChallenge(verifier), code_challenge_method: "S256", ...(loginHint ? { login_hint: loginHint } : {}),
  });
  return { url: url.href, state, nonce, verifier };
}

/** The checked identity from the ID token. `mfa`: the provider says a second factor was used (amr names one). */
export interface OidcIdentity { issuer: string; subject: string; email: string; emailVerified: boolean | null; name: string; givenName: string; familyName: string; mfa: boolean; authTime: number | null;
  /** SSO phase S6: Google's `hd` claim, the Google Workspace domain of the account (empty for other providers and for SAML). */ hostedDomain?: string }
/** Google's issuer is shared by every Google account, so a Google connection needs the Workspace domain claim (`hd`). */
export const GOOGLE_ISSUER = "https://accounts.google.com";
const MFA_AMR = ["mfa", "otp", "hwk", "swk", "sms", "fpt", "face", "iris", "retina", "pin", "sc"];
/** Exchanges the code (PKCE, state and nonce checked by the library with the ID token) and reads the identity. */
export async function finishOf(config: oidc.Configuration, callbackUrl: string, s: { state: string; nonce: string; verifier: string }): Promise<OidcIdentity> {
  let claims: oidc.IDToken | undefined;
  try {
    const tokens = await oidc.authorizationCodeGrant(config, new URL(callbackUrl), { pkceCodeVerifier: s.verifier, expectedState: s.state, expectedNonce: s.nonce, idTokenExpected: true });
    claims = tokens.claims();
  } catch (e) { throw new OidcError(e instanceof OidcError ? e.message : "The identity provider's answer could not be verified. Try again, or ask your admin to test the connection."); }
  if (!claims) throw new OidcError("The identity provider sent no ID token.");
  const txt = (v: unknown, max = 200) => (typeof v === "string" ? v.trim().slice(0, max) : "");
  const amr = Array.isArray(claims.amr) ? claims.amr.map((x) => String(x).toLowerCase()) : [];
  return {
    issuer: String(claims.iss), subject: txt(claims.sub, 255), email: txt(claims.email, 320).toLowerCase(), emailVerified: typeof claims.email_verified === "boolean" ? claims.email_verified : null,
    name: txt(claims.name), givenName: txt(claims.given_name, 100), familyName: txt(claims.family_name, 100),
    mfa: amr.some((x) => MFA_AMR.includes(x)) || /mfa|multi/i.test(txt(claims.acr)), authTime: typeof claims.auth_time === "number" ? claims.auth_time * 1000 : null,
    hostedDomain: txt(claims.hd, 253).toLowerCase(),
  };
}
