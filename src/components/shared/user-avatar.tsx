"use client";

import { useState } from "react";
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import { cn } from "@/lib/utils";

type UserAvatarProps = {
  name: string;
  imageUrl?: string | null;
  className?: string;
  fallbackClassName?: string;
  size?: "sm" | "md" | "lg";
};

function computeInitials(name: string): string {
  const parts = name
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  if (parts.length === 0) return "CH";
  if (parts.length === 1) return parts[0]!.slice(0, 2).toUpperCase();
  return `${parts[0]![0] ?? ""}${parts[parts.length - 1]![0] ?? ""}`.toUpperCase();
}

export function UserAvatar({
  name,
  imageUrl,
  className,
  fallbackClassName,
  size = "md",
}: UserAvatarProps) {
  const [failedSrc, setFailedSrc] = useState<string | null>(null);

  const initials = computeInitials(name);
  const trimmed = typeof imageUrl === "string" ? imageUrl.trim() : "";
  const validSrc = trimmed.length > 0 && failedSrc !== trimmed ? trimmed : null;

  const sizeClasses = {
    sm: "size-6 text-[10px]",
    md: "size-10 text-sm",
    lg: "size-20 text-xl",
  };

  return (
    <Avatar className={cn(sizeClasses[size], className)}>
      {validSrc ? (
        <AvatarImage
          src={validSrc}
          alt={name || "Staff profile photo"}
          className="object-cover"
          onError={() => setFailedSrc(trimmed)}
        />
      ) : null}
      <AvatarFallback
        className={cn("bg-[#163A2B] font-bold text-[#EEE3CA]", fallbackClassName)}
      >
        {initials}
      </AvatarFallback>
    </Avatar>
  );
}
