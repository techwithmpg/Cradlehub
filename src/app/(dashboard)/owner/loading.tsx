export default function OwnerWorkspaceLoading() {
  return (
    <div
      role="status"
      aria-label="Loading owner suite"
      className="mx-auto w-full max-w-[1440px] space-y-4 p-4 md:p-0"
    >
      <div className="h-32 animate-pulse rounded-lg bg-[#082f20]/15" />

      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        {Array.from({ length: 4 }).map((_, index) => (
          <div
            key={index}
            className="h-24 animate-pulse rounded-xl border border-[var(--cs-border-soft)] bg-[var(--cs-surface)] p-4"
          />
        ))}
      </div>

      <div className="grid gap-4 xl:grid-cols-[minmax(0,1.7fr)_minmax(320px,1fr)]">
        <div className="h-72 animate-pulse rounded-xl border border-[var(--cs-border-soft)] bg-[var(--cs-surface)]" />
        <div className="h-72 animate-pulse rounded-xl border border-[var(--cs-border-soft)] bg-[var(--cs-surface)]" />
      </div>
    </div>
  );
}
