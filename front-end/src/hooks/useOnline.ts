import { useSyncExternalStore } from "react";

/* A1: whether the browser reports a network connection. `navigator.onLine` false is reliable (no network at all); true only means a network
   exists, so a failed request still shows its own error. Server rendering assumes online. */
const subscribe = (fn: () => void) => {
  window.addEventListener("online", fn); window.addEventListener("offline", fn);
  return () => { window.removeEventListener("online", fn); window.removeEventListener("offline", fn); };
};
export const useOnline = () => useSyncExternalStore(subscribe, () => navigator.onLine, () => true);
