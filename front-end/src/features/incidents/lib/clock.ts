import { useSyncExternalStore } from "react";

/* One clock for everything that says "in 5 hours" or "overdue": it moves on every minute while such a page is open. */
let minute = 0;
const subscribe = (tell: () => void) => { const t = setInterval(() => { minute = Date.now(); tell(); }, 60_000); return () => clearInterval(t); };
export const useMinute = (): number => useSyncExternalStore(subscribe, () => (minute ||= Date.now()), () => 0);
