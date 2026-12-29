/* Modules that carry their own in-page tab bar are exposed in the sidebar as accordion parents.
 * The tab lives in module state (useModState key), so the sidebar sub-item and the module's tab bar stay in sync. */
export interface SubNav { stateKey: string; initial: string; items: [string, string][];
  /** A tab only some roles see (deny by default for the tab; the server still decides every action on it). */ only?: Record<string, (role: string) => boolean> }
import { API_ON } from "@/lib/rbac";
import { assistantUseBlock } from "@/lib/rulesWs";
import { baseRole } from "@/lib/sod";
export const SUBNAV: Record<string, SubNav> = {
  risk: { stateKey: "risk.tab", initial: "dash", items: [["dash", "Dashboard"], ["reg", "Register"], ["crit", "Scoring Criteria"], ["ip", "Interested Parties"], ["gov", "Governance"]] },
  auditlog: { stateKey: "auditlog.view", initial: "log", items: [["log", "Audit log"], ["chain", "Chain integrity"], ["ropa", "RoPA register"], ["exp", "Evidence export"]],
    // the RoPA register and the packages are a Company Admin's; the Internal Auditor duty reads the entries and the chain (SOD_MATRIX section 25)
    only: { ropa: (role) => baseRole(role) === "admin", exp: (role) => baseRole(role) === "admin" } },
  // GAP-068: an Owner opens the AI Assistant for its decisions, so Ask is a Company Admin's tab
  assistant: { stateKey: "assistant.view", initial: "ask", items: [["ask", "Ask"], ["agents", "Custom agents"], ["log", "Run log"], ["mcp", "MCP access"], ...(API_ON ? [["settings", "Settings"] as [string, string]] : [])],
    only: { ask: (role) => !assistantUseBlock(baseRole(role), "asking the AI Assistant") } },
};
/** The module's tabs this role sees (the first of them opens when the usual first tab is not theirs), or null for a module without tabs. */
export function subNavFor(key: string, role: string): SubNav | null {
  const sn = SUBNAV[key]; if (!sn) return null;
  if (!sn.only) return sn;
  const items = sn.items.filter(([k]) => !sn.only![k] || sn.only![k](role));
  return { ...sn, items, initial: items.some(([k]) => k === sn.initial) ? sn.initial : (items[0]?.[0] ?? sn.initial) };
}
