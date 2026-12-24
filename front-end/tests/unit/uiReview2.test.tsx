/* Second UI review (docs/architecture/UI_REVIEW_2.md), approved actions: kit-level contracts. */
import { describe, expect, it } from "vitest";
import { renderToStaticMarkup as html } from "react-dom/server";
import { FormMessage, PageLoadError, PageSkeleton, SelectList, optionElements } from "@/components/ui";

const noop = () => {};
const Scale = () => <>{[1, 2, 3].map((n) => <option key={n} value={n}>{n} · Level {n}</option>)}</>;

describe("A4: the shared dropdown reads option components (C2-34)", () => {
  it("expands a fragment-returning option component, plain options and nested fragments", () => {
    const els = optionElements(<><option value="">Choose</option><Scale /><><option value="x">X</option></></>);
    expect(els.map((e) => String(e.props.value))).toEqual(["", "1", "2", "3", "x"]);
  });
  it("renders every option of <ScaleOpts />, so Add risk can choose a score", () => {
    const m = html(<SelectList id="lk" value="2" onChange={noop}><Scale /></SelectList>);
    expect(m).toContain("2 · Level 2"); expect(m).not.toContain(">—<");
  });
  it("skips class components and non-elements", () => {
    expect(optionElements([null, false, "text", 3])).toEqual([]);
  });
});

describe("A4: a form error keeps its icon inline with the message (A2-22)", () => {
  it("uses the shared form-msg row style and is announced", () => {
    const m = html(<FormMessage id="e1">Title is required.</FormMessage>);
    expect(m).toContain('role="alert"'); expect(m).toContain("form-msg err"); expect(m).toContain("<svg"); expect(m).not.toContain("flex-direction:column");
  });
});

describe("A1: page loading and failure states", () => {
  it("the page skeleton is a busy live region with a name", () => {
    const m = html(<PageSkeleton />);
    expect(m).toContain('aria-busy="true"'); expect(m).toContain("Loading this page"); expect(m.match(/sk-row/g)?.length).toBe(6);
  });
  it("a failed page says so and offers Retry; a slow one is a status, not an alert", () => {
    const f = html(<PageLoadError onRetry={noop} />);
    expect(f).toContain('role="alert"'); expect(f).toContain("This page didn’t load"); expect(f).toContain("Check your connection and try again."); expect(f).toContain(">Retry<");
    const s = html(<PageLoadError onRetry={noop} slow />);
    expect(s).toContain('role="status"'); expect(s).toContain("taking longer than usual");
  });
});

describe("A8: keeping work when a session ends", async () => {
  const mem = new Map<string, string>();
  (globalThis as unknown as { sessionStorage: Storage }).sessionStorage = {
    getItem: (k: string) => mem.get(k) ?? null, setItem: (k: string, v: string) => { mem.set(k, v); }, removeItem: (k: string) => { mem.delete(k); },
    clear: () => mem.clear(), key: () => null, length: 0,
  } as Storage;
  const { appStore } = await import("@/lib/store");
  const S = await import("@/lib/sessionEnd");
  const me = () => { const p = appStore.get(); return `${(p as { who?: string }).who ?? ""}`; };
  it("keeps only app pages, never another site", () => {
    appStore.set({ role: "admin" });
    for (const bad of ["//evil.example/x", "https://evil.example", "/ws//x", "javascript:alert(1)", "/login?next=//x"]) { mem.clear(); S.keepForResume({ path: bad, who: "a", fields: {} }, "ended"); expect(S.peekResume()).toBeNull(); }
    S.keepForResume({ path: "/ws/vendors/new", who: "a" }, "ended"); expect(S.peekResume()?.path).toBe("/ws/vendors/new");
    void me;
  });
  it("returns the same person to the page; another person gets nothing and the record is deleted", async () => {
    appStore.set({ role: "admin", who: null }); mem.clear();
    const s = { path: "/help/ask", who: "", fields: { "hq-subject": "Draft" } };
    const { getMe } = await import("@/lib/audit");
    s.who = `${getMe().name}|admin`;
    S.keepForResume(s, "demo-limit");
    expect(S.resumePathFor(() => true)).toBe("/help/ask");
    appStore.set({ role: "employee" });
    expect(S.resumePathFor(() => true)).toBeNull();
    expect(S.peekResume()).toBeNull();
  });
  it("a page the role cannot open is not a return target", async () => {
    appStore.set({ role: "admin" }); mem.clear();
    const { getMe } = await import("@/lib/audit");
    S.keepForResume({ path: "/admin/billing", who: `${getMe().name}|admin` }, "ended");
    expect(S.resumePathFor((p) => !p.startsWith("/admin"))).toBeNull();
  });
  it("says why in one short sentence (WS1: the rules themselves are on Your account › Security)", () => {
    expect(S.whyText("ended")).toBe("Your session ended. Sign in to continue.");
    expect(S.whyText("ended")).not.toMatch(/minutes|hours/);
    expect(S.whyText("demo-limit")).toBe("Your demo session reached its 1-hour limit. Sign in to continue.");
    expect(S.whyText("limit")).toBe("Your session reached its 12-hour limit. Sign in to continue.");
    expect(S.whyText("revoked:Password changed")).toBe("You were signed out because your password was changed. Sign in to continue.");
    expect(S.whyText("revoked:Password reset")).toBe("You were signed out because your password was reset. Sign in to continue.");
    expect(S.whyText("revoked:Signed out from another session")).toBe("You were signed out from another session. Sign in to continue.");
    expect(S.whyText("revoked:")).toBe("You were signed out. Sign in to continue.");
    expect(S.whyText("revoked:Offboarded")).toBe("You were signed out (offboarded). Sign in to continue.");
    for (const w of ["ended", "demo-limit", "limit", "revoked:Password changed", "revoked:Signed out from another session"]) expect(S.whyText(w).length).toBeLessThan(90);
    // the rules moved to Your account › Security, from the same source (lib/credentials.ts POLICY)
    expect(S.SESSION_RULES).toBe("Sessions end after 15 minutes without activity for admin roles, 30 minutes for other roles, and after 12 hours at most.");
  });
  it("never keeps passwords, codes, secrets or tokens", () => {
    const fake = { querySelectorAll: () => [
      { id: "vn-name", value: "Acme", type: "text", closest: () => null, getAttribute: () => null, disabled: false },
      { id: "pw", value: "hunter2", type: "password", closest: () => null, getAttribute: () => null, disabled: false },
      { id: "mfa-code", value: "123456", type: "text", closest: () => null, getAttribute: () => null, disabled: false },
      { id: "api-secret", value: "s3cr3t", type: "text", closest: () => null, getAttribute: () => null, disabled: false },
    ] } as unknown as ParentNode;
    expect(S.captureFields(fake)).toEqual({ "vn-name": "Acme" });
  });
});

describe("A6 (owner decision): what saving risk scores does beyond the scores, said before the save", async () => {
  const { riskScoreEffect } = await import("@/lib/risk");
  const accepted = { status: "Accepted", rl: 2, ri: 3, acceptance: { by: "CISO", score: 6 } };
  it("an acceptance that still holds is not touched (2x4 = 8 is still Medium)", () => {
    expect(riskScoreEffect(accepted, { l: 3, i: 3, cl: 3, ci: 3, rl: 2, ri: 4 })).toEqual({ withdraws: "", cancelsPending: false });
  });
  it("a residual above the accepted band withdraws it, with the reason", () => {
    expect(riskScoreEffect(accepted, { l: 3, i: 3, cl: 3, ci: 3, rl: 3, ri: 5 }).withdraws).toBe("residual rose to High (15), above the accepted band");
  });
  it("an acceptance waiting for Board evidence is cancelled when the residual moves", () => {
    const pending = { status: "Open", rl: 4, ri: 4, pendingAcceptance: { score: 16 } };
    expect(riskScoreEffect(pending, { l: 4, i: 4, cl: 4, ci: 4, rl: 4, ri: 4 }).cancelsPending).toBe(false);
    expect(riskScoreEffect(pending, { l: 4, i: 4, cl: 4, ci: 4, rl: 4, ri: 5 }).cancelsPending).toBe(true);
  });
});

describe("A2-30: the sign-in previews on /auth say what the real sign-in says", async () => {
  const { readFileSync } = await import("node:fs");
  const { join } = await import("node:path");
  const { SignIn, Create, Mfa } = await import("@/features/auth/AuthPanels");
  const { ENROLL, INVITE, SIGN_IN } = await import("@/features/auth/authCopy");
  const api = { go: noop, toast: noop };
  const text = (m: string) => m.replace(/<[^>]+>/g, " ").replace(/&#x27;|&#39;/g, "'").replace(/\s+/g, " ");
  it("the sign-in preview has the real heading, Forgot password and Request to join, and no passkey button", () => {
    const t = text(html(<SignIn api={api} />));
    for (const s of [SIGN_IN.h, SIGN_IN.sub, SIGN_IN.forgot, SIGN_IN.joinLead, SIGN_IN.join]) expect(t).toContain(s);
    // email first, as the real page (AUTH-31): the address and Continue, and no password field until the next step
    expect(t).toContain("Step 1 of 3: Email"); expect(t).toContain(SIGN_IN.next); expect(html(<SignIn api={api} />)).not.toContain('type="password"');
    expect(t.toLowerCase()).not.toContain("passkey");
  });
  it("the invitation preview and the authenticator preview use the real headings and buttons", () => {
    const inv = text(html(<Create api={api} />));
    for (const s of [INVITE.h, INVITE.sub, INVITE.submit]) expect(inv).toContain(s);
    expect(inv).not.toContain("Create your account");
    const mfa = text(html(<Mfa api={api} />));
    for (const s of [ENROLL.h, ENROLL.sub]) expect(mfa).toContain(s);
    expect(mfa).not.toMatch(/Register passkey|Passkey \/ security key/);
  });
  it("the real sign-in takes these words from the same constants (no second copy to drift)", () => {
    const src = readFileSync(join(process.cwd(), "src/features/auth/LoginPage.tsx"), "utf8");
    for (const s of [SIGN_IN.sub, INVITE.sub, ENROLL.sub, "New to your company"]) expect(src).not.toContain(s);
    expect(src).toContain('from "./authCopy"');
  });
});
