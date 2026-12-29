/* The page's company against the session's (docs/security/CONTROLS.md ACC-13). Every tab of a browser shares one session, so after switching
   company in one tab the others still show the company before. A request says which company its page shows (lib/companyHeader.ts); one that
   names another company than the session's is refused before its handler runs. The header never grants anything. */
import { COMPANY_CHANGED, COMPANY_CHANGED_MSG, companyTag, PAGE_OUTDATED, PAGE_OUTDATED_MSG } from "@/lib/companyHeader";
import type { Req, Res } from "./core";

/** The refusal (409) for a page that shows another company than `ref` (null: the platform), or null when it may go on.
 *  - The header names another company: refused, reads and changes alike. The answer does not say which company the session is in.
 *  - No header on a change: refused, since the server cannot tell which company the person was looking at (a page opened before this check).
 *  - No header on a read: allowed, so a plain link to a file still opens. It shows the session's company, as the person's role allows.
 *  - Not an HTTP request (`company` undefined): the server calling its own route; there is no page. */
export function otherCompany(r: Req, ref: string | null, message = COMPANY_CHANGED_MSG): Res | null {
  if (r.company === undefined) return null;
  if (r.company === null) return r.method === "GET" ? null : { status: 409, body: { error: PAGE_OUTDATED_MSG, code: PAGE_OUTDATED } };
  return r.company === companyTag(ref) ? null : { status: 409, body: { error: message, code: COMPANY_CHANGED } };
}
