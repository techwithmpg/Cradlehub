import type { Metadata } from "next";
import { LoginForm } from "@/app/(auth)/login/login-form";
import { WorkspacePwaRuntime } from "@/components/features/pwa/workspace-pwa-runtime";
import { WORKSPACE_PWA_CONFIG } from "@/lib/pwa/workspace-pwa-config";

const cfg = WORKSPACE_PWA_CONFIG.owner;

export const metadata: Metadata = {
  title: `Sign In | ${cfg.name}`,
  manifest: cfg.manifestPath,
  applicationName: cfg.name,
  icons: {
    icon: [{ url: cfg.icons.icon48, sizes: "48x48", type: "image/png" }],
    apple: [{ url: cfg.icons.apple180, sizes: "180x180", type: "image/png" }],
  },
  appleWebApp: {
    capable: true,
    title: cfg.shortName,
    statusBarStyle: "default",
  },
};

type SearchParams = Promise<Record<string, string | string[] | undefined>>;

function getSearchParam(value: string | string[] | undefined): string | null {
  if (Array.isArray(value)) return value[0] ?? null;
  return value ?? null;
}

export default async function OwnerLoginPage({
  searchParams,
}: {
  searchParams?: SearchParams;
}) {
  const params = searchParams ? await searchParams : {};
  const requestedReturnTo = getSearchParam(params.returnTo);
  const returnTo =
    requestedReturnTo && requestedReturnTo.startsWith("/owner")
      ? requestedReturnTo
      : cfg.startUrl;

  return (
    <>
      <WorkspacePwaRuntime workspace="owner" showInstallControl={false} />
      <LoginForm
        workspace="owner"
        passwordUpdated={getSearchParam(params.passwordUpdated) === "true"}
        returnTo={returnTo}
        loggedOut={getSearchParam(params.loggedOut) === "1"}
        coldStart={getSearchParam(params.coldStart) === "1"}
        authError={getSearchParam(params.authError)}
      />
    </>
  );
}
