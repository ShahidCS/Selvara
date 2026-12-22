/* Server-only. Reads the server configuration from the environment (set in Vercel, never in the repository). Missing values, or a demonstration
   build, -> the API is off (503). */
import type { Deps } from "./types";
import { SupabaseAuth, SupabaseStore } from "./supabase";
import { SupabaseSaml } from "./sso/saml";
import { dbFromEnv } from "./db";
import { PgDirectory } from "./directory";
import { PgPlatform } from "./platform";
import { PgSupport } from "./support";
import { PgHelpDesk } from "./helpdesk";
import { PgCspReports } from "./cspReport";
import { SupabaseFileStore } from "./ws/files";
import { PgWsStore } from "./ws/store";
import { claudeFromEnv } from "./claude";
import { httpsHookSender } from "./ws/webhooks";
import { PgPlatStore } from "./platstore";
import { stripeFromEnv } from "./billing";
import { scannerFromEnv } from "./upload/scanner";

let cached: Deps | null | undefined;
/** Names of the variables the API needs. Values are secrets except the URLs. DATABASE_URL (as selvara_app, with DATABASE_CA_CERT for TLS) is
 *  required since sessions belong to a company: roles come from memberships, which only the database role bound by row level security reads
 *  (docs/guides/SUPABASE.md section 4b). Without it, or with a value that does not parse, the whole API answers 503 (fails closed). */
export const REQUIRED_ENV = ["SUPABASE_URL", "SUPABASE_ANON_KEY", "SUPABASE_SERVICE_ROLE_KEY", "SITE_URL", "SERVER_SECRET", "DATABASE_URL"] as const;
/** Whether this is the production build. SELVARA_BUILD_API_MODE is set by next.config.js `env` from NEXT_PUBLIC_API_MODE when the app is
 *  built, and Next.js writes its value into the server bundle: a demonstration build keeps the API off for good (the code that reads the
 *  server variables is not even in it), whatever variables its runtime is given. NEXT_PUBLIC_API_MODE itself is not used here: in server
 *  code it is read at run time, where Vercel does not set it. Vercel gives every preview in a project the same variables, so without this
 *  the demo preview would run a working API on the staging database (environment separation, CONTROLS PIPE-10). */
export const productionBuild = () => process.env.SELVARA_BUILD_API_MODE === "http";
export function deps(): Deps | null {
  if (cached !== undefined) return cached;
  if (!productionBuild()) { cached = null; return cached; }
  const e = process.env;
  if (REQUIRED_ENV.some((k) => !e[k]) || String(e.SERVER_SECRET).length < 32) { cached = null; return cached; }
  const site = new URL(String(e.SITE_URL));
  const env = { url: String(e.SUPABASE_URL), anonKey: String(e.SUPABASE_ANON_KEY), serviceKey: String(e.SUPABASE_SERVICE_ROLE_KEY) };
  let db: NonNullable<Deps["db"]>;
  try { db = dbFromEnv(String(e.DATABASE_URL), e.DATABASE_CA_CERT); } catch { cached = null; return cached; } // e.g. no CA certificate for a remote database
  const store = new SupabaseStore(env);
  const scan = scannerFromEnv(e); // WS5: SCANNER_URL, SCANNER_API_KEY, SCANNER_TIMEOUT_MS (optional; without it uploads record "Not scanned")
  cached = { scanner: scan.scanner, scannerState: scan.state, auth: new SupabaseAuth(env), saml: new SupabaseSaml(env), store, dir: new PgDirectory(db), plat: new PgPlatform(db), sup: new PgSupport(db), help: new PgHelpDesk(db), csp: new PgCspReports(db), ws: new PgWsStore(db, store), files: new SupabaseFileStore(env, e.EVIDENCE_BUCKET || undefined), site: { origin: site.origin, rpId: site.hostname }, secret: String(e.SERVER_SECRET), matchSecret: String(e.MATCH_KEY_SECRET ?? "").length >= 32 ? String(e.MATCH_KEY_SECRET) : undefined, now: Date.now, db, ai: claudeFromEnv(e), hooks: httpsHookSender, pstore: new PgPlatStore(db), payments: stripeFromEnv(e) ?? null };
  return cached;
}
/** The client address: from Vercel's own header when running on Vercel (a trusted proxy), otherwise the socket. Never from a header a client can set elsewhere. */
export function clientAddress(headers: Record<string, string | string[] | undefined>, socketIp: string | undefined): string {
  const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v)?.split(",")[0]?.trim();
  const ip = process.env.VERCEL ? one(headers["x-vercel-forwarded-for"]) || one(headers["x-real-ip"]) : undefined;
  return (ip || socketIp || "0.0.0.0").slice(0, 64);
}
