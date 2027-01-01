import { describe, expect, it } from "vitest";
import { recordNameOf } from "@/lib/recordName";
import { DATA } from "@/lib/data";

describe("the breadcrumb and the browser tab", () => {
  it("name the person of a person's page, and never show an id that says nothing", () => {
    const p = DATA.people[0]; expect(recordNameOf(p.id, null, "people")).toBe(p.name);
    expect(recordNameOf("00000000-0000-4000-8000-000000000009", null, "people")).toBe("Person");
    expect(recordNameOf("new", null, "people")).toBe("new"); expect(recordNameOf("RK-01", null, "risk")).toBe("RK-01");
  });
});
