import { localDayOf, localTimeOn } from "@/lib/rulesWs";
import { formatClock, zoneAbbr } from "@/lib/format";

/* A date and a time typed on a page, read in the time zone the page shows its times in (lib/timeZone.ts). */
export interface Moment { day: string; time: string }
export const momentOf = (ms: number | null, tz: string): Moment => (ms === null ? { day: "", time: "" } : { day: localDayOf(ms, tz), time: formatClock(ms, tz).slice(0, 5) });
/** Milliseconds (UTC), or NaN while the date or the time is missing. */
export const momentMs = (m: Moment, tz: string): number => (/^\d{4}-\d{2}-\d{2}$/.test(m.day) && /^\d{2}:\d{2}$/.test(m.time) ? localTimeOn(m.day, m.time, tz) : NaN);
export const sameMoment = (a: Moment, b: Moment): boolean => a.day === b.day && a.time === b.time;
/** "Europe/London time (GMT)": the zone in words, beside every time that is typed. */
export const zoneText = (tz: string, at: number): string => { const a = zoneAbbr(tz, at); return tz === a ? `${tz} time` : `${tz.replace(/_/g, " ")} time (${a})`; };
