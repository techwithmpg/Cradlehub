import type { Metadata } from "next";
import { WorkspaceOfflineScreen } from "@/components/features/pwa/workspace-offline-screen";
import { WORKSPACE_PWA_CONFIG } from "@/lib/pwa/workspace-pwa-config";

const cfg = WORKSPACE_PWA_CONFIG.owner;

export const metadata: Metadata = {
  title: `Offline | ${cfg.name}`,
  manifest: cfg.manifestPath,
  applicationName: cfg.name,
  icons: {
    icon: [{ url: cfg.icons.icon48, sizes: "48x48", type: "image/png" }],
    apple: [{ url: cfg.icons.apple180, sizes: "180x180", type: "image/png" }],
  },
};

export default function OwnerOfflinePage() {
  return <WorkspaceOfflineScreen workspace="owner" />;
}
