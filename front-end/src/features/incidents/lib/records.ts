import { DATA } from "@/lib/data";
import { modAllowed } from "@/lib/rbac";
import { LINK_KINDS, type LinkKind } from "@/lib/incidents";

/* The records of other modules that an incident can name, from the lists this person already has. The server checks the choice again. */
export const LINK_MOD: Record<LinkKind, string> = { risk: "risk", vendor: "vendors", issue: "issues", control: "controls", "ai-system": "ai" };
export const recordHref = (kind: LinkKind, id: string): string => `/ws/${LINK_MOD[kind]}/${encodeURIComponent(id)}`;
/** The kinds whose module this role opens: only those can be chosen. */
export const linkKindsFor = (role: string): LinkKind[] => LINK_KINDS.filter((k) => modAllowed(role, "ws", LINK_MOD[k]));
export interface RecordOption { id: string; name: string }
type Raw = { id?: unknown; name?: unknown; title?: unknown };
/** A demonstration vendor has no id of its own, so its name stands for it (as everywhere in the vendors module). */
const option = (r: Raw): RecordOption => { const name = String(r.title ?? r.name ?? r.id ?? ""); return { id: String(r.id ?? r.name ?? ""), name }; };
export function recordOptions(kind: LinkKind): RecordOption[] {
  const rows: Record<LinkKind, Raw[]> = { risk: DATA.risks, vendor: DATA.vendors, issue: DATA.issues, control: DATA.controls, "ai-system": DATA.ai };
  return rows[kind].map(option).filter((o) => o.id).sort((a, b) => a.id.localeCompare(b.id, "en", { numeric: true }));
}
/** "RK-01 Ransomware via …", or the name alone when the id says nothing. */
export const optionText = (o: RecordOption): string => (o.id === o.name || /^[0-9a-f]{8}-/i.test(o.id) ? o.name : `${o.id} ${o.name}`);
