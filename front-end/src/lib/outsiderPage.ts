/* Why a page for people outside the company did not open (the vendor portal, the public Trust Center). The server's refusal says no more than
   this, and neither does the page: nothing about the company or its account. */
import { SECOND_STEP_FIRST } from "./vendorPage";

/** `gone`: the link or the page does not exist (any more), or nobody is signed in (or only halfway: the link in the email opens the second step); `notnow`: not available at the moment; `retry`: the request
 *  did not get through or the server was busy, so the same page may open in a moment. */
export type NotOpen = "gone" | "notnow" | "retry";
export const whyNotOpen = (status: number, code?: string): NotOpen => (code === SECOND_STEP_FIRST ? "gone" : status === 403 ? "notnow" : [400, 401, 404, 410].includes(status) ? "gone" : "retry");
/** What the page says for each: what happened, and what to do next. */
export const NOT_OPEN_TEXT: Record<Exclude<NotOpen, "gone">, { title: string; text: string }> = {
  notnow: { title: "This page is not available right now", text: "Try again later. If it stays like this, ask your contact at the company." },
  retry: { title: "This page could not be loaded", text: "Check your connection, wait a moment, then try again." },
};
