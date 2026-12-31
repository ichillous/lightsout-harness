# Orders and bookings

## Entities
- `order`: id, number, buyer_id, seller_id, listing_id, provider_id, kind, starts_at and ends_at (slot or range) or qty (item), price snapshot, fees snapshot, total_cents, currency, status, cancellation policy snapshot, notes.
- `hold`: listing_id, provider_id, starts_at, ends_at, buyer_id, expires_at. A slot held during checkout.
- `slot_claim`: provider_id, slot start (unique), order_id or hold_id. The database row that makes double-booking impossible.

## Order states
| from | to |
| --- | --- |
| pending_payment | confirmed (paid, or pay at visit), expired (hold ran out) |
| requested (seller accepts) | confirmed, declined |
| confirmed | completed, canceled_by_buyer, canceled_by_seller, no_show |
| completed | disputed (within the dispute window) |
| disputed | resolved |
| canceled_* / declined / expired / no_show / resolved | none |

## Invariants
- A slot or unit is claimed by one hold or order at a time, enforced by a unique constraint or an exclusion constraint, inside the same transaction as the hold or order.
- Holds expire by themselves; an expired hold frees its claim.
- Cancellation money follows the policy snapshot on the order, not the listing's current policy.
- A seller cancel always refunds the buyer in full.
- Bookings respect buffers and availability; a booking can't start in the past or outside open hours.
- Every order has one confirmation message per side, sent once (idempotent).

## Tests
- `T-order-1` two buyers booking the same slot at once: one order, one "just taken".
- `T-order-2` a hold that expires frees the slot; the late buyer gets a plain message.
- `T-order-3` cancel 30 hours before with a 24-hour free policy refunds in full; 2 hours before charges the late fee.
- `T-order-4` changing the listing's policy after booking doesn't change that order's refund.
- `T-order-5` a booking outside open hours or in the past is refused.
- `T-order-6` the same checkout sent twice with one Idempotency-Key makes one order.
