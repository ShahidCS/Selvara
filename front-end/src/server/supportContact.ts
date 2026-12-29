/* Server-only. The address shown to people who cannot sign in and need Selvara support (optional; docs/guides/SUPABASE.md section 4h): published by
   the operator, never a secret. Without it, or with a value that is not an email address, the page points to the contact in the company's
   agreement with Selvara. */
import { isMailable } from "./mail";

export function supportContact(): string | null {
  const v = String(process.env.SUPPORT_CONTACT_EMAIL ?? "").trim();
  return isMailable(v) ? v : null;
}
