/* Public API of the vendorportal feature. Other code imports from here, never from a deeper path (enforced by ESLint). */
export { default as VendorPortalPage } from "./VendorPortalPage";
/** Demonstration build: the portal contact and the approved authenticator reset (used by the vendors feature's four-eyes reset). */
export { demoPortalContact, demoResetContactMfa } from "./services/vendorPortal";
