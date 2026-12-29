import { afterEach, describe, expect, it, vi } from "vitest";
import { forgetLayout, initialsOf, pickLayout } from "@/features/auth/authLogic";
import { INVITE } from "@/features/auth/authCopy";
import { standaloneTheme } from "@/components/shell/AppShell";
import { AUTH_LAYOUTS, EXAMPLES, LAYOUT_KEY, LEGAL_LINKS, POSTURE, WHATS_NEW } from "@/features/auth/authContent";

/* CONTROLS AUTH-31: the sign-in page's layout is picked at random per visit and kept for the tab; it is presentation only. What stands
   beside the form is static: no release note and no footer link is shown until its owner sets one. */
function storage() { const m = new Map<string, string>(); return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => { m.set(k, v); }, removeItem: (k: string) => { m.delete(k); }, m }; }
afterEach(() => { vi.unstubAllGlobals(); });

describe("the sign-in page's layout", () => {
  it("picks one of the two layouts at random and keeps it for the tab", () => {
    const s = storage(); vi.stubGlobal("window", { sessionStorage: s });
    expect(pickLayout(() => 0)).toBe("preview"); expect(s.m.get(LAYOUT_KEY)).toBe("preview");
    expect(pickLayout(() => 0.99)).toBe("preview"); // kept: the page does not change between the password and the code
    forgetLayout(); expect(s.m.has(LAYOUT_KEY)).toBe(false);
    expect(pickLayout(() => 0.99)).toBe("tour"); expect(pickLayout(() => 1)).toBe("tour");
  });
  it("uses both layouts over many visits, and ignores a stored value it does not know", () => {
    const seen = new Set<string>();
    for (let i = 0; i < 200; i++) { vi.stubGlobal("window", { sessionStorage: storage() }); seen.add(pickLayout()); }
    expect([...seen].sort()).toEqual([...AUTH_LAYOUTS].sort());
    const s = storage(); s.setItem(LAYOUT_KEY, "<script>"); vi.stubGlobal("window", { sessionStorage: s });
    expect(AUTH_LAYOUTS).toContain(pickLayout());
  });
  it("still picks when the browser blocks storage", () => {
    vi.stubGlobal("window", { get sessionStorage(): Storage { throw new Error("blocked"); } });
    expect(AUTH_LAYOUTS).toContain(pickLayout()); expect(() => forgetLayout()).not.toThrow();
  });
});
describe("what stands beside the form", () => {
  it("shows no release note and no footer link until its owner sets one", () => { expect(WHATS_NEW).toBeNull(); expect(LEGAL_LINKS).toEqual([]); });
  it("holds only invented examples: no personal name, no email address and no real company", () => {
    const text = JSON.stringify([EXAMPLES, POSTURE]);
    expect(text).not.toMatch(/@/); for (const x of Object.values(EXAMPLES)) expect(x.rows).toHaveLength(3);
  });
  it("draws the inviter's initials", () => { expect(initialsOf("Jordan Avery")).toBe("JA"); expect(initialsOf(" amira  khan  malik ")).toBe("AK"); expect(initialsOf("")).toBe("?"); });
});
describe("the theme of the pages outside the app shell", () => {
  it("the sign-in pages always follow the device's setting; the others keep the theme chosen in this browser", () => {
    for (const chosen of ["light", "dark", "auto"]) { expect(standaloneTheme("/login", chosen)).toBe("auto"); expect(standaloneTheme("/sso/callback", chosen)).toBe("auto"); }
    expect(standaloneTheme("/vendor-portal", "dark")).toBe("dark"); expect(standaloneTheme("/trust/northwind", "light")).toBe("light");
    expect(standaloneTheme("/login-help", "dark")).toBe("dark"); // only the sign-in routes themselves
  });
});
describe("the page after an invitation is accepted", () => {
  it("says to sign in, and never that something was sent", () => { expect(INVITE.sentH).toBe("Now sign in"); expect(INVITE.sentH + INVITE.sentSub).not.toMatch(/\bsent\b/i); });
});
