/**
 * Chrome offers to install an app only when the manifest link is inside <head>.
 * Page metadata that is streamed after the head lands in <body>, where Chrome
 * ignores it, so the workspace that is open puts its own link in the head.
 * Returns a function that takes it out again when that workspace closes.
 */
export function placeManifestInHead(href: string): () => void {
  const current = document.head.querySelector<HTMLLinkElement>('link[rel="manifest"]');
  if (current?.getAttribute("href") === href) return () => {};
  const link = document.createElement("link");
  link.rel = "manifest";
  link.href = href;
  // The first manifest in the head wins.
  document.head.prepend(link);
  return () => link.remove();
}
