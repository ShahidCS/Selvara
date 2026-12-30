import { useEffect, useState } from "react";
import { holdVersion } from "@/lib/recordHold";

/** A record as the screens hold it. `_v`: its version (production only). */
type Rec = { id?: unknown; _v?: unknown } | null | undefined;
const same = (a: unknown, b: unknown) => a === b || (typeof a === "object" && typeof b === "object" && JSON.stringify(a) === JSON.stringify(b));
/** Text as the server keeps it, without spaces around it. */
const trimmed = (x: unknown) => (typeof x === "string" ? x.trim() : x);
const versionOf = (r: Rec): number | null => (typeof r?._v === "number" ? r._v : null);
const idOf = (r: Rec): string => (r?.id == null ? "" : String(r.id));

/** While `old` is true the page holds `version` of the record: what was typed started from it, and the record has moved on (lib/recordHold.ts). */
export function useHeldVersion(rec: Rec, old: boolean, version: number | null) {
  const id = idOf(rec);
  useEffect(() => (old && id && version !== null ? holdVersion(id, version) : undefined), [old, id, version]);
}

/** A form field that starts from a record's value on a page that stays open while its records are refreshed (after any change on the page).
 *  - Not typed in: it always shows the record's value now, so a save sends what the person sees, never an older copy.
 *  - Typed in: the text stays through a refresh. If somebody else changed that value meanwhile, the save is refused by the server as a stale
 *    copy instead of replacing it (useHeldVersion).
 *  `saved()`: call when the typed value was saved; the field follows the record again (the server may have trimmed it). What was typed while
 *  the save was running stays: it starts from the saved value, so it can be saved next, unless somebody else changed the record meanwhile. */
export function useRecordField<T>(rec: Rec, value: T): [T, (v: T) => void, () => void] {
  const id = idOf(rec);
  const [typed, setTyped] = useState<{ id: string; v: T; from: T; version: number | null } | null>(null);
  // the record now says what was typed (it was saved), or this is another record: follow the record again
  if (typed && (typed.id !== id || same(typed.v, value))) setTyped(null);
  const own = typed && typed.id === id && !same(typed.v, value) ? typed : null;
  useHeldVersion(rec, !!own && !same(trimmed(own.from), trimmed(value)), own?.version ?? null);
  const set = (v: T) => setTyped(same(v, value) ? null : { id, v, from: own ? own.from : value, version: own ? own.version : versionOf(rec) });
  const saved = () => setTyped((now) => (!now || !own ? now : same(now.v, own.v) ? null : { ...now, from: own.v }));
  return [own ? own.v : value, set, saved];
}
