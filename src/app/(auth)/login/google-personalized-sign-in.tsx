"use client";

import { GoogleSignInPanel } from "@/components/auth/google-sign-in-panel";

type GooglePersonalizedSignInProps = {
  clientId: string;
  onError: (message: string | null) => void;
  staffPwa?: boolean;
  returnTo?: string | null;
  loggedOut?: boolean;
};

export function GooglePersonalizedSignIn({
  clientId,
  onError,
  staffPwa = false,
  returnTo = null,
  loggedOut = false,
}: GooglePersonalizedSignInProps) {
  return (
    <GoogleSignInPanel
      clientId={clientId}
      onError={onError}
      staffPwa={staffPwa}
      returnTo={returnTo}
      loggedOut={loggedOut}
      portal={staffPwa ? "staff_pwa" : "staff"}
      enableOneTap={!loggedOut}
      variant={staffPwa ? "dark" : "light"}
    />
  );
}
