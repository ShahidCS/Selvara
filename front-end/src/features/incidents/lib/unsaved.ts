import { createContext, useContext, useEffect } from "react";

/* One page, several forms: each tells the page whether it holds something that is not saved, and the page asks once before it is left
   (hooks/useUnsavedGuard.ts wraps the router, so only one guard may run at a time). */
export const Unsaved = createContext<(form: string, on: boolean) => void>(() => undefined);
export function useUnsaved(form: string, on: boolean) {
  const tell = useContext(Unsaved);
  useEffect(() => { tell(form, on); return () => tell(form, false); }, [tell, form, on]);
}
