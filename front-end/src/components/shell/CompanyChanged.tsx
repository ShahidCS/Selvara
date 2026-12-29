import { useSyncExternalStore } from "react";
import { Icon } from "@/components/ui";
import { companyChange } from "@/lib/pageCompany";
import { landingPath } from "@/lib/rbac";
import { useApp } from "@/lib/store";

/** ACC-13: the browser's session moved to another company in another tab. This page keeps what it shows and what was typed, saves nothing (the
 *  server refuses), and offers the reload that opens the company the person now works in. Above every dialog: the refused save is often in one.
 *  `data-over-layer`: a dialog's Tab order includes the button (LayerProvider useDialog). */
export function CompanyChanged() {
  const now = useSyncExternalStore(companyChange.subscribe, () => companyChange.get().now, () => null);
  const here = useApp((s) => s.company?.name) ?? null;
  if (!now) return null;
  const reload = () => { if (now.roleId) window.location.assign(landingPath(now.roleId, "ws")); else window.location.reload(); };
  return (
    <div className="banner warn company-changed" role="alert" data-over-layer>
      <Icon name="alert" aria-hidden="true" />
      <span><strong>{now.name ? `You switched to ${now.name} in another tab.` : "You switched company in another tab."}</strong> This page still shows {here ?? "the company before"}, and nothing on it can be saved. Copy anything you typed, then reload.</span>
      <button type="button" className="btn btn-secondary sm" onClick={reload}><Icon name="refresh" />Reload</button>
    </div>
  );
}
