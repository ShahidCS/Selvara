import Head from "next/head";
import { LoginPage } from "@/features/auth";
/** SSO phase S2b: where the company's identity provider sends the browser back. The page posts the answer to the server (same origin, so the
 *  SameSite=Strict cookies go with it) and goes on as the sign-in page. */
export default function SsoCallback() {
  return (<><Head><title>Single sign-on · Selvara</title><meta name="referrer" content="no-referrer" /></Head><LoginPage sso /></>);
}
