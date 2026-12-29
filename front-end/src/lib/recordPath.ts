/* Which record a workspace address changes: `/ws/<module>/<id>/...`, or `/ws/<module>/<collection>/<id>/...` for the modules listed here. The
   browser finds the version to send with it (services/ws.ts recordVersionFor) and the server the record to compare it with
   (server/ws/common.ts expectedVersion), so both must read an address the same way. */
const COLLECTIONS = new Set(["ai/systems"]);
/** The record's id in the parts of an address (["ws", "ai", "systems", "AI-01"]), or "" when it names none. */
export const recordIdIn = (path: readonly string[]): string => path[COLLECTIONS.has(`${path[1]}/${path[2]}`) ? 3 : 2] ?? "";
