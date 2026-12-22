/** @type {import('next').NextConfig} */
const isDev = process.env.NODE_ENV !== "production";
/* CSP violation reports go to the server (POST /api/csp-report, migration 0012), so only the production build (API mode http) asks for
 * them; the demonstration build has no server to receive them. */
const reporting = process.env.NEXT_PUBLIC_API_MODE === "http" && !isDev;
let apiOrigin = "";
try { if (process.env.NEXT_PUBLIC_API_BASE_URL) apiOrigin = new URL(process.env.NEXT_PUBLIC_API_BASE_URL).origin; } catch { /* invalid URL: ignored, connect-src stays 'self' */ }

/* Content-Security-Policy. Production builds use webpack (`next build --webpack`, package.json), which emits no inline
 * executable script: only external chunks and the __NEXT_DATA__ JSON block (type="application/json", never executed). So
 * script-src is 'self' alone in production (EX-05 closed). Turbopack, used by `next dev`, adds an inline runtime bootstrap,
 * so the dev server alone keeps 'unsafe-inline' (and 'unsafe-eval' for React's dev tooling). e2e/headers.spec.ts fails if a
 * production page carries 'unsafe-inline' in script-src or the browser reports a CSP violation.
 * style-src is 'self' alone too: React style props are applied by the browser after the page loads (CSP allows that), and
 * the server-rendered HTML carries no style attribute or <style> element (scripts/check-html.mjs fails the build otherwise). */
const csp = [
  "default-src 'self'",
  `script-src 'self'${isDev ? " 'unsafe-inline' 'unsafe-eval'" : ""}`,
  `style-src 'self'${isDev ? " 'unsafe-inline'" : ""}`,
  "img-src 'self' data: blob:",
  "font-src 'self'", // no data: fonts: PDF.js loads embedded PDF fonts through the FontFace API (SEL-TYP-001 open item 5)
  `connect-src 'self'${apiOrigin ? " " + apiOrigin : ""}${isDev ? " ws:" : ""}`,
  "worker-src 'self'",
  "manifest-src 'self'",
  "frame-src 'none'", // the app never frames another page
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'self'",
  "frame-ancestors 'none'",
  ...(reporting ? ["report-uri /api/csp-report", "report-to csp"] : []), // report-uri for Firefox and Safari, report-to for Chromium
].join("; ");

/* Permissions-Policy: every powerful browser feature is off, except passkeys (WebAuthn, platform super admins) and copying
 * to the clipboard (keys and links), which this site alone may use. */
const permissions = [
  "camera=()", "microphone=()", "geolocation=()", "payment=()", "usb=()", "bluetooth=()", "hid=()", "serial=()", "midi=()",
  "accelerometer=()", "gyroscope=()", "magnetometer=()", "display-capture=()", "idle-detection=()", "screen-wake-lock=()",
  "xr-spatial-tracking=()", "browsing-topics=()",
  "publickey-credentials-get=(self)", "publickey-credentials-create=(self)", "clipboard-write=(self)",
].join(", ");

module.exports = {
  reactStrictMode: true,
  poweredByHeader: false,
  env: { SELVARA_BUILD_API_MODE: process.env.NEXT_PUBLIC_API_MODE === "http" ? "http" : "mock" },
  async headers() {
    return [{
      source: "/(.*)",
      headers: [
        { key: "Content-Security-Policy", value: csp },
        { key: "X-Content-Type-Options", value: "nosniff" },
        { key: "X-Frame-Options", value: "DENY" },
        { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
        { key: "Permissions-Policy", value: permissions },
        { key: "Cross-Origin-Opener-Policy", value: "same-origin" },
        // Other sites cannot load this site's files (scripts, fonts, API answers) into their pages.
        { key: "Cross-Origin-Resource-Policy", value: "same-origin" },
        { key: "X-Permitted-Cross-Domain-Policies", value: "none" },
        ...(reporting ? [{ key: "Reporting-Endpoints", value: 'csp="/api/csp-report"' }] : []),
        // preload: the owner confirmed every subdomain is HTTPS-only (2026-11-30); the domain still has to be submitted to the preload list
        { key: "Strict-Transport-Security", value: "max-age=63072000; includeSubDomains; preload" },
      ],
    }];
  },
};
