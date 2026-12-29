import { useLayoutEffect } from "react";

/** While `held`, the page cannot be used (`inert` on #content), so the browser takes the focus away; afterwards it goes back to where it was,
 *  unless the person moved it meanwhile. The button that was pressed may stay disabled for a moment longer, so this waits a few frames. */
export function useKeepFocus(held: boolean) {
  useLayoutEffect(() => {
    if (!held) return;
    const was = document.activeElement as HTMLElement | null;
    if (!was || !document.getElementById("content")?.contains(was)) return;
    return () => {
      let tries = 0;
      const back = () => {
        const now = document.activeElement;
        if (!was.isConnected || (now && now !== document.body)) return;
        was.focus({ preventScroll: true });
        if (document.activeElement !== was && ++tries < 20) requestAnimationFrame(back);
      };
      requestAnimationFrame(back);
    };
  }, [held]);
}
