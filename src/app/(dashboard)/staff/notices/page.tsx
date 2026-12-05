import { NotificationSettingsPanel } from "@/components/features/notifications/notification-settings-dialog";
import { getStaffNotices } from "@/lib/staff-pwa/notices-runtime";
import { StaffNoticesList } from "@/components/features/staff-pwa/staff-notices-list";

export default async function StaffNoticesPage() {
  const result = await getStaffNotices();
  return <main className="staff-pwa-scope mx-auto max-w-[460px] space-y-4 px-[18px] pb-24 pt-5 text-[#163A2B]">
    <header>
      <p className="sp-kicker">Updates &amp; Alerts</p>
      <h1 className="font-display mt-1 text-[28px] font-normal leading-tight text-[#163A2B]">Notices</h1>
    </header>
    <details className="rounded-[20px] border border-[#DEDFD5] bg-[#FFFDF8] p-3.5">
      <summary className="cursor-pointer list-none text-xs font-bold text-[#163A2B]">
        Notification settings
      </summary>
      <div className="mt-3">
        <NotificationSettingsPanel role="staff" compact />
      </div>
    </details>
    <p className="text-sm text-[#6B766E]">Current updates for your work. Attendance actions remain in Attendance.</p>
    {result.error ? <p role="alert" className="rounded-2xl border border-[#DFC2BD] bg-[#FAF0EE] p-3 text-sm text-[#A44B3F]">{result.error}</p>
      : result.items.length ? <StaffNoticesList items={result.items} /> : <p className="rounded-[22px] border border-[#DEDFD5] bg-[#FFFDF8] p-5 text-sm text-[#6B766E]">No current notices.</p>}
  </main>;
}
