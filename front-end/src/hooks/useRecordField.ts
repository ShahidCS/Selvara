import { useEffect, useState } from "react";
import { holdVersion } from "@/lib/recordHold";
import { afterSave, isBehind, isOver, ownText, typeIn, type Typed } from "@/lib/typedField";

/** A record as the screens hold it. `_v`: its version (production only). */
type Rec = { id?: unknown; _v?: unknown } | null | undefined;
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
 *  the save was running stays: it starts from the saved value, so it can be saved next, unless somebody else changed the record meanwhile.
 *  `saved(stored)`: the same when the change stored another value than the one the field held (lib/typedField.ts). */
export function useRecordField<T>(rec: Rec, value: T): [T, (v: T) => void, (...stored: [] | [T]) => void] {
  const id = idOf(rec);
  const [typed, setTyped] = useState<Typed<T> | null>(null);
  if (isOver(typed, id, value)) setTyped(null);
  const own = ownText(typed, id, value);
  useHeldVersion(rec, isBehind(own, value), own?.version ?? null);
  const set = (v: T) => setTyped(typeIn(own, id, v, value, versionOf(rec)));
  const saved = (...stored: [] | [T]) => setTyped((now) => afterSave(now, typed, id, value, ...stored));
  return [own ? own.v : value, set, saved];
}
