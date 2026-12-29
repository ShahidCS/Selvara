/* Production (API mode): the notification feed behind the bell (phase 4a). The server keeps the notices, decides which are the person's own
 * (their account, and the company their session works in) and their read state (GET /api/me/notices, POST .../read, .../read-all). This only
 * copies the newest page in, pages further on request, and keeps the unread count for the bell's badge. The demonstration build keeps its
 * own derived bell (lib/notifications.ts). */
import { useSyncExternalStore } from "react";
import { createStore } from "@/lib/store";
import { API_ON } from "@/lib/rbac";
import { apiFetch, isCompanyMoved } from "./http";

/** A notice as the server sends it: its text, when, the page of its record (an internal path, or null) and whether it was read. */
export interface Notice { id: string; at: string; text: string; path: string | null; read: boolean }
interface Page { notices: Notice[]; unread: number; next: string | null }
export const noticeFeed = createStore<{ items: Notice[]; unread: number; next: string | null; loaded: boolean; error: string }>({ items: [], unread: 0, next: null, loaded: false, error: "" });
export const useNoticeFeed = () => useSyncExternalStore(noticeFeed.subscribe, noticeFeed.get, noticeFeed.get);
/** Only internal pages are ever opened from a notice (the server checks the same when it writes one). */
export const safeNoticePath = (p: string | null | undefined): string | null => (typeof p === "string" && /^\/(ws|auth|admin|help)(\/(?!\.\.?(\/|$))[A-Za-z0-9._-]+)*$/.test(p) ? p : null);

let inflight: Promise<void> | null = null;
/** The newest page and the unread count (also after every change the workspace reloads for, and every minute while the shell is open). */
export function refreshNotices(): Promise<void> {
  if (!API_ON) return Promise.resolve();
  if (inflight) return inflight;
  inflight = apiFetch<Page>("/me/notices")
    .then((p) => noticeFeed.set({ items: p.notices, unread: p.unread, next: p.next, loaded: true, error: "" }))
    .catch((e: unknown) => isCompanyMoved(e) ? undefined : noticeFeed.set({ error: "Could not load your notifications. Try again in a moment.", loaded: true }))
    .finally(() => { inflight = null; });
  return inflight;
}
/** The next (older) page. */
export async function moreNotices(): Promise<void> {
  const { next } = noticeFeed.get(); if (!next) return;
  const p = await apiFetch<Page>(`/me/notices/before/${encodeURIComponent(next)}`);
  noticeFeed.set((s) => ({ items: [...s.items, ...p.notices.filter((n) => !s.items.some((x) => x.id === n.id))], next: p.next, unread: p.unread }));
}
export async function markNoticeRead(id: string): Promise<void> {
  if (noticeFeed.get().items.find((n) => n.id === id)?.read) return;
  const r = await apiFetch<{ unread: number }>(`/me/notices/${encodeURIComponent(id)}/read`, { method: "POST", body: "{}" });
  noticeFeed.set((s) => ({ items: s.items.map((n) => (n.id === id ? { ...n, read: true } : n)), unread: r.unread }));
}
export async function markAllNoticesRead(): Promise<number> {
  const r = await apiFetch<{ marked: number; unread: number }>("/me/notices/read-all", { method: "POST", body: "{}" });
  noticeFeed.set((s) => ({ items: s.items.map((n) => ({ ...n, read: true })), unread: r.unread }));
  return r.marked;
}
/** Another company or a sign-out: nothing of the previous feed stays. */
export const clearNotices = () => noticeFeed.set({ items: [], unread: 0, next: null, loaded: false, error: "" });
