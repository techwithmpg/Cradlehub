"use client";

import { Share, PlusSquare, Smartphone, Check } from "lucide-react";
import { StaffConfirmDialog } from "./confirm-dialog";

type StaffInstallGuideProps = {
  open: boolean;
  onClose: () => void;
  isIOS?: boolean;
};

export function StaffInstallInstructions({ isIOS = true }: { isIOS?: boolean }) {
  return (
    <div className="flex flex-col gap-3 text-left">
      <div className="rounded-xl border border-[#EAE4DC] bg-[#FAF8F5] p-2.5 text-xs text-[#1E293B]">
        <div className="font-semibold text-[#163A2B]">Cradle Hub — Team Workspace</div>
        <p className="mt-0.5 text-[11px] text-[#475569]">
          Dedicated operational app for staff, providers, drivers, and utility teams.
        </p>
      </div>

      <p className="text-xs text-[#475569]">
        Install on your phone for full-screen operational access, attendance, and job schedules:
      </p>

      {isIOS ? (
        <ol className="flex flex-col gap-2.5 text-xs text-[#1E293B]">
          <li className="flex items-start gap-2.5">
            <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-[#163A2B] text-[11px] font-bold text-white">
              1
            </span>
            <span>
              Tap the <strong>Share</strong> button{" "}
              <Share size={14} className="inline-block text-[#163A2B]" aria-hidden="true" /> in Safari&apos;s toolbar.
            </span>
          </li>
          <li className="flex items-start gap-2.5">
            <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-[#163A2B] text-[11px] font-bold text-white">
              2
            </span>
            <span>
              Scroll down and tap <strong>Add to Home Screen</strong>{" "}
              <PlusSquare size={14} className="inline-block text-[#163A2B]" aria-hidden="true" />.
            </span>
          </li>
          <li className="flex items-start gap-2.5">
            <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-[#163A2B] text-[11px] font-bold text-white">
              3
            </span>
            <span>
              Confirm <strong>Cradle Hub</strong>, then tap <strong>Add</strong> in the top right corner.
            </span>
          </li>
        </ol>
      ) : (
        <div className="flex flex-col gap-2.5 text-xs text-[#1E293B]">
          <div className="flex items-start gap-2.5">
            <Smartphone size={18} className="mt-0.5 shrink-0 text-[#163A2B]" aria-hidden="true" />
            <span>
              In your browser menu (three dots in top right), tap <strong>Install app</strong> or <strong>Add to Home screen</strong>.
            </span>
          </div>
          <div className="flex items-start gap-2.5">
            <Check size={18} className="mt-0.5 shrink-0 text-[#163A2B]" aria-hidden="true" />
            <span>
              Launch from your home screen as <strong>Cradle Hub</strong>.
            </span>
          </div>
        </div>
      )}

      <div className="space-y-1 rounded-xl border border-[#EAE4DC] bg-[#FAF8F5] p-2.5 text-[11px] text-[#64748B]">
        <div>
          <strong className="text-[#1E293B]">Security & Sessions:</strong> Installing does not authenticate you or grant permissions.
        </div>
        <div>
          <strong className="text-[#1E293B]">Launch Behavior:</strong> If opened while logged out, the app will request secure sign-in before resolving your operational role.
        </div>
      </div>
    </div>
  );
}

export function StaffInstallGuide({
  open,
  onClose,
  isIOS = true,
}: StaffInstallGuideProps) {
  return (
    <StaffConfirmDialog
      open={open}
      title={isIOS ? "Add Cradle Hub to Home Screen" : "Install Cradle Hub"}
      description={<StaffInstallInstructions isIOS={isIOS} />}
      confirmLabel="Got it"
      onConfirm={onClose}
      onCancel={onClose}
    />
  );
}
