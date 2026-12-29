import { modAllowed } from "@/lib/rbac";
import { parseRoute } from "@/lib/route";

/** Whether an article's button is shown: the person's role opens the workspace page it leads to. Their account and the Help centre are
 *  everybody's. */
export function opensFor(role: string, href: string): boolean { const r = parseRoute(href); return r.space !== "ws" || modAllowed(role, "ws", r.mod); }
