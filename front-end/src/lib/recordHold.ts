/* Text typed on a page whose record somebody else then changed: a refresh brings their version in, while the person's text started from the one
   before. The page holds the older version, so the change it sends is refused (409, "This record changed since you opened it") instead of
   replacing text the person has not seen. services/ws.ts recordVersionFor sends the held version. */
const held = new Map<string, Map<symbol, number>>();
/** Holds `version` of the record until the returned function runs. */
export function holdVersion(id: string, version: number): () => void {
  const k = Symbol(id); const m = held.get(id) ?? new Map<symbol, number>(); m.set(k, version); held.set(id, m);
  return () => { m.delete(k); if (!m.size && held.get(id) === m) held.delete(id); };
}
/** The oldest version a page still holds of this record, or null. */
export const heldVersion = (id: string): number | null => { const m = held.get(id); return m?.size ? Math.min(...m.values()) : null; };
