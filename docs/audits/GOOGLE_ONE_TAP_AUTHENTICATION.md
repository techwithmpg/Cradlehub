# Google One Tap & Sign in with Google Architecture

## Overview

CradleHub integrates Google Identity Services (One Tap + official Sign in with Google button) and Supabase Auth (`signInWithIdToken` with SHA-256 nonce + PKCE OAuth redirect fallback) across:

- **Public customer website** (`/`, `/services`, `/products`, `/branches`, `/about`, `/contact`, `/book`)
- **Team / CRM / Owner / Manager login** (`/login`)
- **Installed Staff PWA login** (`/staff/login`)
- **Authenticated staff profile & security surfaces** (`/staff-portal/profile`, `/staff/profile`, `/staff/driver/profile`, `/account/security`)

Existing email/password authentication and self-service password recovery (`/forgot-password`, `/reset-password`) are preserved as first-class fallbacks.

## Security & Identity Preservation Guarantees

1. **Nonce Verification:** Google Identity Services receives the SHA-256 hex digest of a 256-bit cryptographic nonce, while Supabase `signInWithIdToken` receives the raw nonce (`Skip nonce checks` remains **Disabled** in Supabase project `lsrbwqhvzjfpiabeolkv`). Nonces rotate after every credential callback.
2. **Existing Identity Linking:** Supabase automatic identity linking preserves the existing `auth.users.id` when a verified Google account email matches the user's registered CradleHub email. Staff IDs, roles, branches, schedules, service assignments, and attendance device registrations remain intact.
3. **Controlled Linking for Mismatched Emails:** Staff with a different Google email cannot bypass access via Google One Tap. They authenticate with email/password (or password recovery) and explicitly connect Google via `/staff-portal/profile` or `/account/security` (`supabase.auth.linkIdentity`).
4. **Access Gating:** Inactive (`is_active = false`), archived (`archived_at IS NOT NULL`), merged (`merged_into_staff_id IS NOT NULL`), unverified, and unlinked Google users are denied access on `/login`, `/staff/login`, and `/auth/callback?portal=staff|staff_pwa`, and their temporary session is signed out cleanly. No staff rows are ever matched by name or phone, and no duplicate staff rows are created.
5. **Shared Workstation & Logout Safety:** `auto_select: false` and `prompt: "select_account"` are enforced across portals. Explicit logout across CRM, Owner, Manager, Staff PWA, Utility, Driver, and public customer surfaces revokes Google auto-select and sets a 12-hour One Tap suppression window; One Tap dismissal sets a 10-minute cooldown.
6. **Headers:** `Cross-Origin-Opener-Policy: same-origin-allow-popups` is narrowly scoped to authentication, account-linking, and public One Tap routes in `next.config.ts` while retaining `X-Frame-Options: DENY` and strict API/service-worker policies.

## Vercel & Supabase Environment Configuration

| Variable | Value / Source | Scope | Notes |
| --- | --- | --- | --- |
| `NEXT_PUBLIC_GOOGLE_CLIENT_ID` | `791453622688-qvqv03hfcfr52qbmj1688ii6952ds7fu.apps.googleusercontent.com` | Production, Development, Approved Preview | Public OAuth Web Client ID for `cradle-massage-wellness-maps`. Do not use dynamic unregistered preview URLs unless added to Authorized JavaScript Origins in Google Cloud. |
| Google Client Secret | Stored only inside Supabase Auth (`lsrbwqhvzjfpiabeolkv`) | Server-side Supabase Auth | Never store in Vercel frontend env vars or repository files. |

## Android Credential Manager Prerequisites (Future Native Integration)

Android native Google sign-in integration must use `androidx.credentials:credentials` + `com.google.android.libraries.identity.googleid` (`GetGoogleIdOption`) paired with `supabase.auth.signInWithIdToken` (no deprecated One Tap SDK), passing `NEXT_PUBLIC_GOOGLE_CLIENT_ID` as `setServerClientId(...)`.

Verified Driver release artifact signing identity (`E:\CradleHub_Release\driver-app-recovery-20261214\dist\CradleHub-Driver-v1.0.7.apk`):

- **Application ID / Package:** `com.mpgtechnologies.cradlehub.driver`
- **Certificate DN:** `CN=CradleHub Driver Release, OU=Mobile Engineering, O=Cradle Wellness Living Inc., L=Bacolod, ST=Negros Occidental, C=PH`
- **SHA-1 Fingerprint:** `E9:44:2D:E6:DA:98:89:CE:4B:E0:81:0D:37:B4:2C:5B:43:D0:80:72`
- **SHA-256 Fingerprint:** `B1:A1:3A:FA:41:54:EF:93:0B:D4:4C:93:53:6E:1B:6F:65:68:E8:48:7C:B2:68:B5:40:49:54:61:60:33:54:4B`

Register one Android OAuth client in Google Cloud project `cradle-massage-wellness-maps` per native package/signing fingerprint (and a separate Android OAuth client for the Staff app once its release signing identity is finalized).
