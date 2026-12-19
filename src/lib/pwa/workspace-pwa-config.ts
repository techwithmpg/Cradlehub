export type DesktopPwaWorkspace = "crm" | "owner";

export type WorkspacePwaShortcut = {
  name: string;
  short_name: string;
  description: string;
  url: string;
  icons: Array<{
    src: string;
    sizes: string;
    type: string;
  }>;
};

export type WorkspacePwaDescriptor = {
  workspace: DesktopPwaWorkspace;
  id: string;
  name: string;
  shortName: string;
  description: string;
  installLabel: string;
  installSublabel: string;
  manifestPath: string;
  swPath: string;
  swScope: string;
  startUrl: string;
  scope: string;
  loginPath: string;
  offlinePath: string;
  backgroundColor: string;
  themeColor: string;
  accentColor: string;
  categories: string[];
  icons: {
    icon48: string;
    icon192: string;
    icon512: string;
    maskable192: string;
    maskable512: string;
    apple180: string;
  };
  shortcuts: WorkspacePwaShortcut[];
};

export const WORKSPACE_PWA_CONFIG: Record<DesktopPwaWorkspace, WorkspacePwaDescriptor> = {
  crm: {
    workspace: "crm",
    id: "/cradlehub-crm",
    name: "CradleHub Front Desk",
    shortName: "CradleHub CRM",
    description: "CradleHub Front Desk & Operational CRM Workspace",
    installLabel: "Install CRM App",
    installSublabel: "Open CradleHub Front Desk in a dedicated desktop window",
    manifestPath: "/manifest-crm.webmanifest",
    swPath: "/crm-sw.js",
    swScope: "/crm/",
    startUrl: "/crm/today",
    scope: "/crm/",
    loginPath: "/crm/login",
    offlinePath: "/crm/offline",
    backgroundColor: "#F5F2EE",
    themeColor: "#1E1916",
    accentColor: "#1F4E33",
    categories: ["business", "productivity"],
    icons: {
      icon48: "/crm-pwa-icon-48.png",
      icon192: "/crm-pwa-icon-192.png",
      icon512: "/crm-pwa-icon-512.png",
      maskable192: "/crm-pwa-icon-maskable-192.png",
      maskable512: "/crm-pwa-icon-maskable-512.png",
      apple180: "/crm-apple-touch-icon-180.png",
    },
    shortcuts: [
      {
        name: "Cradle Intake",
        short_name: "Intake",
        description: "Open live walk-ins, arrivals, and session queue",
        url: "/crm/today",
        icons: [{ src: "/crm-pwa-icon-192.png", sizes: "192x192", type: "image/png" }],
      },
      {
        name: "Bookings",
        short_name: "Bookings",
        description: "Manage branch bookings and reservations",
        url: "/crm/bookings",
        icons: [{ src: "/crm-pwa-icon-192.png", sizes: "192x192", type: "image/png" }],
      },
      {
        name: "Schedule",
        short_name: "Schedule",
        description: "View therapist and room timelines",
        url: "/crm/schedule",
        icons: [{ src: "/crm-pwa-icon-192.png", sizes: "192x192", type: "image/png" }],
      },
      {
        name: "Cash Flow",
        short_name: "Cash Flow",
        description: "Open cashier drawer and daily transactions",
        url: "/crm/cash-flow",
        icons: [{ src: "/crm-pwa-icon-192.png", sizes: "192x192", type: "image/png" }],
      },
      {
        name: "Home Service",
        short_name: "Dispatch",
        description: "Monitor drivers and home-service trips",
        url: "/crm/dispatch",
        icons: [{ src: "/crm-pwa-icon-192.png", sizes: "192x192", type: "image/png" }],
      },
    ],
  },
  owner: {
    workspace: "owner",
    id: "/cradlehub-owner",
    name: "CradleHub Owner Suite",
    shortName: "CradleHub Owner",
    description: "CradleHub Executive & Multi-Branch Owner Suite",
    installLabel: "Install Owner App",
    installSublabel: "Open CradleHub Owner Suite in a dedicated desktop window",
    manifestPath: "/manifest-owner.webmanifest",
    swPath: "/owner-sw.js",
    swScope: "/owner",
    startUrl: "/owner",
    scope: "/owner",
    loginPath: "/owner/login",
    offlinePath: "/owner/offline",
    backgroundColor: "#F5F2EE",
    themeColor: "#1E1916",
    accentColor: "#7A5A8A",
    categories: ["business", "productivity", "finance"],
    icons: {
      icon48: "/owner-pwa-icon-48.png",
      icon192: "/owner-pwa-icon-192.png",
      icon512: "/owner-pwa-icon-512.png",
      maskable192: "/owner-pwa-icon-maskable-192.png",
      maskable512: "/owner-pwa-icon-maskable-512.png",
      apple180: "/owner-apple-touch-icon-180.png",
    },
    shortcuts: [
      {
        name: "Owner Overview",
        short_name: "Overview",
        description: "View multi-branch daily KPIs and alerts",
        url: "/owner",
        icons: [{ src: "/owner-pwa-icon-192.png", sizes: "192x192", type: "image/png" }],
      },
      {
        name: "Bookings",
        short_name: "Bookings",
        description: "Inspect bookings across all branches",
        url: "/owner/bookings",
        icons: [{ src: "/owner-pwa-icon-192.png", sizes: "192x192", type: "image/png" }],
      },
      {
        name: "Reports",
        short_name: "Reports",
        description: "Open executive financial and branch analytics",
        url: "/owner/reports",
        icons: [{ src: "/owner-pwa-icon-192.png", sizes: "192x192", type: "image/png" }],
      },
      {
        name: "Cash Flow",
        short_name: "Cash Flow",
        description: "Audit branch cash drawers and ledgers",
        url: "/owner/cash-flow",
        icons: [{ src: "/owner-pwa-icon-192.png", sizes: "192x192", type: "image/png" }],
      },
      {
        name: "Payroll",
        short_name: "Payroll",
        description: "Review staff payroll and compensation",
        url: "/owner/payroll",
        icons: [{ src: "/owner-pwa-icon-192.png", sizes: "192x192", type: "image/png" }],
      },
    ],
  },
};

export function buildWorkspaceManifest(workspace: DesktopPwaWorkspace) {
  const cfg = WORKSPACE_PWA_CONFIG[workspace];
  return {
    id: cfg.id,
    name: cfg.name,
    short_name: cfg.shortName,
    description: cfg.description,
    start_url: cfg.startUrl,
    scope: cfg.scope,
    display: "standalone" as const,
    display_override: ["standalone"] as const,
    prefer_related_applications: false,
    background_color: cfg.backgroundColor,
    theme_color: cfg.themeColor,
    categories: cfg.categories,
    icons: [
      {
        src: cfg.icons.icon192,
        sizes: "192x192",
        type: "image/png",
        purpose: "any",
      },
      {
        src: cfg.icons.icon512,
        sizes: "512x512",
        type: "image/png",
        purpose: "any",
      },
      {
        src: cfg.icons.maskable192,
        sizes: "192x192",
        type: "image/png",
        purpose: "maskable",
      },
      {
        src: cfg.icons.maskable512,
        sizes: "512x512",
        type: "image/png",
        purpose: "maskable",
      },
    ],
    shortcuts: cfg.shortcuts,
  };
}
