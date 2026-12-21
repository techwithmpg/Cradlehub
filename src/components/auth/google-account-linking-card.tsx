"use client";

import Link from "next/link";
import { ShieldCheck } from "lucide-react";
import { Badge } from "@/components/ui/badge";

type GoogleAccountLinkingCardProps = {
  returnPath?: string;
  userEmail: string | null;
  googleLinkedSuccess?: boolean;
};

export function GoogleAccountLinkingCard({ userEmail }: GoogleAccountLinkingCardProps) {
  return (
    <section className="rounded-2xl border border-border-soft bg-surface p-5 shadow-xs">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h3 className="text-lg font-semibold text-text">Email &amp; Password Sign-In</h3>
          <p className="mt-1 text-sm text-text-muted">
            CradleHub uses Supabase email and password authentication. Google Sign-In and Google One
            Tap are disabled.
          </p>
        </div>

        <Badge variant="secondary">Email &amp; password active</Badge>
      </div>

      <div className="mt-4 rounded-xl border border-border-soft bg-surface-subtle/60 p-4">
        <div className="flex items-start gap-2.5">
          <ShieldCheck className="mt-0.5 size-4 shrink-0 text-[var(--sp-forest)]" />
          <div className="min-w-0">
            <div className="text-xs font-semibold uppercase tracking-wide text-text-muted">
              CradleHub Account Email
            </div>
            <div className="mt-1 break-all text-sm font-medium text-text">
              {userEmail ?? "Signed in with Supabase credentials"}
            </div>
          </div>
        </div>
      </div>

      <p className="mt-4 text-xs text-text-muted">
        Need to update your password? Use{" "}
        <Link href="/forgot-password" className="font-semibold text-[var(--sp-forest)] underline">
          Reset password
        </Link>{" "}
        from the sign-in screen.
      </p>
    </section>
  );
}
