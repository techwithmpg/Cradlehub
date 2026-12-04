import type { ComponentType, ReactNode } from "react";
import { Check } from "lucide-react";

type StaffEmptyStateProps = {
  title: string;
  description?: string;
  icon?: ComponentType<{ size?: number; className?: string; "aria-hidden"?: boolean | "true" | "false" }>;
  action?: ReactNode;
};

export function StaffEmptyState({
  title,
  description,
  icon: Icon = Check,
  action,
}: StaffEmptyStateProps) {
  return (
    <div
      role="region"
      aria-label={title}
      className="flex flex-col items-center justify-center rounded-[20px] border border-[#DEDFD5] bg-[#FFFDF8]/65 px-6 py-11 text-center"
    >
      <div className="mb-4 flex h-[54px] w-[54px] items-center justify-center rounded-full bg-[#E9EDE4] text-[#163A2B]">
        <Icon size={24} aria-hidden="true" />
      </div>

      <h3
        className="mb-1.5 text-[22px] font-medium leading-tight text-[#163A2B]"
        style={{ fontFamily: "var(--font-playfair), 'Playfair Display', Georgia, serif" }}
      >
        {title}
      </h3>

      {description ? (
        <p className="mb-5 max-w-[270px] text-xs leading-relaxed text-[#6C746D]">{description}</p>
      ) : null}

      {action ? <div className="mt-1 w-full max-w-xs">{action}</div> : null}
    </div>
  );
}
