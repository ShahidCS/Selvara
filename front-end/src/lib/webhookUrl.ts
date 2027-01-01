/* Which addresses a webhook may have, shared by the server, the form and the demonstration: https, a public-looking host (lib/security.ts), and
   port 443, the only port webhooks are delivered to. The sender resolves and checks the address again at every delivery (server/ws/webhooks.ts). */
import { isSafeWebhookUrl } from "./security";

export const WEBHOOK_PORT = "Use port 443: webhooks are delivered to port 443 only.";
/** Why this address cannot be a webhook's; null when it can. */
export function webhookUrlBlock(raw: unknown): string | null {
  if (!isSafeWebhookUrl(raw)) return "A valid https URL is required.";
  return new URL(String(raw).trim()).port ? WEBHOOK_PORT : null; // the parser drops the port of https itself, 443
}
/** A request whose address cannot be a webhook's is not approved: it could never deliver. */
export const webhookApprovalBlock = (url: unknown): string | null => { const bad = webhookUrlBlock(url); return bad && `${bad} Reject this request, then add the webhook again.`; };
