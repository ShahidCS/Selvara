/* The company a page was loaded for, named on every signed-in request (docs/security/CONTROLS.md ACC-13). A session works in one company at a
   time and every tab of the browser shares it, so a page opened before the company changed would otherwise act in a company it does not show.
   The server compares the header with the session and refuses when they differ. It never decides what anyone may do: the session does. */

/** The request header; its value is the company's reference (`companyTag`), or `PLATFORM_TAG` on the platform staff's pages. */
export const COMPANY_HEADER = "X-Selvara-Company";
/** Platform staff have no company. "@" cannot appear in an encoded reference, so this never equals one. */
export const PLATFORM_TAG = "@platform";
/** A company reference as a header value (plain characters whatever the reference holds). */
export const companyTag = (ref: string | null | undefined): string => (ref ? encodeURIComponent(ref) : PLATFORM_TAG);

/** The page names another company than the session's: nothing was read or changed. */
export const COMPANY_CHANGED = "COMPANY_CHANGED";
export const COMPANY_CHANGED_MSG = "This page was opened for another company than the one you now work in, so nothing was saved. Copy what you typed, then reload the page.";
export const SUPPORT_CHANGED_MSG = "Your support session changed since this page was opened. Reload the page to see the current one.";
/** A change that does not say which company its page shows: a page opened before this check existed. */
export const PAGE_OUTDATED = "PAGE_OUTDATED";
export const PAGE_OUTDATED_MSG = "Selvara was updated after you opened this page, so nothing was saved. Copy what you typed, reload the page, then try again.";
