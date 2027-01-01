import { useEffect, useRef } from "react";

const OPEN_DIALOG = '[role="dialog"][aria-modal="true"]';
/** Keeps the keyboard's place when a change takes its button away ("Start triage" is gone once the triage has started): what had the focus is no longer
 *  in the page, so the focus goes to `to`. Somebody whose focus is anywhere else, or nowhere because they clicked beside a button, is not moved.
 *  `x`: the record, which is another object after every change. An open dialog is waited for: it gives the focus back first. */
export function useKeepFocus(x: unknown, to: () => HTMLElement | null) {
  const last = useRef<Element | null>(null); const target = useRef(to);
  useEffect(() => { target.current = to; });
  useEffect(() => { const f = (e: FocusEvent) => { last.current = e.target as Element; }; document.addEventListener("focusin", f); return () => document.removeEventListener("focusin", f); }, []);
  useEffect(() => {
    let left = 300; let id = 0;
    const look = () => {
      if (left-- > 0 && document.querySelector(OPEN_DIALOG)) { id = requestAnimationFrame(look); return; }
      const now = document.activeElement; if ((!now || now === document.body) && last.current && !last.current.isConnected) target.current()?.focus();
    };
    id = requestAnimationFrame(look); return () => cancelAnimationFrame(id);
  }, [x]);
}
