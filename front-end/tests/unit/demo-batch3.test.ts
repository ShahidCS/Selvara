import { afterEach, describe, expect, it, vi } from "vitest";

const files: { name: string; text: string }[] = [];
vi.mock("@/lib/format", async (orig) => ({ ...(await orig<typeof import("@/lib/format")>()), downloadText: (name: string, text: string) => { files.push({ name, text }); return true; } }));

import { appStore } from "@/lib/store";
import { WS_AUDIT } from "@/lib/audit";
import { checkExportedHead, exportLog, generatePackage } from "@/features/auditlog/services/auditlog";
import { confirmStepUp, stepUpOptions } from "@/services/exports";
/** WS3: the audit log's exports need a fresh step-up (the demonstration shows its code on screen). */
const tok = async () => { const o = await stepUpOptions("export:auditlog"); return confirmStepUp("export:auditlog", { method: "totp", password: "", code: o.demoCode! }); };

/* Security batch 3 in the demonstration build (GAP-069): the workspace audit log's exports and evidence package carry the chain head, and an
   exported head is checked against the chain later, as on the server (tests/unit/admin-batch3.test.ts). The demonstration chain lives in the
   browser (FNV-1a, 8-character hashes). Synthetic data only. */
afterEach(() => { files.length = 0; appStore.set({ role: "admin" }); });
const logged = (action: string) => WS_AUDIT.filter((e) => e.action === action);

describe("demonstration: the audit log's head goes out with exports and is checked later (GAP-069)", () => {
  it("the JSON and CSV exports and the evidence package carry the head; checking it says whether the chain still contains it", async () => {
    appStore.set({ role: "admin" });
    const t1 = await tok(); const before = { n: WS_AUDIT.length, hash: WS_AUDIT[WS_AUDIT.length - 1].hash };
    await exportLog("json", t1);
    const json = JSON.parse(files[0].text) as { chainHead: { scope: string; n: number; hash: string; at: string }; entries: unknown[] };
    expect(json.chainHead).toMatchObject({ scope: "workspace (demo)", n: before.n, hash: before.hash });
    expect(json.entries).toHaveLength(before.n);
    await expect(exportLog("csv")).rejects.toThrow(/fresh confirmation/); // no step-up: refused (phase 3c-1: the company's step-up list, by default on for the audit log)
    await exportLog("csv", await tok());
    const lines = files[1].text.split("\n");
    expect(lines[lines.length - 1]).toMatch(/^# chain head: scope workspace \(demo\), entry \d+, hash [0-9a-f]{8}, recorded /);
    await generatePackage(await tok());
    expect(JSON.parse(files[2].text).chainHead).toMatchObject({ scope: "workspace (demo)", n: expect.any(Number), hash: expect.stringMatching(/^[0-9a-f]{8}$/) });

    const ok = await checkExportedHead(String(json.chainHead.n), json.chainHead.hash);
    expect(ok.intact).toBe(true); expect(ok.text).toMatch(/still in the chain/);
    expect(logged("auditlog.chain.verified").at(-1)!.target).toMatch(/^intact, \d+ entries; exported head \(entry \d+, [0-9a-f]{8}…\) still in the chain$/);
    const other = await checkExportedHead(String(json.chainHead.n), json.chainHead.hash === "00000000" ? "11111111" : "00000000");
    expect(other).toMatchObject({ intact: false, text: expect.stringMatching(/different hash/) });
    const ahead = await checkExportedHead(String(WS_AUDIT.length + 50), json.chainHead.hash);
    expect(ahead).toMatchObject({ intact: false, text: expect.stringMatching(/beyond the current head/) });
    await expect(checkExportedHead("one", json.chainHead.hash)).rejects.toThrow(/8-character hash/);
  });
  it("only roles that see the audit log may check it", async () => {
    appStore.set({ role: "employee" });
    await expect(checkExportedHead("1", "00000000")).rejects.toThrow(/Forbidden/);
  });
});
