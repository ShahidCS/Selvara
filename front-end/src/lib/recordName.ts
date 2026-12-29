import { useEffect } from "react";
import { DATA } from "./data";
import { setModState, useModState } from "./store";

/* The name of the record a page shows, for its browser title and its breadcrumb: an address may hold an id, which nobody reads. The page
   names its record once it knows it; until then the shell shows the module's name alone. */
const KEY = "shell.recordName";
interface Named { param: string; name: string }
export function useNameRecord(param: string | null | undefined, name: string | undefined) {
  useEffect(() => { if (param && name) setModState<Named>(KEY, { param, name }); }, [param, name]);
}
/** For useNameRecord on a page with tabs that have their own address (/ws/team/requests): the label of the tab it shows now, which may be another
 *  one than the address names, because choosing a tab does not change the address. */
export const tabNamed = (views: readonly (readonly [string, string])[], param: string | null | undefined, view: string): [string | null, string | undefined] =>
  (param && views.some((x) => x[0] === param) ? [param, views.find((x) => x[0] === view)?.[1]] : [null, undefined]);
const ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** The name for an address part: the record's name when the page gave it; a person's page goes by their name, or by "Person" while the list loads or
    when nobody in it has that id; null for any other technical id without a name, else the part itself (RK-01, POL-2). */
export function recordNameOf(param: string | null, named: Named | null, mod = ""): string | null {
  if (param && named?.param === param) return named.name;
  if (mod === "people" && param && param !== "new") return (DATA.people.find((p: { id: string; name?: string }) => p.id === param)?.name as string | undefined) || "Person";
  return param && ID.test(param) ? null : param;
}
export function useRecordName(mod: string, param: string | null): string | null {
  const [named] = useModState<Named | null>(KEY, null); return recordNameOf(param, named, mod);
}
