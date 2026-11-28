/* Public API of the billing feature. Other code imports from here, never from a deeper path (enforced by ESLint). */
export { default as BillingModule } from "./BillingModule";
/** The monthly add-on price of each module (USD), for screens that confirm turning one on. */
export { MODULE_PRICING } from "./services/billing-admin";
