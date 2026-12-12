/**
 * Permissions-Policy belongs to the loaded document, not a
 * client-side route. Entering or leaving the scanner's
 * camera-enabled document requires a document navigation.
 */
export function isStaffScannerHref(href: string): boolean {
  return /^\/staff\/scan(?:[/?#]|$)/.test(href);
}

export function requiresScannerDocumentNavigation(
  currentPath: string,
  destination: string
): boolean {
  return (
    isStaffScannerHref(currentPath) !==
    isStaffScannerHref(destination)
  );
}
