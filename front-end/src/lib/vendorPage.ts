/* The questionnaire a vendor portal page was loaded for, named on every change it sends (docs/security/CONTROLS.md ACC-25). A browser has one
   portal session at a time, shared by its tabs, and it opens one questionnaire for one contact. The server compares the header with the
   session and refuses a change when they differ, so an answer is only ever saved to the questionnaire it was typed for. It never decides what
   anyone may do: the session does. */

/** The request header; its value is the opaque mark the server sent with the questionnaire (`page`). */
export const VENDOR_PAGE_HEADER = "X-Vendor-Page";
/** The session now belongs to another questionnaire: nothing was changed. */
export const OTHER_QUESTIONNAIRE = "OTHER_QUESTIONNAIRE";
export const OTHER_QUESTIONNAIRE_MSG = "This browser is now signed in to another questionnaire, so nothing was saved. Open the link from your email again to go on with this one.";
/** A change that does not say which questionnaire its page shows. */
export const PORTAL_PAGE_OUTDATED = "PAGE_OUTDATED";
export const PORTAL_PAGE_OUTDATED_MSG = "Selvara was updated after you opened this page, so nothing was saved. Copy what you typed, reload the page, then try again.";
/** Signed in with the emailed code only: the second step comes first. It is given on the page the link from the email opens. */
export const SECOND_STEP_FIRST = "SECOND_STEP_FIRST";
/** The authenticator set-up shown on the page is over (10 minutes): the page offers to start it again in the same session. */
export const MFA_SETUP_EXPIRED = "setup_expired";
