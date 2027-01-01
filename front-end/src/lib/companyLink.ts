/* A link in an email names the company its page belongs to (`?company=<code>`): a session works in one company, and record numbers repeat in each.
   The server adds the code for an active member of that company only (server/mail.ts). The shell reads it before it shows the page
   (components/shell/CompanyLink.tsx): another company the person is an active member of is offered as a switch, which stays their own act; any
   other code gets the same "page not found", whatever it names. */
const KEY = "company"; const CODE_MAX = 40;
/** The pages that show one company's records. */
const COMPANY_PAGE = /^\/(ws(\/|$)|auth\/delegation|help\/questions)/;
export const isCompanyPage = (path: string): boolean => COMPANY_PAGE.test(path);

export function linkFor(path: string, code: string): string {
  const [rest, hash] = path.split("#"); return `${rest}${rest.includes("?") ? "&" : "?"}${KEY}=${encodeURIComponent(code)}${hash === undefined ? "" : `#${hash}`}`;
}
/** The code a page's address names (null: none), and the address without it. */
export function linkParts(path: string): { code: string | null; path: string } {
  const [rest, hash] = path.split("#"); const [page, query = ""] = rest.split("?"); const end = hash === undefined ? "" : `#${hash}`;
  const all = query.split("&").filter(Boolean); const mine = all.find((x) => x === KEY || x.startsWith(`${KEY}=`)); if (mine === undefined) return { code: null, path };
  let code = mine.slice(KEY.length + 1); try { code = decodeURIComponent(code); } catch { code = ""; }
  const left = all.filter((x) => x !== mine).join("&"); return { code: code.length > CODE_MAX ? "" : code.toLowerCase(), path: `${page}${left ? `?${left}` : ""}${end}` };
}
/** Null: the page is this company's, or names none. Else the company to offer, or null in it when the person is not an active member there. */
export function companyOfLink<C extends { ref: string }>(path: string, here: string | null, companies: readonly C[]): { company: C | null; path: string } | null {
  const x = linkParts(path); if (!here || x.code === null || x.code === here.toLowerCase()) return null;
  return { company: companies.find((c) => c.ref.toLowerCase() === x.code) ?? null, path: x.path };
}
