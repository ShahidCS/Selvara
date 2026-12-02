/* Server-only. The notification feed behind the bell (phase 4a; migration 0027). The notices themselves are the in-app notices every module
   already writes (WsTx.notify after a change commits, and the account notices of core.ts); this adds reading them as a feed, unread state and
   marking read. Deny by default:
   - a signed-in session only; a person reads and marks only their OWN notices (the user id comes from the session, never the request);
   - company-scoped: a company session sees the notices about the company it works in and the person's account notices (password changed,
     a new sign-in method), never another company's; platform staff see their account notices only;
   - a notice id that is not the person's own (or is outside the scope) is "not found", the same answer as an id that does not exist;
   - each notice links to its record's page (an internal path, checked when it is written and again here); the page itself still decides
     who may open the record.
   Reading the feed and marking it read are display preferences of the person's own inbox, like the guided tours: no record changes and no
   audit entry. */
import type { Ctx, Req, Res } from "./core";
import type { Deps, NoticeCursor, NoticeRow } from "./types";
import { noticeLink } from "./ws/store";

type H = (d: Deps, r: Req) => Promise<Res>;
export const NOTICE_PAGE = 20;
const ok = (body?: unknown): Res => ({ status: body === undefined ? 204 : 200, body });
const err = (status: number, error: string): Res => ({ status, body: { error } });
const ID = /^[A-Za-z0-9_-]{1,40}$/;

/** A page cursor as sent back by the screen: "<at ms>.<notice id>". */
export const cursorOf = (n: { at: number; id: string }) => `${n.at}.${n.id}`;
export function parseCursor(v: string): NoticeCursor | null {
  const m = /^(\d{1,15})\.([A-Za-z0-9_-]{1,40})$/.exec(v); if (!m) return null;
  const at = Number(m[1]); return Number.isSafeInteger(at) ? { at, id: m[2] } : null;
}
/** One notice as the person receives it: no user or company id. Its page is sent as `path` (the response guard keeps "link" for credential
 *  links, such as invitations). */
export const noticeView = (n: NoticeRow) => ({ id: n.id, at: new Date(n.at).toISOString(), text: n.text, path: noticeLink(n.link), read: n.readAt != null });

export function noticeRoutes(o: { signed: (h: (d: Deps, r: Req, c: Ctx) => Promise<Res>) => H }) {
  const scope = (c: Ctx) => (c.a.platform ? null : c.a.company?.id ?? null);
  const feed = o.signed(async (d, r, c) => {
    let before: NoticeCursor | null = null;
    if (r.path[2] === "before") { before = parseCursor(String(r.path[3] ?? "")); if (!before) return err(400, "Not a valid page."); }
    const tenant = scope(c);
    const page = await d.store.noticeFeed(c.p.id, tenant, before, NOTICE_PAGE + 1);
    const shown = page.slice(0, NOTICE_PAGE);
    return ok({ notices: shown.map(noticeView), unread: await d.store.noticeUnread(c.p.id, tenant), next: page.length > NOTICE_PAGE ? cursorOf(shown[shown.length - 1]) : null });
  });
  const readOne = o.signed(async (d, r, c) => {
    const id = String(r.path[2] ?? ""); if (!ID.test(id)) return err(404, "Not found.");
    const tenant = scope(c);
    const n = await d.store.markNoticesRead(c.p.id, tenant, [id], d.now());
    if (!n) { // already read is fine; someone else's or unknown is "not found"
      const mine = (await d.store.noticeFeed(c.p.id, tenant, null, 500)).some((x) => x.id === id);
      if (!mine) return err(404, "Not found.");
    }
    return ok({ unread: await d.store.noticeUnread(c.p.id, tenant) });
  });
  const readAll = o.signed(async (d, _r, c) => {
    const tenant = scope(c);
    const n = await d.store.markNoticesRead(c.p.id, tenant, "all", d.now());
    return ok({ marked: n, unread: await d.store.noticeUnread(c.p.id, tenant) });
  });
  return { "GET me/notices": feed, "GET me/notices/before/:cursor": feed, "POST me/notices/read-all": readAll, "POST me/notices/:id/read": readOne };
}
