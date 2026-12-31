# Payments, payouts and refunds (ready, off until keys)

With payments off, orders confirm as "pay at visit" and the ledger still records what is owed. A provider adapter (Stripe Connect-shaped) turns on only when its keys are saved and `payments.live` is true.

## Entities
- `ledger_line`: id, order_id, account (`buyer`, `seller:<id>`, `platform`, `provider_fees`, `refunds`), amount_cents (signed), currency, kind, at. Lines for one money event sum to zero.
- `payment`: order_id, provider_payment_id, amount_cents, status, captured_at.
- `payout`: seller_id, amount_cents, status, scheduled_for, provider_payout_id, hold_reason.
- `payment_event`: provider event id (unique), type, received_at, processed_at.

## Payment and payout states
| payment from | to |
| --- | --- |
| requires_action | authorized, failed |
| authorized | captured, voided |
| captured | partially_refunded, refunded |

| payout from | to |
| --- | --- |
| pending | scheduled (after payoutDelayDays and no open dispute) |
| scheduled | paid, failed |
| pending / scheduled | held (open dispute or moderator, with reason) |
| held | scheduled |

## Invariants
- The app never sees or stores card numbers or bank numbers; checkout and seller onboarding are the provider's hosted pages.
- Every money change writes balanced ledger lines in the same transaction as the state change.
- Refunds never exceed what was captured; partial refunds add up.
- A payout is held while its order has an open dispute.
- Webhooks verify the signature, are processed once per event id, and tolerate out-of-order delivery.
- Fees are computed from the order's fee snapshot, rounding once, in the platform's favor by at most 1 cent, recorded as its own line.

## Tests
- `T-pay-1` a $50 booking with a 10 % fee: lines buyer -5000, seller +4500, platform +500, sum 0.
- `T-pay-2` the same webhook event twice changes the payment once.
- `T-pay-3` a refund larger than what is left is refused and writes nothing.
- `T-pay-4` an open dispute holds the seller's payout; resolving it releases or reverses it.
- `T-pay-5` with payments off, an order confirms as pay at visit and the ledger shows the amount owed.
