import { useEffect } from "react";
import { setModState, useModState } from "./store";

/* The name of the record a page shows, for its browser title and its breadcrumb: an address may hold an id, which nobody reads. The page
   names its record once it knows it; until then the shell shows the module's name alone. */
const KEY = "shell.recordName";
interface Named { param: string; name: string }
export function useNameRecord(param: string | null | undefined, name: string | undefined) {
  useEffect(() => { if (param && name) setModState<Named>(KEY, { param, name }); }, [param, name]);
}
const ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** The name for an address part: the record's name when the page gave it, null for a technical id without one, else the part itself. */
export const recordNameOf = (param: string | null, named: Named | null): string | null => (param && named?.param === param ? named.name : param && ID.test(param) ? null : param);
export function useRecordName(param: string | null): string | null {
  const [named] = useModState<Named | null>(KEY, null); return recordNameOf(param, named);
}
