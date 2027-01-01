import { beforeEach, describe, expect, it, vi } from "vitest";
import { getMe } from "@/lib/audit";
import { demoNoticesFor } from "@/lib/demoNotices";
import { parseRoute } from "@/lib/route";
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
  it("tells the asker of an answer, a closing and a reopening, with a link to the question", async () => {
    vi.advanceTimersByTime(3_600_000); as("employee"); const me = getMe().name; const q = await ask("Where are my backup codes?", "I cannot find them.", "account-security"); const mine = () => demoNoticesFor(me).filter((n) => n.text.includes(q.ref));
    as("support"); vi.advanceTimersByTime(60_000); await answer(q.id, "Your account, Security.", Date.now()); vi.advanceTimersByTime(60_000); await setStatus(q.id, "Closed", Date.now());
    await expect(setStatus(q.id, "Open", q.updatedAt - 1)).rejects.toThrow(/has replied since/); vi.advanceTimersByTime(60_000); await setStatus(q.id, "Open", Date.now());
    expect(mine().map((n) => n.text.split(` ${q.ref}`)[0])).toEqual(["Selvara support opened your question", "Selvara support closed your question", "Selvara support answered your question"]);
    expect(new Set(mine().map((n) => n.path))).toEqual(new Set([`/help/questions/${q.id}`])); expect(demoNoticesFor(getMe().name).filter((n) => n.text.includes(q.ref))).toEqual([]);
  });
  it("every open question comes first; older closed ones are left out until asked for", async () => {
    const row = (i: number, status: "Open" | "Closed") => ({ id: `q-${i}`, ref: `HQ-${i}`, company: "Demo company", asker: "Pat Lee", askerRole: "employee", topic: "other", subject: `Question ${i}`, status, createdAt: i, updatedAt: i, messages: [] });
    demoHelp.set({ list: [row(1, "Open"), ...Array.from({ length: INBOX_PAGE + 1 }, (_, i) => row(i + 2, "Closed"))] }); as("support");
    const x = await inbox(); expect(x.questions[0].id).toBe("q-1"); expect(x.questions).toHaveLength(INBOX_PAGE + 1); expect(x.more).toBe(true);
    expect((await inbox(2)).more).toBe(false);
  });
  it("a link to one question names it in the address", () => {
    expect(parseRoute("/help/questions/demo-1?company=acme")).toMatchObject({ mod: "help", param: "questions", sub: "demo-1" }); expect(parseRoute("/help/ask").sub).toBeNull();
  });
});
