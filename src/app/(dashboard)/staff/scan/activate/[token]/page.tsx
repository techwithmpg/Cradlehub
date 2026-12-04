import { DeviceRecoveryScreen } from "@/components/features/attendance/device-recovery-screen";
import { getRecoveryTokenPreview } from "@/lib/attendance/device-recovery";

export default async function StaffScanActivationPage({
  params,
}: {
  params: Promise<{ token: string }>;
}) {
  const { token } = await params;
  const preview = await getRecoveryTokenPreview(token);
  return (
    <main className="staff-pwa-scope grid min-h-svh place-items-center bg-[#F7F3EB] p-4 text-[#163A2B]">
      <DeviceRecoveryScreen token={token} preview={preview} />
    </main>
  );
}
