"use client";

import { useEffect } from "react";
import { useRouter } from "next/navigation";
import { StaffErrorState } from "@/components/features/staff-pwa/error-state";

export default function StaffRouteError({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  const router = useRouter();

  useEffect(() => {
    if (process.env.NODE_ENV === "development") {
      console.error("[staff/error]", error);
    }
  }, [error]);

  return (
    <div className="mx-auto flex min-h-[70dvh] w-full max-w-[460px] items-center justify-center bg-[#F7F3EB] px-4 pb-28 pt-8">
      <div className="w-full">
        <StaffErrorState
          title="Screen could not be opened"
          message="There was a temporary issue loading this screen. Your schedule and requests are safe."
          onRetry={() => reset()}
          retryLabel="Try again"
          onSecondaryAction={() => router.push("/staff/")}
          secondaryLabel="Go to Today"
        />
      </div>
    </div>
  );
}
