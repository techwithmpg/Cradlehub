export default function CrmWorkspaceLoading() {
  return (
    <div
      role="status"
      aria-label="Loading front desk workspace"
      className="mx-auto w-full max-w-[1440px] space-y-4 p-4 md:p-0"
    >
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-[var(--cs-border-soft)] bg-[var(--cs-surface)] p-4">
        <div className="space-y-2">
          <div className="h-5 w-48 animate-pulse rounded-md bg-[var(--cs-surface-warm)]" />
          <div className="h-3.5 w-72 animate-pulse rounded-md bg-[var(--cs-surface-warm)]" />
        </div>
        <div className="flex gap-2">
          <div className="h-9 w-28 animate-pulse rounded-lg bg-[var(--cs-surface-warm)]" />
          <div className="h-9 w-32 animate-pulse rounded-lg bg-[var(--cs-surface-warm)]" />
        </div>
      </div>

      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        {Array.from({ length: 4 }).map((_, index) => (
          <div
            key={index}
            className="h-24 animate-pulse rounded-xl border border-[var(--cs-border-soft)] bg-[var(--cs-surface)] p-4"
          />
        ))}
      </div>

      <div className="h-80 animate-pulse rounded-xl border border-[var(--cs-border-soft)] bg-[var(--cs-surface)] p-5" />
    </div>
  );
}
