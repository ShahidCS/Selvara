import { describe, expect, it } from "vitest";
import { formatClock, formatDay, formatInstant, formatWhen, parseWhen, relTime, whenSortKey, zoneAbbr } from "@/lib/format";
import { effectiveZone, setZones, zoneSource, zoneStore } from "@/lib/timeZone";
import { demoEntries, demoInstant, stampsOf } from "@/services/activity";
import type { WsEntry } from "@/lib/audit";

/* WS7 (phase 2): times are stored in UTC and shown in the reader's zone with the zone's name; days stay days; lists say how long ago. */
const AT = Date.parse("2026-12-01T09:09:00Z");

describe("showing a server time", () => {
  it("names the zone: an abbreviation where English has one, else the offset", () => {
    expect(zoneAbbr("Asia/Karachi", AT)).toBe("PKT");
    expect(zoneAbbr("Europe/London", AT)).toBe("GMT");
    expect(zoneAbbr("Europe/London", Date.parse("2026-07-01T09:00:00Z"))).toBe("BST");
    expect(zoneAbbr("America/New_York", AT)).toBe("EST");
    expect(zoneAbbr("UTC", AT)).toBe("UTC");
    expect(zoneAbbr("Asia/Kathmandu", AT)).toMatch(/^GMT\+5:45$/);
  });
  it("an instant in full, in the reader's zone: '1 Dec 2026, 14:09 PKT'", () => {
    expect(formatInstant(AT, "Asia/Karachi")).toBe("1 Dec 2026, 14:09 PKT");
    expect(formatInstant(AT, "UTC")).toBe("1 Dec 2026, 09:09 UTC"); expect(formatClock(AT, "Asia/Karachi")).toBe("14:09 PKT");
    expect(formatInstant(Date.parse("2026-12-01T23:30:00Z"), "Asia/Karachi")).toBe("2 Dec 2026, 04:30 PKT"); // the reader's day, not UTC's
    expect(formatWhen("2026-12-01T09:09:00.000Z", "America/New_York")).toBe("1 Dec 2026, 04:09 EST");
    expect(formatWhen(AT, "Asia/Dubai")).toBe("1 Dec 2026, 13:09 GST");
    expect(formatWhen("2026-11-28 14:09 UTC", "Asia/Karachi")).toBe("28 Nov 2026, 19:09 PKT"); // the server's older UTC stamps
  });
  it("a date-only value stays a date in every zone: no time is invented", () => {
    for (const tz of ["Pacific/Kiritimati", "Pacific/Pago_Pago", "UTC", "Asia/Karachi"]) expect(formatWhen("2026-12-01", tz)).toBe("1 Dec 2026");
    expect(parseWhen("2026-12-01")).toEqual({ kind: "day", day: "2026-12-01" });
    expect(parseWhen("2026-02-30")).toEqual({ kind: "text", text: "2026-02-30" });
    expect(formatWhen("01 Dec 2026", "UTC")).toBe("1 Dec 2026"); expect(parseWhen("28 Oct 2026")).toEqual({ kind: "day", day: "2026-10-28" }); // older days written for reading
    expect(formatWhen("Today 02:10", "UTC")).toBe("Today 02:10"); expect(formatWhen("31 Feb 2026", "UTC")).toBe("31 Feb 2026"); // other text as it is
    expect(formatDay("2026-01-05")).toBe("5 Jan 2026");
    expect(formatWhen(null, "UTC")).toBe(""); expect(formatWhen("", "UTC")).toBe("");
  });
  it("relative times for lists, the date after a week; days and instants sort on one line", () => {
    const now = AT;
    expect(relTime(now - 20_000, now, "UTC")).toBe("just now");
    expect(relTime(now - 5 * 60_000, now, "UTC")).toBe("5m ago");
    expect(relTime(now - 2 * 3600_000, now, "UTC")).toBe("2h ago");
    expect(relTime(now - 3 * 86400_000, now, "UTC")).toBe("3d ago");
    expect(relTime(now + 2 * 3600_000, now, "UTC")).toBe("in 2h");
    expect(relTime(now - 10 * 86400_000, now, "Asia/Karachi")).toBe("21 Nov 2026");
    expect(whenSortKey("2026-12-01T09:09:00Z")).toBeGreaterThan(whenSortKey("2026-12-01"));
    expect(whenSortKey("2026-11-30T23:59:00Z")).toBeLessThan(whenSortKey("2026-12-01"));
  });
});

describe("the zone in use", () => {
  it("is the person's own, else the company's default, else the browser's; invalid names are ignored", () => {
    setZones({ user: null, company: null }); expect(zoneSource()).toBe("browser");
    setZones({ company: "Asia/Karachi" }); expect(effectiveZone()).toBe("Asia/Karachi"); expect(zoneSource()).toBe("company");
    setZones({ user: "Europe/London" }); expect(effectiveZone()).toBe("Europe/London"); expect(zoneSource()).toBe("user");
    setZones({ user: "Mars/Olympus_Mons" }); expect(zoneStore.get().user).toBeNull(); expect(effectiveZone()).toBe("Asia/Karachi");
    setZones({ user: null, company: null });
  });
});

describe("the demonstration's Activity and stamps", () => {
  it("reads the in-browser log: the record's entries, newest first, with the delegator from the entry's words", () => {
    const log: WsEntry[] = [
      { seq: 1, prev: "", hash: "", at: "2026-11-01 10:00", actor: "Jordan Avery", action: "risk.created", target: "R-7 Card data", cat: "Risk" },
      { seq: 2, prev: "", hash: "", at: "2026-11-02 11:30", actor: "Priya Nair", action: "risk.approved", target: "R-7 approved by Priya Nair on behalf of Casey Morgan (delegation)", cat: "Risk" },
      { seq: 3, prev: "", hash: "", at: "2026-11-03 09:00", actor: "Jordan Avery", action: "risk.created", target: "R-70 Another", cat: "Risk" },
    ];
    expect(demoEntries("risk", "R-7", log).map((e) => e.seq)).toEqual([2, 1]);
    expect(demoInstant("2026-11-01 10:00")).toBe(new Date(2026, 10, 1, 10, 0).toISOString());
    expect(demoInstant("not a time")).toBeNull();
    expect(stampsOf("risk", { id: "R-7", _stamps: { createdAt: "2026-11-01T10:00:00.000Z", createdBy: "Jordan Avery", updatedAt: "2026-11-01T10:00:00.000Z", updatedBy: "Jordan Avery" } }, true)).toMatchObject({ createdBy: "Jordan Avery" });
    expect(stampsOf("risk", { id: "R-7" }, true)).toBeNull(); // production: only the server's stamps
  });
});
