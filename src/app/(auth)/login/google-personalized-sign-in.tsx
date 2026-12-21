"use client";

type GooglePersonalizedSignInProps = {
  clientId: string;
  onError: (message: string | null) => void;
  staffPwa?: boolean;
  returnTo?: string | null;
  loggedOut?: boolean;
};

export function GooglePersonalizedSignIn(props: GooglePersonalizedSignInProps) {
  void props;
  return null;
}
