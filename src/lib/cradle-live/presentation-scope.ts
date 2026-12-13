export function isCradleLivePath(
  pathname: string | null | undefined
): boolean {
  if (!pathname) return false;

  return ["/crm/live-operations", "/manager/live-operations"]
    .some((root) =>
      pathname === root || pathname.startsWith(`${root}/`)
    );
}

export function canPresentWorkspaceNotification(
  pathname: string | null | undefined
): boolean {
  return !isCradleLivePath(pathname);
}