"use client";

import { useCallback, useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { AlertCircle, CheckCircle2, Link2, Loader2, Unlink } from "lucide-react";
import { createClient } from "@/lib/supabase/client";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";

type UserIdentitySummary = {
  id: string;
  identityId: string;
  provider: string;
  email: string | null;
};

type GoogleAccountLinkingCardProps = {
  returnPath: string;
  userEmail: string | null;
  googleLinkedSuccess?: boolean;
};

export function GoogleAccountLinkingCard({
  returnPath,
  userEmail,
  googleLinkedSuccess = false,
}: GoogleAccountLinkingCardProps) {
  const router = useRouter();
  const [identities, setIdentities] = useState<UserIdentitySummary[]>([]);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState<"link" | "unlink" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [statusMessage, setStatusMessage] = useState<string | null>(
    googleLinkedSuccess
      ? "Google account connected to your CradleHub profile."
      : null
  );

  const fetchIdentitiesList = useCallback(async (): Promise<{
    identities: UserIdentitySummary[];
    error: string | null;
  }> => {
    try {
      const supabase = createClient();
      const { data, error: fetchError } = await supabase.auth.getUserIdentities();
      if (fetchError) throw fetchError;

      const list: UserIdentitySummary[] = (data?.identities ?? []).map((identity) => ({
        id: identity.id,
        identityId: identity.identity_id,
        provider: identity.provider,
        email:
          typeof identity.identity_data?.email === "string"
            ? identity.identity_data.email
            : null,
      }));
      return { identities: list, error: null };
    } catch {
      return { identities: [], error: "Could not load connected sign-in methods." };
    }
  }, []);

  const loadIdentities = useCallback(async () => {
    setLoading(true);
    setError(null);
    const result = await fetchIdentitiesList();
    if (result.error) {
      setError(result.error);
    } else {
      setIdentities(result.identities);
    }
    setLoading(false);
  }, [fetchIdentitiesList]);

  useEffect(() => {
    let active = true;
    void fetchIdentitiesList().then((result) => {
      if (!active) return;
      if (result.error) {
        setError(result.error);
      } else {
        setIdentities(result.identities);
      }
      setLoading(false);
    });
    return () => {
      active = false;
    };
  }, [fetchIdentitiesList]);

  const googleIdentity = identities.find((item) => item.provider === "google") ?? null;
  const canUnlinkGoogle = Boolean(googleIdentity && identities.length > 1);

  const handleLinkGoogle = async () => {
    if (busy) return;
    setBusy("link");
    setError(null);
    setStatusMessage(null);

    try {
      const supabase = createClient();
      const callbackUrl = new URL("/auth/callback", window.location.origin);
      const nextUrl = new URL(returnPath, window.location.origin);
      nextUrl.searchParams.set("linked", "google");
      callbackUrl.searchParams.set("next", `${nextUrl.pathname}${nextUrl.search}`);

      const { error: linkError } = await supabase.auth.linkIdentity({
        provider: "google",
        options: {
          redirectTo: callbackUrl.toString(),
          queryParams: {
            prompt: "select_account",
          },
        },
      });

      if (linkError) {
        if (linkError.message.toLowerCase().includes("manual linking")) {
          throw new Error(
            "Manual Google linking is not enabled on this Supabase project yet. Use password sign-in or contact your administrator to update your email."
          );
        }
        throw linkError;
      }
    } catch (err) {
      setBusy(null);
      setError(
        err instanceof Error && err.message
          ? err.message
          : "Could not start Google account linking. Please try again."
      );
    }
  };

  const handleUnlinkGoogle = async () => {
    if (!googleIdentity || !canUnlinkGoogle || busy) return;
    setBusy("unlink");
    setError(null);
    setStatusMessage(null);

    try {
      const supabase = createClient();
      const { data, error: fetchError } = await supabase.auth.getUserIdentities();
      if (fetchError) throw fetchError;
      const target = data?.identities?.find((item) => item.provider === "google");
      if (!target) {
        await loadIdentities();
        return;
      }

      const { error: unlinkError } = await supabase.auth.unlinkIdentity(target);
      if (unlinkError) throw unlinkError;

      setStatusMessage("Google sign-in was disconnected. Email and password sign-in remains active.");
      await loadIdentities();
      router.refresh();
    } catch (err) {
      setError(
        err instanceof Error && err.message
          ? err.message
          : "Could not unlink this Google account."
      );
    } finally {
      setBusy(null);
    }
  };

  return (
    <section className="cs-card p-6">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
        <div>
          <h3 className="text-lg font-semibold text-text">Google Sign-In &amp; Account Recovery</h3>
          <p className="mt-1 text-sm text-text-muted">
            Link a verified Google account to recover access easily without changing your staff
            profile, role, branch, schedules, or attendance devices.
          </p>
        </div>
        <Badge
          variant="outline"
          className={
            googleIdentity
              ? "w-fit border-[#CFE8D7] bg-[#EFF8F1] text-[#28633A]"
              : "w-fit border-border-soft text-text-muted"
          }
        >
          {loading ? "Checking…" : googleIdentity ? "Google connected" : "Not connected"}
        </Badge>
      </div>

      <div className="mt-4 rounded-xl border border-border-soft bg-[var(--cs-surface-warm)] p-4 text-sm">
        <div className="flex flex-col gap-1">
          <span className="text-xs font-semibold uppercase tracking-wide text-text-muted">
            Primary CradleHub Email
          </span>
          <span className="font-medium text-text">{userEmail ?? "Unavailable"}</span>
        </div>

        {googleIdentity ? (
          <div className="mt-3 border-t border-border-soft pt-3">
            <span className="text-xs font-semibold uppercase tracking-wide text-text-muted">
              Connected Google Email
            </span>
            <p className="mt-0.5 font-medium text-text">
              {googleIdentity.email ?? "Verified Google identity"}
            </p>
          </div>
        ) : null}
      </div>

      {statusMessage ? (
        <div className="mt-4 flex items-start gap-2 rounded-lg border border-[#CFE8D7] bg-[#EFF8F1] px-3 py-2.5 text-xs text-[#28633A]">
          <CheckCircle2 className="mt-px size-4 shrink-0" aria-hidden="true" />
          <span>{statusMessage}</span>
        </div>
      ) : null}

      {error ? (
        <div
          role="alert"
          className="mt-4 flex items-start gap-2 rounded-lg border border-[#EDCCCC] bg-[#F8EEEE] px-3 py-2.5 text-xs text-[#5A1A1A]"
        >
          <AlertCircle className="mt-px size-4 shrink-0" aria-hidden="true" />
          <span>{error}</span>
        </div>
      ) : null}

      <div className="mt-4 flex flex-wrap items-center gap-3">
        {!googleIdentity ? (
          <Button
            type="button"
            disabled={loading || busy !== null}
            onClick={() => void handleLinkGoogle()}
          >
            {busy === "link" ? (
              <>
                <Loader2 className="size-4 animate-spin" aria-hidden="true" />
                Connecting Google…
              </>
            ) : (
              <>
                <Link2 className="size-4" aria-hidden="true" />
                Link Google Account
              </>
            )}
          </Button>
        ) : (
          <Button
            type="button"
            variant="outline"
            disabled={!canUnlinkGoogle || loading || busy !== null}
            onClick={() => void handleUnlinkGoogle()}
          >
            {busy === "unlink" ? (
              <>
                <Loader2 className="size-4 animate-spin" aria-hidden="true" />
                Disconnecting…
              </>
            ) : (
              <>
                <Unlink className="size-4" aria-hidden="true" />
                Unlink Google Account
              </>
            )}
          </Button>
        )}

        {googleIdentity && !canUnlinkGoogle ? (
          <span className="text-xs text-text-muted">
            Set a password before unlinking your only sign-in method.
          </span>
        ) : null}
      </div>
    </section>
  );
}
