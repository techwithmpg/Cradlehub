import { redirect } from "next/navigation";
import { ShieldCheck } from "lucide-react";
import { createClient } from "@/lib/supabase/server";
import { PageHeader } from "@/components/features/dashboard/page-header";
import { GoogleAccountLinkingCard } from "@/components/auth/google-account-linking-card";

export const metadata = {
  title: "Account Security | Cradle Hub",
};

export default async function AccountSecurityPage({
  searchParams,
}: {
  searchParams?: Promise<Record<string, string | string[] | undefined>>;
}) {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();

  if (!user) {
    redirect("/login");
  }

  const params = searchParams ? await searchParams : {};
  const linkedParam = Array.isArray(params.linked) ? params.linked[0] : params.linked;

  return (
    <div className="mx-auto max-w-2xl px-4 pb-16 pt-4">
      <PageHeader
        title="Sign-In & Account Security"
        description="View your active Supabase email & password authentication status while keeping your CradleHub role and permissions intact."
        icon={<ShieldCheck className="size-6 text-[var(--sp-forest)]" aria-hidden="true" />}
      />

      <div className="mt-6">
        <GoogleAccountLinkingCard
          returnPath="/account/security"
          userEmail={user.email ?? null}
          googleLinkedSuccess={linkedParam === "google"}
        />
      </div>
    </div>
  );
}
