import { afterEach, describe, expect, it } from "vitest";
import { appStore } from "@/lib/store";
import { DATA } from "@/lib/data";
import { SodError } from "@/lib/sod";
import { approvals } from "@/lib/approvals";
import { ADMIN_AUDIT } from "@/lib/adminAudit";
import { endElevation, startElevation } from "@/lib/elevation";
import { totpAt } from "@/lib/totp";
import { CUSTOMERS } from "@/lib/platform";
import { USERS } from "@/lib/tenantUsers";
import * as vp from "@/features/vendorportal/services/vendorPortal";
import { advanceQuestionnaire, answersOf, gateOf, requestSend, setAnswer } from "@/features/questionnaires/services/questionnaires";
import { decide } from "@/services/sodApprovals";
import { placeHold, RETENTION } from "@/features/team/services/governance";
import { CLOSE_WINDOW_MS, closureLeft, decideClosure, requestCancelClose, requestCloseCompany, runClosureDeletion } from "@/services/customers";

/* Security batch 4 in the demonstration build: the same rules as the server (tests/unit/ws-batch4.test.ts, admin-batch4.test.ts).
   Synthetic data only. */
const as = (role: string) => appStore.set({ role });
const qSnapshot = JSON.stringify(DATA.questionnaires);
afterEach(() => { DATA.questionnaires = JSON.parse(qSnapshot); approvals.set({ list: [] }); endElevation("ended"); as("admin"); vp.resetVendorDemo(); });

describe("demonstration: the vendor portal asks for an authenticator app before any data (GAP-055)", () => {
  it("adds one at the first sign-in, refuses drafts before it, and asks for its code (or a recovery code, once) afterwards", async () => {
    expect((await vp.verifyEmail("contact@vendor.example")).status).toBe("ok");
    const first = await vp.verifyCode("123456"); expect(first).toEqual({ status: "ok", mfa: "enroll" });
    await expect(vp.saveDraft({ answers: {}, comments: {}, fileNames: {} })).rejects.toThrow("Enter the code from your authenticator app first.");
    await expect(vp.submit({ answers: {}, comments: {}, fileNames: {} })).rejects.toThrow();
    const en = await vp.mfaEnroll(); expect(en.uri).toMatch(/^otpauth:\/\/totp\//);
    const now = await totpAt(en.secret, Date.now());
    expect(await vp.mfaConfirm(now === "000000" ? "111111" : "000000")).toEqual({ ok: false, error: "That code is not correct." });
    const ok = await vp.mfaConfirm(now); expect(ok.ok).toBe(true);
    const codes = (ok as { recoveryCodes: string[] }).recoveryCodes; expect(codes).toHaveLength(10);
    expect(await vp.saveDraft({ answers: {}, comments: {}, fileNames: {} })).toEqual({ ok: true });
    // the next visit: the app's code, never the one already used; a recovery code once
    vp.resetVendorDemo(); await vp.verifyEmail("contact@vendor.example");
    expect(await vp.verifyCode("123456")).toEqual({ status: "ok", mfa: "challenge" });
    await expect(vp.mfaEnroll()).rejects.toThrow(/already set up/);
    expect((await vp.mfaVerify(now)).ok).toBe(false);
    expect(await vp.mfaVerify(codes[0], true)).toEqual({ ok: true, recoveryLeft: 9 });
    vp.resetVendorDemo(); await vp.verifyCode("123456");
    expect((await vp.mfaVerify(codes[0], true)).ok).toBe(false);
  });
});

describe("demonstration: the send review approves the answers themselves (GAP-051)", () => {
  it("keeps each answer's source, refuses changes during the review, and refuses an approval when the content differs", async () => {
    as("employee");
    const i = DATA.questionnaires.findIndex((q) => q.name === "Globex, vendor due diligence"); const q = DATA.questionnaires[i];
    await advanceQuestionnaire(i);
    expect(q.status).toBe("In progress"); // never Complete by answering
    const a1 = answersOf(q)![0]; expect(a1.source).toMatchObject({ kind: "library", version: 1 });
    await setAnswer(i, 2, { text: "Reviewed quarterly by the security lead." });
    expect(answersOf(q)![1]).toMatchObject({ a: "Reviewed quarterly by the security lead.", source: { kind: "written", by: "Priya Nair" } });
    while (gateOf(q).undrafted) await advanceQuestionnaire(i); // item 10: every question answered before the review
    for (const m of gateOf(q).items) await setAnswer(i, m.n, { text: "Written for this customer." }); // BP-036: only the same question is drafted from the library
    await requestSend(i);
    await expect(setAnswer(i, 1, { text: "Changed during the review" })).rejects.toBeInstanceOf(SodError);
    answersOf(q)![0].a = "Changed behind the review"; // as a stale or forged copy would
    as("admin");
    await expect(decide(q.pendingSend, "approve", "Read every answer, fine to send")).rejects.toThrow("The answers changed after this review was requested. Reject it; the author submits it for review again.");
    expect(q.status).not.toBe("Complete");
  });
});

describe("demonstration: closing a customer (GAP-077)", () => {
  const elevate = (role: string) => { as(role); endElevation("ended"); expect(startElevation(role, "End of contract for a customer", 15, "OPS-77")).toMatchObject({ ok: true }); };
  it("BP-010: a legal hold refuses the closure when asked for and when approved, and stops the deletion", async () => {
    const id = "cust-101"; const c = CUSTOMERS[id]; const before = c.status; const kind = RETENTION.find((t) => t.id === "audit")!;
    const hold = () => { as("admin"); placeHold("audit", "Litigation hold, matter 12"); };
    try {
      elevate("super"); const a = await requestCloseCompany(id, "Contract ended on the agreed date", "OPS-80") as { id: string };
      hold(); elevate("super2");
      expect(() => decideClosure(a.id, true, "Contract end confirmed with the customer")).toThrow(/under a legal hold \(Audit logs\)/);
      expect(c.status).toBe(before);
      delete kind.hold; decideClosure(a.id, true, "Contract end confirmed with the customer"); expect(c.status).toBe("Suspended");
      hold(); expect(runClosureDeletion(Date.now() + CLOSE_WINDOW_MS + 1000)).toBe(0); expect(c.status).toBe("Suspended");
      elevate("super"); const x = await requestCancelClose(id, "Customer renewed the contract after all", "OPS-81") as { id: string };
      elevate("super2"); decideClosure(x.id, true, "Renewal confirmed by finance"); expect(c.status).toBe(before);
      await expect((async () => requestCloseCompany(id, "Contract ended on the agreed date", "OPS-82"))()).rejects.toThrow(/under a legal hold/);
    } finally { delete kind.hold; }
  });
  it("four eyes to close and to cancel; deleted only after 30 days, keeping invoices", async () => {
    const id = Object.keys(CUSTOMERS).find((k) => USERS.some((u) => u.custId === k))!; const c = CUSTOMERS[id];
    const invoices = (c.invoices ?? []).length; const before = c.status;
    elevate("super");
    const a = await requestCloseCompany(id, "Contract ended on the agreed date", "OPS-77") as { id: string };
    expect(() => decideClosure(a.id, true, "Approving my own request")).toThrow(SodError);
    elevate("super2");
    decideClosure(a.id, true, "Contract end confirmed with the customer");
    expect(c.status).toBe("Suspended"); expect(closureLeft(c)).toBeGreaterThan(CLOSE_WINDOW_MS - 60_000);
    expect(runClosureDeletion()).toBe(0); // still in the window
    // cancelled by two super admins: access back
    const cancel = await requestCancelClose(id, "Customer renewed the contract after all", "OPS-78") as { id: string };
    expect(() => decideClosure(cancel.id, true, "Approving my own request")).toThrow(SodError);
    elevate("super"); decideClosure(cancel.id, true, "Renewal confirmed by finance");
    expect(c.status).toBe(before);
    // closed again, and after 30 days the daily job deletes it, platform entry first, invoices kept
    const again = await requestCloseCompany(id, "Contract ended on the agreed date", "OPS-79") as { id: string };
    elevate("super2"); decideClosure(again.id, true, "Contract end confirmed with the customer");
    expect(runClosureDeletion(Date.now() + CLOSE_WINDOW_MS - 60_000)).toBe(0);
    const n0 = ADMIN_AUDIT.length;
    expect(runClosureDeletion(Date.now() + CLOSE_WINDOW_MS + 1000)).toBe(1);
    expect(c.status).toBe("Closed"); expect(USERS.some((u) => u.custId === id)).toBe(false); expect((c.invoices ?? []).length).toBe(invoices);
    expect(ADMIN_AUDIT.slice(n0).map((e: { action: string }) => e.action).filter((x) => x.startsWith("platform.company")).sort()).toEqual(["platform.company.deleted", "platform.company.deleting"]);
    expect(runClosureDeletion(Date.now() + CLOSE_WINDOW_MS + 2000)).toBe(0); // once
  });
});
