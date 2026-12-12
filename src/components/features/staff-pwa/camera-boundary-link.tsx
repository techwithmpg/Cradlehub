"use client";

import Link from "next/link";
import {
  forwardRef,
  type ComponentPropsWithoutRef,
  type MouseEvent,
} from "react";

import {
  isStaffScannerHref,
  requiresScannerDocumentNavigation,
} from "@/lib/scanner/camera-navigation";

type Props = Omit<
  ComponentPropsWithoutRef<"a">,
  "href"
> & {
  href: string;
};

/**
 * Scanner entry links load a fresh document so the browser
 * receives the scanner-specific camera permission header.
 * Ordinary Staff PWA links retain normal Next.js navigation.
 */
const StaffCameraBoundaryLink = forwardRef<
  HTMLAnchorElement,
  Props
>(function StaffCameraBoundaryLink(
  { href, onClick, children, ...props },
  ref
) {
  if (isStaffScannerHref(href)) {
    return (
      <a
        {...props}
        ref={ref}
        href={href}
        onClick={onClick}
      >
        {children}
      </a>
    );
  }

  function handleClick(event: MouseEvent<HTMLAnchorElement>) {
    onClick?.(event);

    if (
      event.defaultPrevented ||
      event.button !== 0 ||
      event.metaKey ||
      event.ctrlKey ||
      event.shiftKey ||
      event.altKey ||
      (props.target && props.target !== "_self") ||
      props.download !== undefined
    ) {
      return;
    }

    const destination = new URL(href, window.location.href);

    if (
      destination.origin === window.location.origin &&
      requiresScannerDocumentNavigation(
        window.location.pathname,
        destination.pathname
      )
    ) {
      event.preventDefault();
      window.location.assign(destination.href);
    }
  }

  return (
    <Link
      {...props}
      ref={ref}
      href={href}
      onClick={handleClick}
    >
      {children}
    </Link>
  );
});

export default StaffCameraBoundaryLink;
