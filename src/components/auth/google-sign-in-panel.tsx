"use client";

export type GoogleSignInPortal = "staff" | "staff_pwa" | "public";

export type GoogleSignInPanelProps = {
  clientId: string;
  onError: (message: string | null) => void;
  staffPwa?: boolean;
  returnTo?: string | null;
  loggedOut?: boolean;
  portal?: GoogleSignInPortal;
  enableOneTap?: boolean;
  onSignedIn?: () => void | Promise<void>;
  renderButton?: boolean;
  variant?: "light" | "dark";
  publicNextPath?: string;
};

/**
 * Google One Tap and Google Identity Services sign-in have been disabled.
 * Standard Supabase email/password authentication remains active.
 */
export function GoogleSignInPanel(props: GoogleSignInPanelProps) {
  void props;
  return null;
}
