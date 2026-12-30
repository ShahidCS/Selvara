/** For a field that stays open while its text is saved: `setText(unlessTyped(text, ""))` after the answer. `sent` is what the field held when the
 *  person pressed the button; it becomes `next` (empty, or the value as it was saved). What was typed since then stays, to be sent next.
 *  A field that starts from a record uses hooks/useRecordField.ts instead. */
export const unlessTyped = <T>(sent: T, next: T) => (now: T): T => (Object.is(now, sent) ? next : now);
