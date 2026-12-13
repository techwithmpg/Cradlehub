"use client"

import { usePathname } from "next/navigation"
import { isCradleLivePath } from "@/lib/cradle-live/presentation-scope"
import { useTheme } from "next-themes"
import { Toaster as Sonner, type ToasterProps } from "sonner"
import { CircleCheckIcon, InfoIcon, TriangleAlertIcon, OctagonXIcon, Loader2Icon } from "lucide-react"

const STAFF_TOASTER_OFFSET = {
  top: "calc(env(safe-area-inset-top, 0px) + 10px)",
  left: 12,
  right: 12,
} as const

const Toaster = ({ ...props }: ToasterProps) => {
  const { theme = "system" } = useTheme()
  const pathname = usePathname()
  const isStaffPwa = pathname === "/staff" || (pathname?.startsWith("/staff/") ?? false)

  if (isCradleLivePath(pathname)) return null

  if (isStaffPwa) {
    return (
      <Sonner
        {...props}
        theme="light"
        position="top-center"
        richColors={true}
        visibleToasts={2}
        gap={8}
        expand={false}
        swipeDirections={["top", "left", "right"]}
        offset={STAFF_TOASTER_OFFSET}
        mobileOffset={STAFF_TOASTER_OFFSET}
        className="toaster group staff-pwa-toaster pointer-events-none"
        icons={{
          success: <CircleCheckIcon className="size-4 text-[#163A2B]" />,
          info: <InfoIcon className="size-4 text-[#2563EB]" />,
          warning: <TriangleAlertIcon className="size-4 text-[#8F733D]" />,
          error: <OctagonXIcon className="size-4 text-[#A44B3F]" />,
          loading: <Loader2Icon className="size-4 animate-spin text-[#C8A96B]" />,
        }}
        style={
          {
            "--normal-bg": "#FFFDF8",
            "--normal-text": "#1B2821",
            "--normal-border": "#DEDFD5",
            "--success-bg": "#F6FAF6",
            "--success-text": "#163A2B",
            "--success-border": "#B8CEBD",
            "--error-bg": "#FAF0EE",
            "--error-text": "#A44B3F",
            "--error-border": "#DFC2BD",
            "--warning-bg": "#FFF7E6",
            "--warning-text": "#785925",
            "--warning-border": "#DFC99B",
            "--info-bg": "#EFF6FF",
            "--info-text": "#1E40AF",
            "--info-border": "#BFDBFE",
            "--border-radius": "18px",
            zIndex: 60,
          } as React.CSSProperties
        }
        toastOptions={{
          duration: 4500,
          classNames: {
            toast:
              "staff-sonner-toast pointer-events-auto font-sans text-[13px] shadow-[0_8px_24px_rgba(14,43,32,0.12)]",
            title: "staff-sonner-title font-bold text-[#0E2B20]",
            description: "staff-sonner-desc text-[#4A554E]",
            actionButton:
              "staff-sonner-action rounded-full bg-[#163A2B] px-3 py-1 text-[11px] font-bold text-[#FFFDF8]",
            cancelButton:
              "staff-sonner-cancel rounded-full border border-[#DEDFD5] bg-[#F7F3EB] px-2.5 py-1 text-[11px] font-semibold text-[#163A2B]",
          },
        }}
      />
    )
  }

  return (
    <Sonner
      theme={theme as ToasterProps["theme"]}
      className="toaster group"
      icons={{
        success: (
          <CircleCheckIcon className="size-4" />
        ),
        info: (
          <InfoIcon className="size-4" />
        ),
        warning: (
          <TriangleAlertIcon className="size-4" />
        ),
        error: (
          <OctagonXIcon className="size-4" />
        ),
        loading: (
          <Loader2Icon className="size-4 animate-spin" />
        ),
      }}
      style={
        {
          "--normal-bg": "var(--popover)",
          "--normal-text": "var(--popover-foreground)",
          "--normal-border": "var(--border)",
          "--border-radius": "var(--radius)",
        } as React.CSSProperties
      }
      toastOptions={{
        classNames: {
          toast: "cn-toast",
        },
      }}
      {...props}
    />
  )
}

export { Toaster }
