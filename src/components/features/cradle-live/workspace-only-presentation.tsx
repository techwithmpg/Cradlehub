"use client";

import type { ReactNode } from "react";
import { usePathname } from "next/navigation";
import { isCradleLivePath } from "@/lib/cradle-live/presentation-scope";

export function WorkspaceOnlyPresentation({
  children,
}: {
  children: ReactNode;
}) {
  const pathname = usePathname();

  return isCradleLivePath(pathname) ? null : <>{children}</>;
}