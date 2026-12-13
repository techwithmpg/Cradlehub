import Link from "next/link";
import { createClient } from "@/lib/supabase/server";
import { redirect } from "next/navigation";
import {
  User,
  Bell,
  Settings,
  BriefcaseBusiness,
  Map,
  Clock,
  HelpCircle,
  Shield,
  LogOut,
  ChevronRight,
  ClipboardCheck,
} from "lucide-react";
import {
  StaffMoreProfileReadinessCard,
  StaffSystemReadinessCard,
} from "@/components/features/staff-pwa/staff-profile-readiness-card";
import type { StaffPortalStaff } from "@/components/features/staff-portal/types";
import type { StaffMoreReadinessData } from "@/lib/staff-pwa/profile-readiness-server";

async function driverLogoutAction() {
  "use server";
  const supabase = await createClient();
  await supabase.auth.signOut();
  redirect("/login?loggedOut=1");
}

type LinkRow = {
  kind: "link";
  label: string;
  description: string;
  href: string;
  icon: React.ElementType;
  disabled?: boolean;
};
type LogoutRow = { kind: "logout"; label: string; description: string; icon: React.ElementType };
type MenuRowItem = LinkRow | LogoutRow;
type MenuSection = { title: string; items: MenuRowItem[] };

type DriverMoreMenuProps = {
  isCanonical?: boolean;
  staff?: StaffPortalStaff | null;
  readiness?: StaffMoreReadinessData | null;
};

export function getDriverMoreSections(isCanonical: boolean): MenuSection[] {
  return [
    {
      title: "Account",
      items: [
        {
          kind: "link",
          label: "Profile",
          description: "View and edit your profile",
          href: isCanonical ? "/staff/driver/profile" : "/staff-portal/profile",
          icon: User,
        },
        {
          kind: "link",
          label: "Notifications",
          description: "Manage your notifications",
          href: isCanonical ? "/staff/notices" : "/staff-portal/notifications",
          icon: Bell,
        },
        {
          kind: "link",
          label: "Settings",
          description: "App preferences",
          href: isCanonical ? "/staff/notices" : "/staff-portal/notifications",
          icon: Settings,
          disabled: true,
        },
      ],
    },
    {
      title: "Work",
      items: [
        {
          kind: "link",
          label: "My Attendance",
          description: "View clock history and review status",
          href: isCanonical ? "/staff/attendance" : "/staff-portal/attendance",
          icon: ClipboardCheck,
        },
        {
          kind: "link",
          label: "Jobs",
          description: "View all assigned jobs",
          href: isCanonical ? "/staff/driver/trips" : "/staff-portal/jobs",
          icon: BriefcaseBusiness,
        },
        {
          kind: "link",
          label: "Map",
          description: "Open route map",
          href: isCanonical ? "/staff/driver/map" : "/staff-portal/map",
          icon: Map,
        },
        {
          kind: "link",
          label: "Job History",
          description: "Review completed jobs",
          href: isCanonical ? "/staff/driver/trips" : "/staff-portal/jobs",
          icon: Clock,
        },
      ],
    },
    {
      title: "Support",
      items: [
        {
          kind: "link",
          label: "Help & Support",
          description: "Get help and contact support",
          href: isCanonical ? "/staff/notices" : "/staff-portal/notifications",
          icon: HelpCircle,
          disabled: true,
        },
        {
          kind: "link",
          label: "Privacy Policy",
          description: "Read our privacy policy",
          href: isCanonical ? "/staff/notices" : "/staff-portal/notifications",
          icon: Shield,
          disabled: true,
        },
        {
          kind: "logout",
          label: "Logout",
          description: "Sign out from your account",
          icon: LogOut,
        },
      ],
    },
  ];
}

function IconBox({ icon: Icon, danger = false }: { icon: React.ElementType; danger?: boolean }) {
  return (
    <div
      style={{
        width: 38,
        height: 38,
        borderRadius: 10,
        backgroundColor: danger ? "rgba(239,68,68,0.08)" : "var(--cs-surface-warm)",
        border: `1px solid ${danger ? "rgba(239,68,68,0.15)" : "var(--cs-border-soft)"}`,
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        flexShrink: 0,
      }}
    >
      <Icon size={17} color={danger ? "#DC2626" : "var(--cs-staff-accent)"} />
    </div>
  );
}

function RowContent({
  item,
  danger = false,
  showChevron = true,
}: {
  item: MenuRowItem;
  danger?: boolean;
  showChevron?: boolean;
}) {
  return (
    <div
      style={{ display: "flex", alignItems: "center", padding: "0.875rem 1rem", gap: "0.875rem" }}
    >
      <IconBox icon={item.icon} danger={danger} />
      <div style={{ flex: 1, minWidth: 0 }}>
        <div
          style={{
            fontSize: 14,
            fontWeight: 600,
            color: danger ? "#DC2626" : "var(--cs-text)",
            lineHeight: 1.25,
          }}
        >
          {item.label}
        </div>
        <div
          style={{
            fontSize: 12,
            color: danger ? "#EF4444" : "var(--cs-text-muted)",
            marginTop: 2,
            lineHeight: 1.3,
          }}
        >
          {item.description}
        </div>
      </div>
      {showChevron && (
        <ChevronRight
          size={16}
          color={danger ? "#EF4444" : "var(--cs-text-muted)"}
          style={{ flexShrink: 0, opacity: 0.55 }}
        />
      )}
    </div>
  );
}

function MenuRow({ item }: { item: MenuRowItem }) {
  if (item.kind === "logout") {
    return (
      <form action={driverLogoutAction} style={{ width: "100%" }}>
        <button
          type="submit"
          style={{
            width: "100%",
            background: "none",
            border: "none",
            padding: 0,
            cursor: "pointer",
            textAlign: "left",
          }}
        >
          <RowContent item={item} danger showChevron={false} />
        </button>
      </form>
    );
  }
  if (item.disabled) {
    return (
      <div style={{ opacity: 0.4, cursor: "not-allowed" }} aria-disabled="true">
        <RowContent item={item} showChevron={false} />
      </div>
    );
  }
  return (
    <Link href={item.href} style={{ textDecoration: "none", display: "block" }}>
      <RowContent item={item} />
    </Link>
  );
}

function SectionCard({ section }: { section: MenuSection }) {
  return (
    <div>
      <div
        style={{
          fontSize: 10,
          fontWeight: 700,
          textTransform: "uppercase",
          letterSpacing: "0.1em",
          color: "var(--cs-text-muted)",
          marginBottom: "0.375rem",
        }}
      >
        {section.title}
      </div>
      <div
        style={{
          backgroundColor: "#fff",
          borderRadius: 16,
          border: "1px solid var(--cs-border-soft)",
          overflow: "hidden",
          boxShadow: "var(--cs-shadow-xs)",
        }}
      >
        {section.items.map((item, idx) => (
          <div key={item.label}>
            {idx > 0 && (
              <div
                style={{ height: 1, backgroundColor: "var(--cs-border-soft)", marginLeft: 66 }}
              />
            )}
            <MenuRow item={item} />
          </div>
        ))}
      </div>
    </div>
  );
}

export function DriverMoreMenu({
  isCanonical = false,
  staff = null,
  readiness = null,
}: DriverMoreMenuProps) {
  const sections = getDriverMoreSections(isCanonical);

  return (
    <div style={{ minHeight: "100dvh", backgroundColor: "var(--cs-bg)" }}>
      <div
        style={{
          backgroundColor: "#fff",
          borderBottom: "1px solid var(--cs-border-soft)",
          padding: "0.875rem 1rem",
          position: "sticky",
          top: 0,
          zIndex: 30,
        }}
      >
        <h1 style={{ margin: 0, fontSize: 19, fontWeight: 700, color: "var(--cs-text)" }}>More</h1>
      </div>
      <div
        className="staff-pwa-scope"
        style={{
          padding: "0.875rem 1rem",
          display: "flex",
          flexDirection: "column",
          gap: "1.25rem",
          maxWidth: 480,
          marginLeft: "auto",
          marginRight: "auto",
        }}
      >
        {readiness || staff ? (
          <StaffMoreProfileReadinessCard
            readiness={readiness}
            fallbackStaff={staff}
            roleLabel="Driver"
            profileHref={isCanonical ? "/staff/driver/profile" : "/staff-portal/profile"}
          />
        ) : null}
        {sections.map((section) => (
          <SectionCard key={section.title} section={section} />
        ))}
        <StaffSystemReadinessCard
          readiness={readiness}
          role={staff?.system_role ?? "driver"}
          isDriver
        />
      </div>
    </div>
  );
}
