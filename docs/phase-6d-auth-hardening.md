# Phase 6D — Auth hardening

Three gaps closed before public deployment: an open Host header, unproven
email addresses, and no way to recover an account.

## 1. Exact host

Before: `trustHost: true` made Auth.js accept any `Host` header, and
invitation links fell back to the request's origin.

Now:

- `AUTH_URL` is **required in production**.
  - `env.ts` rejects a production environment without it.
  - `getAppOrigin()` throws.
  - It must be `https`, except on loopback for rehearsals.
  - It may not carry credentials.
- Auth.js trusts the host only outside production or when `AUTH_URL` is set.
  next-auth then uses `AUTH_URL` instead of the request's `Host`. Without it,
  production auth fails closed (`UntrustedHost`).
- `proxy.ts` answers **421** to any production request whose `Host` is not
  `AUTH_URL`'s host. This happens before any page, API route or Auth.js
  handler runs.
- Every emailed link (verification, reset, invitation) is built by
  `appUrl()` from `AUTH_URL`. Nothing derives an origin from request headers.

## 2. Email verification (soft gate)

- `User.emailVerifiedAt` is new. The migration backfills existing users as
  verified (`createdAt`), so nobody is locked out.
- Signup (form and `POST /api/auth/register`) mails a confirmation link after
  the response is sent. Delivery failure never blocks signup.
- Unverified users can sign in and use their workspace. The dashboard shows a
  banner with a rate-limited **Resend link** button.
- **Creating or resending invitations requires a verified address**
  (`403 EMAIL_UNVERIFIED`). An unproven account cannot make FlowForge mail
  arbitrary addresses.
- Accepting an invitation verifies the account: its token was mailed to that
  address. A completed password reset verifies it for the same reason.
- `/verify-email?token=` shows a **Confirm** button instead of confirming on
  load. Mail scanners that prefetch links cannot confirm.

## 3. Password reset

- `/forgot-password` always answers "if an account uses that address, we sent
  a link".
  - The lookup and the send run after the response (`after()`), so timing
    does not reveal accounts either.
  - Accounts without a password get nothing.
- Rate limits:

  | Bucket | Limit |
  |---|---|
  | `passwordResetIp` | 10 per 10 minutes |
  | `passwordResetEmail` | 3 per hour; silent once exceeded |
  | `authTokenIp` (submitting tokens) | 20 per 10 minutes |
  | `verificationResend` | 5 per hour per user |

- `/reset-password?token=` takes the new password (12–128 characters, typed
  twice). On success:
  - the password hash is replaced;
  - every other reset link is voided;
  - `User.sessionVersion` is incremented, which **signs out every existing
    session**;
  - the address counts as verified.
- The token pages set a `no-referrer` policy, so the token does not leak
  through a Referer header.

## Tokens

Table `AuthToken`: `purpose`, `tokenHash`, `email`, `expiresAt`, `usedAt`.

| | Verification | Reset |
|---|---|---|
| Prefix | `ffev_` | `ffpr_` |
| Lifetime | 24 hours | 30 minutes |

- A token is the prefix plus 32 random bytes in base64url. Only its SHA-256
  hex digest is stored.
- Issuing a token voids earlier unused tokens of the same purpose. Only the
  newest link works.
- Consumption is one conditional `UPDATE … RETURNING`. It succeeds only when
  all of these hold:
  - the token is unused and unexpired;
  - the purpose matches;
  - **the user's email still equals the address the token was sent to**.

  Two concurrent clicks cannot both succeed. An email change voids
  outstanding links.
- All timestamps come from the database clock. CHECK constraints enforce:
  - the hash format;
  - a lifetime of at most 24 hours;
  - `usedAt >= createdAt`.
- Runtime grant: `SELECT, INSERT, UPDATE ("usedAt")`. The app role cannot
  change the hash, purpose, address or expiry.

## Session revocation

- The JWT stores `sv`, the value of `User.sessionVersion` at login.
- Every session read compares it with the live value. On a mismatch, the JWT
  callback returns `null` and Auth.js clears the session.
- Tokens minted before this phase carry no `sv`, which counts as version 0.
- A deleted user keeps the existing behaviour: the generic recovery page.

## Operations

- Set `AUTH_URL=https://<your host>`.
- Configure SMTP: `SMTP_HOST`, `SMTP_PORT`, `SMTP_FROM`, and the rest.
  Locally, Mailpit at `http://localhost:8025` shows every message.
- The default sender is now `FlowForge <no-reply@flowforge.local>`. Set
  `SMTP_FROM` to an address on your domain.
- Expired and used tokens are harmless. Prune them with:
  `DELETE FROM "AuthToken" WHERE "expiresAt" < now() - interval '7 days';`

## Not in scope

- Changing a signed-in user's email or password from settings.
- MFA.
- OAuth sign-in.
- Deleting old tokens automatically.
