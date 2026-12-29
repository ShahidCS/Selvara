import Link from "next/link";

/** Where a second platform super admin decides a platform request: the tab as the menu and the page name it. */
export const REQUESTS_PLACE = "Customers & Usage, Requests";
export const REQUESTED_TEXT = `Requested. A second platform super admin approves it in ${REQUESTS_PLACE}`;
export const RequestsLink = () => <Link href="/admin/customers/requests">{REQUESTS_PLACE}</Link>;
