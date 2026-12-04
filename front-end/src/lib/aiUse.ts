/* Who uses the AI (Ask, Write with AI, fill a form with AI, the Assistant shortcut): a role that opens the AI Assistant and is a Company Admin
   there. GAP-068 (owner decision 13): an Owner opens the module only for its decisions. UI gate only: the server refuses everyone else
   (server/ws/assistant.ts, assistantUseBlock). */
import { modAllowed } from "@/lib/rbac";
import { assistantUseBlock } from "@/lib/rulesWs";
import { baseRole } from "@/lib/sod";

export const canUseAi = (role: string): boolean => modAllowed(role, "ws", "assistant") && !assistantUseBlock(baseRole(role), "asking the AI Assistant");
