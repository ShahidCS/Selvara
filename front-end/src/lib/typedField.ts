/* What a person typed in a field that starts from a record's value, on a page that stays open while the record is refreshed and saved. The rules
   only; hooks/useRecordField.ts keeps the state. */

/** `v`: the text. `from`: the value it started from. `version`: the record's version then. `back`: the text was put back to the record's own value;
 *  the field follows the record again, unless that was done while other text was being saved (afterSave). */
export interface Typed<T> { id: string; v: T; from: T; version: number | null; back?: boolean }

const isObj = (x: unknown): x is Record<string, unknown> => typeof x === "object" && x !== null && !Array.isArray(x);
export const same = (a: unknown, b: unknown) => a === b || (typeof a === "object" && typeof b === "object" && JSON.stringify(a) === JSON.stringify(b));
/** Text as the server keeps it, without spaces around it; also inside a group of fields. */
const trimmed = (x: unknown): unknown => (typeof x === "string" ? x.trim() : isObj(x) ? Object.fromEntries(Object.entries(x).map(([k, v]) => [k, trimmed(v)])) : x);

/** The typed text the field shows, or null: it shows the record's value. */
export const ownText = <T>(t: Typed<T> | null, id: string, value: T): Typed<T> | null => (t && t.id === id && !t.back && !same(t.v, value) ? t : null);
/** Typed text to forget: the record says the same now (it was saved), or this is another record. */
export const isOver = <T>(t: Typed<T> | null, id: string, value: T): boolean => !!t && (t.id !== id || (!t.back && same(t.v, value)));
/** The person typed `v`. */
export function typeIn<T>(own: Typed<T> | null, id: string, v: T, value: T, version: number | null): Typed<T> | null {
  const t: Typed<T> = { id, v, from: own ? own.from : value, version: own ? own.version : version };
  return !same(v, value) ? t : own ? { ...t, back: true } : null;
}
/** Somebody else changed the value the text started from. */
export const isBehind = <T>(own: Typed<T> | null, value: T): boolean => !!own && !same(trimmed(own.from), trimmed(value));

/** The save that sent this field's text is done. `now`: what is typed at this moment; `sent`: what was typed when the person pressed the button
 *  (`value` was the record's value then); `stored`: what the record says now, when that is not what the field held.
 *  - Nothing typed since then: the field follows the record again.
 *  - Typed since then, also when the text was put back to what the record said before: it stays, and starts from the saved value.
 *  - The page shows another record by now: what is typed there is left alone. */
export function afterSave<T>(now: Typed<T> | null, sent: Typed<T> | null, id: string, value: T, ...stored: [] | [T]): Typed<T> | null {
  if (!now || now.id !== id) return now;
  const own = ownText(sent, id, value);
  if (now === sent || (own && !now.back && same(now.v, own.v))) return null;
  if (!stored.length && !own) return now;
  return { id, v: now.v, from: stored.length ? stored[0] : own!.v, version: now.version };
}
