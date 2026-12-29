import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

/* What a tab keeps when a session ends, in production (lib/sessionEnd.ts): the text belongs to one person in one company. Another person, the
   same person in another company, or a record that does not say whose it is, gets no text. The forms themselves are covered in the browser
   (e2e/api/typed-text-kept.api.spec.ts). Synthetic people and companies only. */
class Tab { m = new Map<string, string>(); getItem(k: string) { return this.m.get(k) ?? null; } setItem(k: string, v: string) { this.m.set(k, v); } removeItem(k: string) { this.m.delete(k); } }
const tab = new Tab(); const local = new Tab();
/** The page: one field, as the capture and the restore see it. `changed`: the person's own (here: filled for them from a document). `of`: the
 *  record the part of the page around it shows. */
const page = { changed: false, of: "" };
const field = { id: "is-title", value: "", type: "text", disabled: false, readOnly: false, dataset: {}, getAttribute: () => null, dispatchEvent: () => true,
  closest: (q: string) => (q === ".field.prefilled" ? (page.changed ? {} : null) : q === "[data-draft-of]" && page.of ? { dataset: { draftOf: page.of } } : null) };
class FakeInput { }
let S: typeof import("@/lib/sessionEnd"); let session: typeof import("@/lib/session");
beforeAll(async () => {
  vi.stubEnv("NEXT_PUBLIC_API_MODE", "http"); vi.stubEnv("NEXT_PUBLIC_API_BASE_URL", "https://api.example.test"); vi.resetModules();
  vi.stubGlobal("sessionStorage", tab); vi.stubGlobal("localStorage", local);
  for (const n of ["HTMLButtonElement", "HTMLTextAreaElement", "HTMLSelectElement"]) vi.stubGlobal(n, class { });
  Object.defineProperty(FakeInput.prototype, "value", { set(this: typeof field, v: string) { Object.defineProperty(this, "value", { value: v, writable: true, configurable: true }); }, configurable: true });
  vi.stubGlobal("HTMLInputElement", FakeInput);
  vi.stubGlobal("window", { location: { pathname: "/ws/issues/new", search: "" } });
  vi.stubGlobal("document", { querySelector: () => null, getElementById: (id: string) => (id === "content" ? { querySelectorAll: () => [field] } : id === "is-title" ? field : null) });
  S = await import("@/lib/sessionEnd"); session = await import("@/lib/session");
});
afterAll(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); vi.resetModules(); });
beforeEach(() => { tab.m.clear(); page.changed = false; page.of = ""; field.value = "Firewall rule left open"; });
const NORTH = { ref: "northwind", name: "Northwind Payments" }, SOUTH = { ref: "contoso", name: "Contoso Bank" };
const as = (mark: string | null, company = NORTH, name = "Alex Kim") => session.applyServerSession("admin", name, company, undefined, null, mark);
/** A form with unsaved text, and the session ends. */
const ends = (version?: number) => { const done = S.draftOpened(); S.keepForResume(S.snapshot(version === undefined ? undefined : () => version), "ended"); done(); session.signOut(false); field.value = ""; };
const back = () => { S.resumePathFor(() => true); return S.restoreFields("/ws/issues/new"); };

describe("text kept when a session ends belongs to one person in one company", () => {
  it("the same person in the same company gets it back, once", () => {
    as("mark-alex"); ends(); as("mark-alex");
    expect(S.resumePathFor(() => true)).toBe("/ws/issues/new");
    expect(S.restoreFields("/ws/issues/new")).toBe(1); expect(field.value).toBe("Firewall rule left open");
    expect(tab.m.size).toBe(0);
  });
  it("another person of the same name and role, or the same person in another company, gets nothing and the record is deleted", () => {
    as("mark-alex"); ends(); as("mark-other"); expect(back()).toBe(0); expect(field.value).toBe(""); expect(tab.m.size).toBe(0);
    session.signOut(false); as("mark-alex"); field.value = "Firewall rule left open"; ends(); as("mark-alex", SOUTH);
    expect(back()).toBe(0); expect(field.value).toBe(""); expect(tab.m.size).toBe(0);
  });
  it("no text is kept while the server has not said who is signed in, nor given back from a record that does not say whose it is", () => {
    as(null); ends(); expect(S.peekResume()?.path).toBe("/ws/issues/new"); expect(S.peekResume()?.fields).toBeUndefined();
    as("mark-alex");
    tab.setItem("selvara.resume", JSON.stringify({ path: "/ws/issues/new", who: "Alex Kim|admin", at: Date.now(), why: "ended", fields: { "is-title": "Older text" } }));
    expect(S.resumePathFor(() => true)).toBe("/ws/issues/new"); expect(S.restoreFields("/ws/issues/new")).toBe(0); expect(field.value).toBe("");
  });
  it("signing out deletes it; a session that ends does not", () => {
    as("mark-alex"); ends(); expect(tab.m.size).toBe(1);
    as("mark-alex"); session.signOut(); expect(tab.m.size).toBe(0);
  });
  it("without an open form nothing is kept but the page", () => {
    as("mark-alex"); S.keepForResume(S.snapshot(), "ended"); expect(S.peekResume()?.fields).toBeUndefined();
  });
  it("what the person changed is put back over the page's value; a field they did not change only fills an empty one", () => {
    as("mark-alex"); ends(); field.value = "Saved by a colleague"; as("mark-alex"); expect(back()).toBe(0); expect(field.value).toBe("Saved by a colleague"); expect(tab.m.size).toBe(0);
    page.changed = true; field.value = "Firewall rule left open"; ends(); field.value = "Saved by a colleague"; as("mark-alex"); expect(back()).toBe(1); expect(field.value).toBe("Firewall rule left open");
  });
  it("text typed on one record of a page goes back to that record only", () => {
    as("mark-alex"); page.changed = true; page.of = "RK-01"; ends(); as("mark-alex"); expect(S.keptRecord("/ws/issues/new")).toBe("RK-01");
    page.of = "RK-02"; expect(S.keptFieldsHere()).toBe(false); expect(S.restoreFields("/ws/issues/new", false)).toBe(0); expect(field.value).toBe("");
    page.of = "RK-01"; expect(S.keptFieldsHere()).toBe(true); expect(S.restoreFields("/ws/issues/new", false)).toBe(1); expect(field.value).toBe("Firewall rule left open"); expect(tab.m.size).toBe(0);
  });
  it("the page can tell that the record was changed after the text was typed", () => {
    as("mark-alex"); ends(3); as("mark-alex"); expect(S.changedSince(() => 3)).toBe(false); expect(S.changedSince(() => null)).toBe(false); expect(S.changedSince(() => 4)).toBe(true);
    ends(); expect(S.changedSince(() => 4)).toBe(false);
  });
  it("a request's texts are found at any depth, trimmed", () => {
    expect([...S.textsIn({ a: " one ", b: [{ c: "two" }, 3], d: null })]).toEqual(["one", "two", "3"]);
  });
});
