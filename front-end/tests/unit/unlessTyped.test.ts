import { describe, expect, it } from "vitest";
import { unlessTyped } from "@/lib/unlessTyped";

describe("a field after its text was saved", () => {
  it("is cleared, or shows the saved value, when nothing was typed since", () => {
    expect(unlessTyped("sent", "")("sent")).toBe(""); expect(unlessTyped("Example.test\n", "example.test")("Example.test\n")).toBe("example.test");
    const picked = ["a", "b"]; expect(unlessTyped(picked, ["b", "a"])(picked)).toEqual(["b", "a"]);
  });
  it("keeps what was typed since, also when it was emptied", () => {
    expect(unlessTyped("sent", "")("sent and more")).toBe("sent and more"); expect(unlessTyped("sent", "saved")("")).toBe("");
  });
});
