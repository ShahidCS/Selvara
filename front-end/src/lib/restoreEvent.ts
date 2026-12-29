/** Sent to the shared list (components/ui Listbox) to choose the value kept when a session ended (`detail`; lib/sessionEnd.ts). */
export const RESTORE_EVENT = "selvara:restore";
/** Sent by the shared list just before the person's choice takes effect, so the choice counts as theirs (lib/sessionEnd.ts watchTyping). */
export const CHOICE_EVENT = "selvara:choice";
