import { beforeEach, describe, expect, it, vi } from "vitest";
import { appStore } from "@/lib/store";
import { INBOX_PAGE } from "@/lib/helpRules";
import { answer, ask, demoHelp, followUp, inbox, setStatus } from "@/services/help";

/* Support questions in the demonstration: the server's rules (lib/helpRules.ts). Synthetic personas only. */
const as = (role: string) => appStore.set({ role });
beforeEach(() => { vi.useFakeTimers({ now: 1_800_000_000_000 }); demoHelp.set({ list: [] }); });

describe("support questions (demonstration)", () => {
  it("staff answer or close only what they have read", async () => {
    as("employee"); const q = await ask("Where are my recovery codes?", "I cannot find them.", "account-security");
    vi.advanceTimersByTime(60_000); as("support"); const a = await answer(q.id, "Your account, Security.", q.updatedAt);
    vi.advanceTimersByTime(60_000); as("employee"); await followUp(q.id, "I have no codes left.");
    as("support");
    await expect(setStatus(q.id, "Closed", a.updatedAt)).rejects.toThrow(/has replied since/); await expect(answer(q.id, "Closing.", a.updatedAt)).rejects.toThrow(/has replied since/);
    const now = (await inbox()).questions[0]; expect(now.messages).toHaveLength(3);
    expect((await setStatus(q.id, "Closed", now.updatedAt)).status).toBe("Closed");
  });
  it("every open question comes first; older closed ones are left out until asked for", async () => {
    const row = (i: number, status: "Open" | "Closed") => ({ id: `q-${i}`, ref: `HQ-${i}`, company: "Demo company", asker: "Pat Lee", askerRole: "employee", topic: "other", subject: `Question ${i}`, status, createdAt: i, updatedAt: i, messages: [] });
    demoHelp.set({ list: [row(1, "Open"), ...Array.from({ length: INBOX_PAGE + 1 }, (_, i) => row(i + 2, "Closed"))] }); as("support");
    const x = await inbox(); expect(x.questions[0].id).toBe("q-1"); expect(x.questions).toHaveLength(INBOX_PAGE + 1); expect(x.more).toBe(true);
    expect((await inbox(2)).more).toBe(false);
  });
});
