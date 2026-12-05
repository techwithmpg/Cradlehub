export default function StaffRouteLoading() {
  return (
    <div
      role="status"
      aria-busy="true"
      aria-label="Loading workspace screen"
      className="mx-auto min-h-dvh w-full max-w-[460px] space-y-4 bg-[#F7F3EB] px-4 pt-5 pb-28 text-[#163A2B]"
    >
      <div className="rounded-[20px] border border-[#DEDFD5] bg-[#FFFDF8] p-4 shadow-2xs space-y-2.5">
        <div className="h-5 w-40 animate-pulse rounded-lg bg-[#E7E5DD]" />
        <div className="h-3.5 w-60 animate-pulse rounded-md bg-[#ECEAE2]" />
      </div>

      <div className="grid grid-cols-3 gap-2.5">
        <div className="h-20 animate-pulse rounded-2xl bg-[#E7E5DD]/85" />
        <div className="h-20 animate-pulse rounded-2xl bg-[#E7E5DD]/75" />
        <div className="h-20 animate-pulse rounded-2xl bg-[#E7E5DD]/65" />
      </div>

      <div className="rounded-[20px] border border-[#DEDFD5] bg-[#FFFDF8] p-4 shadow-2xs space-y-3">
        <div className="flex items-center justify-between">
          <div className="h-4 w-28 animate-pulse rounded-md bg-[#E7E5DD]" />
          <div className="h-6 w-20 animate-pulse rounded-full bg-[#ECEAE2]" />
        </div>
        <div className="h-16 w-full animate-pulse rounded-xl bg-[#ECEAE2]" />
        <div className="h-10 w-full animate-pulse rounded-xl bg-[#E7E5DD]" />
      </div>

      <div className="space-y-2.5">
        <div className="h-20 w-full animate-pulse rounded-2xl bg-[#E7E5DD]/80" />
        <div className="h-20 w-full animate-pulse rounded-2xl bg-[#ECEAE2]/75" />
      </div>
    </div>
  );
}
