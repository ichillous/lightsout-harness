# Sign-in, sessions and accounts

## Entities
- `user`: id, email (unique, compared case-insensitively), name, password_hash (argon2id or scrypt, nullable for magic-link-only), email_verified_at, mfa_secret (encrypted), status, last_sign_in_at.
- `session`: id (random 256-bit), user_id, current_org_id, created_at, last_seen_at, expires_at, ip, user_agent, revoked_at.
- `auth_token`: user_id, kind (`verify-email`, `reset-password`, `magic-link`), token_hash, expires_at, used_at.
- `api_key` (when on): org_id, name, prefix, key_hash, role, created_by, last_used_at, revoked_at.

## User states
| from | to |
| --- | --- |
| unverified | active (email verified) |
| active | locked (too many failures, timed), disabled (admin or owner, with reason) |
| locked | active (time passes, or a reset) |
| disabled | active (admin, with reason) |

## Invariants
- Sign-in, reset and magic-link requests answer the same way whether or not the email exists.
- Rate limits: 5 wrong passwords per account per 15 minutes, and per address; then a timed lock.
- Tokens are single-use, short-lived (reset 30 min, magic link 15 min) and stored only as hashes.
- A new password, a reset or disabling a user revokes every other session of that user.
- Session cookie `HttpOnly; Secure; SameSite=Lax`, rotated on sign-in. Every form and state-changing call checks a CSRF token or a same-origin header.
- An API key acts with its own role inside its own org only, is shown once, and can be revoked at once.
- Owners and platform admins need MFA when `auth.mfa` is `optional` or `required`.

## Tests
- `T-auth-1` the 6th wrong password in 15 minutes is refused even when right; a reset ends the lock.
- `T-auth-2` reset for an unknown email answers exactly like a known one.
- `T-auth-3` a used or expired reset token is refused.
- `T-auth-4` changing the password signs out every other session.
- `T-auth-5` a state-changing request without CSRF proof changes nothing (403).
- `T-auth-6` a revoked API key is refused on the next call; a key never reads another org.
- `T-auth-7` emails compare case-insensitively: `A@x.com` and `a@x.com` are one account.
