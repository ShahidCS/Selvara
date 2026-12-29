/* Production: the company this page was loaded for, and whether the browser's session has moved to another one since (docs/security/CONTROLS.md
   ACC-13). Every tab shares one session, so switching company in one tab moves them all; the page keeps showing the company it loaded. Each
   request names that company (services/http.ts) and the server refuses it once they differ. The demonstration has one company and never sets this. */
import { companyTag } from "./companyHeader";
import { createStore } from "./store";

let tag: string | null = null;
/** Who the server says is signed in: an opaque mark of the person, the same at every sign-in (lib/sessionEnd.ts). */
let person: string | null = null;
export const setPagePerson = (mark: string | null) => { person = mark; };
export const pagePerson = (): string | null => person;
/** The server confirmed who is signed in and where (lib/session.ts applyServerSession). `ref` null: the platform. */
export const setPageCompany = (ref: string | null) => { tag = companyTag(ref); companyChange.set({ now: null }); };
export const clearPageCompany = () => { tag = null; person = null; companyChange.set({ now: null }); };
/** The header's value; null until the server has confirmed the session (nothing is sent then). */
export const pageCompany = (): string | null => tag;

/** Where the session is now, when that is not this page's company; `name` null when only the server's refusal said so. */
export interface CompanyNow { name: string | null; roleId: string | null }
export const companyChange = createStore<{ now: CompanyNow | null }>({ now: null });
/** The session's company, as another tab or the server says it. The page is current again when the session came back to its company. */
export function sessionCompanyIs(ref: string | null, name: string | null, roleId: string | null) {
  if (tag === null) return;
  if (companyTag(ref) !== tag) companyChange.set({ now: { name, roleId } });
  else if (companyChange.get().now) companyChange.set({ now: null });
}
