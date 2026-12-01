/* The time zone choices (phase 2, WS7): the company's default (a company admin, Team & Rules) and the person's own (Your account). Production:
   GET and POST /api/ws/time-zone (the default; only a company admin may set it) and GET and PUT /api/me/time-zone (the person's own), each
   checked and audited by the server with the value before and after; both come with the session (GET /api/auth/session). The demonstration
   keeps them in this browser and writes the same audit entries to its log. */
import { wsLog } from "@/lib/audit";
import { assertRole, SodError } from "@/lib/sod";
import { setZones, validZone, zoneStore } from "@/lib/timeZone";
import { apiFetch, viaApi } from "./http";

const KEY = "selvara.timezone.v1";
const label = (tz: string | null, none: string) => tz ?? none;
function demoSave() { try { localStorage.setItem(KEY, JSON.stringify(zoneStore.get())); } catch { /* storage unavailable: kept for this page only */ } }
/** Demonstration: the choices kept in this browser. */
export function loadDemoZones() {
  try { const o = JSON.parse(localStorage.getItem(KEY) || "{}"); if (o && typeof o === "object") setZones({ user: validZone(o.user), company: validZone(o.company) }); } catch { /* none kept */ }
}
const check = (tz: string | null): string | null => {
  if (tz === null || tz === "") return null;
  const z = validZone(tz); if (!z) throw new SodError("Choose a time zone from the list."); return z;
};

/** A company admin sets the company's default zone, or clears it (null: each person's browser decides). */
export function setCompanyZone(tz: string | null): Promise<string | null> {
  return viaApi<string | null>(() => {
    assertRole("set the company's time zone", "admin");
    const z = check(tz); const before = zoneStore.get().company; if (z === before) return z;
    wsLog("team.time_zone.changed", `${label(before, "each person's browser")} → ${label(z, "each person's browser")}`, "Security");
    setZones({ company: z }); demoSave(); return z;
  }, async () => {
    const r = await apiFetch<{ timeZone: string | null }>("/ws/time-zone", { method: "POST", body: JSON.stringify({ timeZone: tz }) });
    setZones({ company: r.timeZone }); return r.timeZone;
  });
}
/** The person chooses their own zone, or clears it (null: the company's default). */
export function setMyZone(tz: string | null): Promise<string | null> {
  return viaApi<string | null>(() => {
    const z = check(tz); const before = zoneStore.get().user; if (z === before) return z;
    wsLog("account.time_zone.changed", `${label(before, "company default")} → ${label(z, "company default")}`, "Access");
    setZones({ user: z }); demoSave(); return z;
  }, async () => {
    const r = await apiFetch<{ timeZone: string | null }>("/me/time-zone", { method: "PUT", body: JSON.stringify({ timeZone: tz }) });
    setZones({ user: r.timeZone }); return r.timeZone;
  });
}
