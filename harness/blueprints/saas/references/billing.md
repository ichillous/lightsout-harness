# Plans, limits and billing (ready, off until keys)

The app works fully with billing off: plans and limits apply, and the owner can set an org's plan by hand. A payment provider (Stripe-shaped adapter) turns on only when its keys are saved and `billing.live` is true.

## Entities
- `plan`: from the config: code, name, price_cents, currency, interval, per_seat, limits (map), features (list).
- `subscription`: org_id, plan_code, status, seats, trial_ends_at, current_period_end, cancel_at_period_end, provider_customer_id, provider_subscription_id.
- `usage_counter`: org_id, metric, period, count.
- `billing_event`: provider event id (unique), type, received_at, processed_at, result.

## Subscription states
| from | to |
| --- | --- |
| trialing | active (paid), canceled (trial ends with no payment method) |
| active | past_due (payment failed), canceled (period end, if cancel_at_period_end) |
| past_due | active (paid), canceled (dunning over) |
| canceled | active (new checkout) |

The org's state follows: past_due here makes the org past_due; canceled moves it to the free plan.

## Invariants
- Limits are enforced on the server when the write happens, from one entitlements function. The UI only mirrors it.
- Downgrading below current use never deletes data: new creation is blocked with a plain message until under the limit.
- The app never sees or stores card numbers. Checkout and the card form are the provider's hosted pages.
- Webhooks verify the provider's signature, are processed once per event id, and tolerate out-of-order delivery (the newest period wins).
- Every plan change, comp and refund is audited with who and why.
- Prices are integer cents; per-seat totals are computed, never typed.

## Tests
- `T-bill-1` the free plan's 3-project limit blocks project 4 with the limit named; upgrading allows it.
- `T-bill-2` the same webhook event delivered twice changes the subscription once.
- `T-bill-3` a webhook with a bad signature is refused (400) and changes nothing.
- `T-bill-4` downgrade with use over the new limit keeps all data and blocks only new creation.
- `T-bill-5` with billing off, an admin can set a plan by hand and limits follow it.
- `T-bill-6` payment failed: subscription and org go past_due; writes answer 402 after the grace days.
