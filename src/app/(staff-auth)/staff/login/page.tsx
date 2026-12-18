import type { Metadata } from "next";
import { LoginForm } from "@/app/(auth)/login/login-form";
import { StaffServiceWorkerRegistration } from "@/components/features/staff-pwa/staff-service-worker-registration";

export const metadata: Metadata = {
  title: "Staff sign in | Cradle Hub",
  manifest: "/manifest-staff.webmanifest",
  applicationName: "Cradle Hub",
  icons: { icon: "/staff-pwa-icon-48-gold.png", apple: "/staff-pwa-apple-touch-icon-180-gold.png" },
  appleWebApp: { capable: true, title: "Cradle Hub", statusBarStyle: "black-translucent" },
};

type StaffLoginSearchParams = Promise<Record<string, string | string[] | undefined>>;

function getSearchParam(value: string | string[] | undefined): string | null {
  if (Array.isArray(value)) return value[0] ?? null;
  return value ?? null;
}

export default async function StaffPwaLoginPage({
  searchParams,
}: {
  searchParams?: StaffLoginSearchParams;
}) {
  const params = searchParams ? await searchParams : {};

  return (
    <>
      <StaffServiceWorkerRegistration />
      <LoginForm
        passwordUpdated={getSearchParam(params.passwordUpdated) === "true"}
        returnTo={getSearchParam(params.returnTo)}
        loggedOut={getSearchParam(params.loggedOut) === "1"}
        authError={getSearchParam(params.authError)}
        staffPwa
      />
    </>
  );
}
