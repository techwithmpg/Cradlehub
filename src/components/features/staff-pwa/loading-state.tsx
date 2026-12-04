import { Loader2 } from "lucide-react";

type StaffLoadingStateProps = {
  message?: string;
  variant?: "spinner" | "card_skeleton";
};

export function StaffLoadingState({
  message = "Loading operational workspace...",
  variant = "spinner",
}: StaffLoadingStateProps) {
  if (variant === "card_skeleton") {
    return (
      <div
        role="status"
        aria-busy="true"
        aria-label={message}
        className="flex animate-pulse flex-col gap-3 p-4"
      >
        <div className="h-3 w-28 rounded-md bg-[#E7E5DD]" />
        <div className="h-9 w-56 rounded-xl bg-[#E7E5DD]" />
        <div className="mt-2 h-56 w-full rounded-[25px] bg-[#E7E5DD]" />
        <div className="mt-2 h-20 w-full rounded-xl bg-[#ECEAE2]" />
        <div className="h-20 w-full rounded-xl bg-[#ECEAE2]" />
        <span className="sr-only">{message}</span>
      </div>
    );
  }

  return (
    <div
      role="status"
      aria-busy="true"
      className="flex flex-col items-center justify-center p-8 text-center"
    >
      <Loader2 size={28} className="mb-2 animate-spin text-[#163A2B]" aria-hidden="true" />
      <span className="text-xs font-medium text-[#6C746D]">{message}</span>
    </div>
  );
}
