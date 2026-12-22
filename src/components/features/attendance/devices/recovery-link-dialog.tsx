"use client";

import { useId, useMemo, useState, useTransition } from "react";
import { CheckCircle2, Copy, Link2, Send } from "lucide-react";
import { toast } from "sonner";
import { generateDeviceRecoveryLinkAction } from "@/app/(dashboard)/crm/attendance/actions";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { formatAttendanceDateTime } from "@/components/features/attendance/attendance-ui";
import { formatDeviceReason } from "@/lib/attendance/device-display";
import { ACTIVE_ATTENDANCE_DEVICE_LIMIT } from "@/lib/attendance/device-policy";
import type {
  AttendanceDeviceRegistryData,
  AttendanceDeviceRegistryEntry,
  DeviceRecoveryReason,
  PendingDeviceRecoveryLink,
  RecoveryLinkResult,
} from "@/lib/attendance/types";

const RECOVERY_REASONS: Array<{ value: DeviceRecoveryReason; label: string; revoke: boolean }> = [
  { value: "browser_data_cleared", label: "Browser data cleared", revoke: false },
  { value: "replacement_phone", label: "Replacement phone", revoke: false },
  { value: "lost_phone", label: "Lost phone", revoke: true },
  { value: "device_cookie_expired", label: "Browser connection expired", revoke: false },
  { value: "support_recovery", label: "Support recovery", revoke: false },
  { value: "security_concern", label: "Security concern", revoke: true },
  { value: "other", label: "Other", revoke: false },
];

const TTL_OPTIONS = [15, 30, 60] as const;

export function RecoveryLinkDialog({
  open,
  onOpenChange,
  registry,
  entry,
  initialStaffId,
  onGenerated,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  registry: AttendanceDeviceRegistryData;
  entry: AttendanceDeviceRegistryEntry | null;
  initialStaffId?: string | null;
  onGenerated: (link: PendingDeviceRecoveryLink, result: RecoveryLinkResult) => void;
}) {
  const [staffId, setStaffId] = useState(
    initialStaffId ?? entry?.staffId ?? registry.staffOptions[0]?.id ?? ""
  );
  const [reason, setReason] = useState<DeviceRecoveryReason>("browser_data_cleared");
  const [ttl, setTtl] = useState<15 | 30 | 60>(30);
  const [deliveryMethod, setDeliveryMethod] = useState<"staff_profile" | "copy_link">(
    "staff_profile"
  );
  const [revokePrevious, setRevokePrevious] = useState(false);
  const [previousDeviceId, setPreviousDeviceId] = useState(() => {
    const initialId = initialStaffId ?? entry?.staffId ?? registry.staffOptions[0]?.id ?? "";
    const atLimit = registry.activeDevices.filter((device) => device.staffId === initialId).length
      >= ACTIVE_ATTENDANCE_DEVICE_LIMIT;
    // When at the phone limit, require an intentional verified choice.
    return atLimit ? "" : (entry?.device?.isActive ? entry.device.id : "");
  });
  const [result, setResult] = useState<RecoveryLinkResult | null>(null);
  const [isPending, startTransition] = useTransition();
  const idPrefix = useId();

  const selectedStaff = registry.staffOptions.find((staff) => staff.id === staffId) ?? null;
  const activeDevices = useMemo(
    () => registry.activeDevices.filter((device) => device.staffId === staffId),
    [registry.activeDevices, staffId]
  );
  const atDeviceLimit = activeDevices.length >= ACTIVE_ATTENDANCE_DEVICE_LIMIT;
  const willReplaceDevice = revokePrevious || atDeviceLimit;
  const requiresPreviousSelection = willReplaceDevice &&
    !activeDevices.some((device) => device.id === previousDeviceId);

  function changeStaff(nextStaffId: string) {
    setStaffId(nextStaffId);
    const nextActiveDevices = registry.activeDevices.filter(
      (device) => device.staffId === nextStaffId
    );
    const nextAtLimit = nextActiveDevices.length >= ACTIVE_ATTENDANCE_DEVICE_LIMIT;
    if (nextAtLimit) {
      setPreviousDeviceId("");
      return;
    }
    if (revokePrevious && nextActiveDevices.length === 1) {
      setPreviousDeviceId(nextActiveDevices[0]?.id ?? "");
      return;
    }
    setPreviousDeviceId("");
  }

  function changeReason(nextReason: DeviceRecoveryReason) {
    const config = RECOVERY_REASONS.find((item) => item.value === nextReason);
    setReason(nextReason);
    setRevokePrevious(Boolean(config?.revoke));
    if (config?.revoke && activeDevices.length === 1) {
      setPreviousDeviceId(activeDevices[0]?.id ?? "");
    }
  }

  function generate() {
    if (!staffId || requiresPreviousSelection) return;
    startTransition(async () => {
      const response = await generateDeviceRecoveryLinkAction({
        staffId,
        branchId: registry.branchId,
        reason,
        expiresInMinutes: ttl,
        deliveryMethod,
        revokePreviousDeviceId: willReplaceDevice ? previousDeviceId : undefined,
      });
      if (!response.success) {
        toast.error(response.error);
        return;
      }
      const pendingLink: PendingDeviceRecoveryLink = {
        id: response.data.tokenId,
        staffId,
        staffName: response.data.staffName,
        staffNickname: null,
        branchId: registry.branchId,
        branchName: response.data.branchName,
        reason,
        createdAt: new Date().toISOString(),
        expiresAt: response.data.expiresAt,
        revokePreviousDeviceId: willReplaceDevice ? previousDeviceId : null,
        deliveryMethod,
      };
      setResult(response.data);
      onGenerated(pendingLink, response.data);
      toast.success(
        deliveryMethod === "staff_profile"
          ? "Connection request sent to Staff Profile."
          : "Secure connection link ready."
      );
    });
  }

  async function copy(value: string, label: string) {
    await navigator.clipboard.writeText(value);
    toast.success(`${label} copied.`);
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="flex max-h-[90dvh] w-[min(100%-1rem,560px)] max-w-none flex-col gap-0 overflow-hidden p-0 sm:max-w-xl">
        {!result ? (
          <>
            <DialogHeader className="shrink-0 border-b border-stone-200 p-5 pr-12">
              <DialogTitle>Connect Attendance browser</DialogTitle>
              <DialogDescription>
                Send the staff member one secure connection request. Staff Profile is the default
                because the raw token stays hidden.
              </DialogDescription>
            </DialogHeader>
            <div className="min-h-0 flex-1 overflow-y-auto p-5">
              <div className="grid gap-4">
              <div className="grid gap-1">
                <label
                  htmlFor={`${idPrefix}-staff`}
                  className="text-xs font-bold uppercase text-stone-500"
                >
                  Staff
                </label>
                <select
                  id={`${idPrefix}-staff`}
                  value={staffId}
                  onChange={(event) => changeStaff(event.target.value)}
                  className="h-9 rounded-lg border border-stone-200 px-3 text-sm"
                >
                  {registry.staffOptions.map((staff) => (
                    <option key={staff.id} value={staff.id}>
                      {staff.name} - {formatDeviceReason(staff.staffType)}
                    </option>
                  ))}
                </select>
              </div>
              <div className="grid gap-1">
                <label
                  htmlFor={`${idPrefix}-branch`}
                  className="text-xs font-bold uppercase text-stone-500"
                >
                  Branch
                </label>
                <input
                  id={`${idPrefix}-branch`}
                  readOnly
                  value={selectedStaff?.branchName ?? registry.branchName}
                  className="h-9 rounded-lg border border-stone-200 bg-stone-50 px-3 text-sm"
                />
              </div>

              <fieldset className="grid gap-2 rounded-xl border border-stone-200 p-3">
                <legend className="px-1 text-xs font-bold uppercase text-stone-500">
                  Delivery method
                </legend>
                <label className="flex cursor-pointer gap-3 rounded-lg border p-3">
                  <input
                    type="radio"
                    checked={deliveryMethod === "staff_profile"}
                    onChange={() => setDeliveryMethod("staff_profile")}
                  />
                  <span>
                    <strong className="block">Send to Staff Profile</strong>
                    <small className="text-stone-500">
                      Recommended. Staff logs in and taps Connect this browser.
                    </small>
                  </span>
                </label>
                <label className="flex cursor-pointer gap-3 rounded-lg border p-3">
                  <input
                    type="radio"
                    checked={deliveryMethod === "copy_link"}
                    onChange={() => setDeliveryMethod("copy_link")}
                  />
                  <span>
                    <strong className="block">Copy secure link</strong>
                    <small className="text-stone-500">
                      Fallback for WhatsApp, Messenger, or face-to-face help.
                    </small>
                  </span>
                </label>
              </fieldset>

              <div className="grid gap-3 sm:grid-cols-2">
                <div className="grid gap-1">
                  <label
                    htmlFor={`${idPrefix}-reason`}
                    className="text-xs font-bold uppercase text-stone-500"
                  >
                    Reason
                  </label>
                  <select
                    id={`${idPrefix}-reason`}
                    value={reason}
                    onChange={(event) => changeReason(event.target.value as DeviceRecoveryReason)}
                    className="h-9 rounded-lg border border-stone-200 px-3 text-sm"
                  >
                    {RECOVERY_REASONS.map((item) => (
                      <option key={item.value} value={item.value}>
                        {item.label}
                      </option>
                    ))}
                  </select>
                </div>
                <div className="grid gap-1">
                  <label
                    htmlFor={`${idPrefix}-ttl`}
                    className="text-xs font-bold uppercase text-stone-500"
                  >
                    Expires in
                  </label>
                  <select
                    id={`${idPrefix}-ttl`}
                    value={ttl}
                    onChange={(event) => setTtl(Number(event.target.value) as 15 | 30 | 60)}
                    className="h-9 rounded-lg border border-stone-200 px-3 text-sm"
                  >
                    {TTL_OPTIONS.map((option) => (
                      <option key={option} value={option}>
                        {option} minutes
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              <label className="flex items-center gap-2 text-sm font-semibold text-stone-700">
                <input
                  type="checkbox"
                  checked={willReplaceDevice}
                  disabled={atDeviceLimit}
                  onChange={(event) => setRevokePrevious(event.target.checked)}
                />
                Disconnect previous phone after connection
              </label>
              {atDeviceLimit ? (
                <p className="text-xs text-amber-800">
                  This staff account is already at the {ACTIVE_ATTENDANCE_DEVICE_LIMIT}-phone limit.
                  Confirm which old phone is no longer in use, then select it for replacement.
                </p>
              ) : null}
              {willReplaceDevice ? (
                <select
                  aria-label="Previous phone to disconnect"
                  value={previousDeviceId}
                  onChange={(event) => setPreviousDeviceId(event.target.value)}
                  className="h-9 rounded-lg border border-stone-200 px-3 text-sm"
                >
                  <option value="">Select previous device</option>
                  {activeDevices.map((device) => (
                    <option key={device.id} value={device.id}>
                      {device.label}
                    </option>
                  ))}
                </select>
              ) : null}
              {requiresPreviousSelection ? (
                <div className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-950">
                  Select the exact previous device first.
                </div>
              ) : null}
              </div>
            </div>
            <DialogFooter className="mx-0 mb-0 mt-0 shrink-0 px-5 py-4">
              <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>
                Cancel
              </Button>
              <Button
                type="button"
                className="bg-[#9A6A3A] text-white hover:bg-[#82572F]"
                disabled={isPending || !staffId || requiresPreviousSelection}
                onClick={generate}
              >
                {deliveryMethod === "staff_profile" ? (
                  <Send data-icon="inline-start" />
                ) : (
                  <Link2 data-icon="inline-start" />
                )}
                {isPending
                  ? "Creating…"
                  : deliveryMethod === "staff_profile"
                    ? "Send connection request"
                    : "Generate secure link"}
              </Button>
            </DialogFooter>
          </>
        ) : (
          <div className="flex min-h-0 flex-1 flex-col">
            <div className="min-h-0 flex-1 overflow-y-auto p-5">
              <div className="grid gap-4">
            <div className="flex items-center gap-2 text-emerald-700">
              <CheckCircle2 className="size-5" />
              <DialogTitle>
                {result.deliveryMethod === "staff_profile"
                  ? "Request sent to Staff Profile"
                  : "Secure link ready"}
              </DialogTitle>
            </div>
            <div className="rounded-lg border border-stone-200 bg-stone-50 p-3 text-sm">
              <div className="font-semibold text-stone-950">{result.staffName}</div>
              <div className="text-stone-500">
                {result.branchName} - {formatDeviceReason(result.reason)}
              </div>
              <div className="mt-2 text-xs text-stone-500">
                Expires {formatAttendanceDateTime(result.expiresAt)}
              </div>
            </div>
            {result.deliveryMethod === "staff_profile" ? (
              <div className="rounded-lg border border-emerald-200 bg-emerald-50 p-4 text-sm leading-6 text-emerald-950">
                The staff member can open Staff Profile on the phone they want to use and tap{" "}
                <strong>Connect this browser now</strong>. The raw recovery token was not placed in
                the notification or URL.
              </div>
            ) : result.recoveryUrl ? (
              <>
                <input
                  aria-label="Recovery URL"
                  readOnly
                  value={result.recoveryUrl}
                  className="h-9 rounded-lg border border-stone-200 px-3 text-sm"
                />
                <div className="grid gap-2 sm:grid-cols-2">
                  <Button
                    type="button"
                    variant="outline"
                    onClick={() => copy(result.recoveryUrl!, "Recovery link")}
                  >
                    <Copy data-icon="inline-start" /> Copy link
                  </Button>
                  <Button
                    type="button"
                    variant="outline"
                    onClick={() =>
                      copy(
                        `Open this secure CradleHub Attendance connection link on the phone you want to use: ${result.recoveryUrl}`,
                        "Instructions"
                      )
                    }
                  >
                    <Copy data-icon="inline-start" /> Copy instructions
                  </Button>
                </div>
                <div className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs leading-5 text-amber-950">
                  Send this only to the staff member. It works once.
                </div>
              </>
            ) : null}
              </div>
            </div>
            <DialogFooter className="mx-0 mb-0 mt-0 shrink-0 px-5 py-4">
              <Button type="button" onClick={() => onOpenChange(false)}>
                Done
              </Button>
            </DialogFooter>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}
