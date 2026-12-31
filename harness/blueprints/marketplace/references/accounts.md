# Accounts: buyers, sellers and providers

## Entities
- `user`: id, email (unique, case-insensitive), phone (optional, verified), name, password_hash (argon2id or scrypt), status, created_at.
- `seller`: id, owner user_id, display name, slug, bio, time zone, payout_account_ref (the provider's id, never bank numbers), verification status, status.
- `provider`: id, seller_id, name, user_id (nullable). Staff who deliver the service; in single mode the business's staff.
- `availability`: provider_id, weekly rules (day, start, end), exceptions (date, closed or hours), in the seller's time zone.

## Seller states
| from | to |
| --- | --- |
| draft | pending_verification, active (verification `none`) |
| pending_verification | active, rejected (with reason) |
| active | paused (seller), suspended (moderator, with reason) |
| paused / suspended | active |

## Invariants
- One user can be a buyer and a seller; actions check the side the request acts as.
- A seller can't take orders until active, and in `payments.live` mode until payouts are set up at the provider.
- Sign-in rules: rate limits, single-use hashed tokens, sessions revoked on password change, CSRF on every form.
- Availability is stored in the seller's zone; a daylight-saving change never moves a booked slot.
- Suspending a seller hides their listings at once and keeps every existing order and its money as it was.

## Tests
- `T-acct-1` a buyer calling a seller route gets 403 and changes nothing.
- `T-acct-2` an unverified seller's listing can't be booked.
- `T-acct-3` weekly availability 9 to 17 in New York shows 9 to 17 local on both sides of a daylight-saving change.
- `T-acct-4` suspending a seller hides their listings and leaves their orders untouched.
- `T-acct-5` sign-in: the 6th wrong password in 15 minutes is refused even when right.
