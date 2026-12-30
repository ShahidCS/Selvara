import { Chip } from "@/components/ui";
import { BILLING_CONTACT_LEFT } from "@/lib/billingContact";

/** Beside a billing contact whose membership ended (lib/billingContact.ts), until the contact is changed. */
export const BillingContactLeft = () => <Chip cls="warn" icon="alert">{BILLING_CONTACT_LEFT}</Chip>;
