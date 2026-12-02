import { useLayer } from "@/hooks/useLayer";
import { apiMessage } from "@/components/kit/serverRequests";
import { ZonePicker } from "@/components/kit/ZonePicker";
import { browserZone, useZonePrefs } from "@/lib/timeZone";
import { setCompanyZone } from "@/services/timeZone";

/* WS7: the company's default time zone, in Team & Rules. Times are stored in UTC and shown in each person's zone: their own choice (Your
   account), else this default, else their browser's. Only a company admin sets it; the server records it in the audit log with the value
   before and after. */
export function TimeZoneSetting({ manage }: { manage: boolean }) {
  const L = useLayer(); const prefs = useZonePrefs();
  const save = async (tz: string | null) => {
    try { await setCompanyZone(tz); L.toast(tz ? `Company time zone: ${tz.replace(/_/g, " ")}` : "Company time zone cleared: each person's browser decides"); }
    catch (e) { L.toast(apiMessage(e, "Could not change the company time zone"), false); }
  };
  return (
    <div data-testid="company-time-zone">
      <div className="sectitle" style={{ marginTop: 0 }}>Company time zone</div>
      <p className="field help" style={{ margin: "0 0 8px" }}>Selvara keeps every time in UTC and shows it in each person&apos;s time zone, with the zone&apos;s name. This is the default for everyone in your company who has not chosen their own on Your account; without it, each person&apos;s browser decides. Dates without a time (due dates, effective dates) are shown as they are. A change applies at once and is recorded in the audit log with the value before and after.</p>
      <ZonePicker id="company-tz" label="Default time zone" value={prefs.company} none="Not set: each person's browser" fallback={browserZone()} onSave={save} disabled={!manage}
        help={manage ? undefined : "Only a company admin can change it."} />
    </div>
  );
}
