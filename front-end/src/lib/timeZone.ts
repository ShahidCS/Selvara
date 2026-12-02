/* The time zone the screens show times in (phase 2, WS7). Every time is stored and sent in UTC; the reader sees it in, first, the zone they
   chose on Your account; else their company's default (Team & Rules, set by a company admin); else their browser's. Production reads both
   choices from the server with the session (GET /api/auth/session) and sends the zone in use with each request (X-Time-Zone), so "today" on
   the server is the reader's day. The demonstration keeps them in this browser. */
import { useSyncExternalStore } from "react";
import { createStore } from "./store";
import { validTimeZone } from "./rulesWs";

export interface ZonePrefs { user: string | null; company: string | null }
export const zoneStore = createStore<ZonePrefs>({ user: null, company: null });
/** The browser's own zone (UTC when it cannot say). */
export function browserZone(): string { try { return validTimeZone(Intl.DateTimeFormat().resolvedOptions().timeZone) ?? "UTC"; } catch { return "UTC"; } }
/** An IANA zone name the browser knows, or null. */
export const validZone = (tz: unknown): string | null => validTimeZone(tz) ?? null;
/** The zone in use: the person's own, else the company's default, else the browser's. */
export const effectiveZone = (p: ZonePrefs = zoneStore.get()): string => validZone(p.user) ?? validZone(p.company) ?? browserZone();
/** Where the zone in use comes from, for the settings' explanation. */
export const zoneSource = (p: ZonePrefs = zoneStore.get()): "user" | "company" | "browser" => (validZone(p.user) ? "user" : validZone(p.company) ? "company" : "browser");
/** Applies the choices the server returned (invalid names are dropped). */
export function setZones(p: Partial<ZonePrefs>) {
  zoneStore.set((s) => ({ user: "user" in p ? validZone(p.user) : s.user, company: "company" in p ? validZone(p.company) : s.company }));
}
/** Re-renders when either choice changes; returns the zone in use. */
export function useZone(): string {
  return useSyncExternalStore(zoneStore.subscribe, () => effectiveZone(), () => "UTC");
}
export function useZonePrefs(): ZonePrefs { return useSyncExternalStore(zoneStore.subscribe, () => zoneStore.get(), () => zoneStore.get()); }

const FALLBACK = ["UTC", "Europe/London", "Europe/Berlin", "Asia/Dubai", "Asia/Karachi", "Asia/Kolkata", "Asia/Singapore", "America/New_York", "America/Los_Angeles", "Australia/Sydney"];
/** Every zone the browser knows, for the pickers (a short list on a browser that cannot list them). */
export function zoneList(): string[] {
  try { const all = (Intl as unknown as { supportedValuesOf?: (k: string) => string[] }).supportedValuesOf?.("timeZone"); if (all?.length) return all.includes("UTC") ? all : ["UTC", ...all]; } catch { /* older browser */ }
  return FALLBACK;
}
