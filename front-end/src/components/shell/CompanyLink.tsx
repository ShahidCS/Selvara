import { useState } from "react";
import { Empty, Icon } from "@/components/ui";
import { switchCompany } from "@/services/authApi";
import { sodMessage } from "@/lib/approvalFlow";
import { useLayer } from "@/hooks/useLayer";

/** A link that names another company the person is an active member of (lib/companyLink.ts): the page says so instead of showing this company's
 *  record of the same number, and offers the switch. Switching stays the person's own act, with the server's rules for it (single sign-on). */
export function CompanyLink({ company, here, path, home }: { company: { ref: string; name: string }; here: string; path: string; home: () => void }) {
  const L = useLayer(); const [busy, setBusy] = useState(false);
  const go = async () => {
    setBusy(true);
    try { await switchCompany(company.ref); window.location.assign(path); } catch (e) { setBusy(false); L.toast(sodMessage(e, "Could not switch company"), false); }
  };
  return (
    <div className="page"><Empty icon="swap" title={`This link is for ${company.name}`} action={(
      <div className="btngrp"><button className="btn btn-primary" disabled={busy} onClick={() => void go()}><Icon name="refresh" />Switch to {company.name}</button><button className="btn btn-secondary" onClick={home}>Stay in {here}</button></div>
    )}>You are working in {here}. Switch company to open the page. Your other tabs move to {company.name} too.</Empty></div>
  );
}
