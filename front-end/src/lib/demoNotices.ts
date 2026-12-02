/* The demonstration build only (phase 4): in-app notices sent to a persona (an evidence request assigned, reminded, submitted, returned...),
   kept in this browser tab's memory and shown in that persona's bell (lib/notifications.ts). Production keeps notices on the server and the
   bell reads them from there (services/notices.ts). Synthetic personas only; nothing is stored in the browser. */
import { isSamePerson } from "./sod";

export interface DemoNotice { id: string; to: string; at: number; text: string; path: string | null }
const notices: DemoNotice[] = [];
let n = 0;
/** Sends a notice to a persona (by name); `path` is the internal page it opens. The same text to the same person at once is sent once. */
export function notifyDemo(to: string, text: string, path: string | null) {
  if (!to) return;
  const now = Date.now();
  if (notices.some((x) => isSamePerson(x.to, to) && x.text === text && now - x.at < 1000)) return;
  notices.unshift({ id: `dn-${++n}`, to, at: now, text: text.slice(0, 300), path });
}
/** The persona's notices, newest first. */
export const demoNoticesFor = (person: string): DemoNotice[] => notices.filter((x) => isSamePerson(x.to, person));
