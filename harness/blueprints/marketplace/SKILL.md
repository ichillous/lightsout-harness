---
name: lightsout-blueprint-marketplace
description: Blueprint for building a two-sided marketplace or booking app (buyers and sellers, listings with moderation, search and filters, bookings or orders with no double-booking, payments-ready ledger with payouts and refunds, reviews, messaging, disputes, audit log, admin). Read before planning or building any app where people find, book or buy from others, or book one business's services.
---

# Marketplace blueprint (two-sided, bookings or orders)

You build an app where buyers find and book or buy from sellers, from a plain-words description.
It also fits one business taking bookings (a barbershop, a clinic, a studio): the business is the
only seller and its staff are the providers. Read this file, then only the reference files for the
modules that are on.

## Order of work
1. Turn the description into `app.config.json` with [app-to-config](references/app-to-config.md). Unknowns get safe defaults; write each assumption in the spec.
2. Build the core first: [audit](references/audit.md), then [accounts](references/accounts.md), then [listings](references/listings.md).
3. Then [search](references/search.md) and [orders and bookings](references/orders-bookings.md), then [payments](references/payments.md).
4. Then the trust layer: [reviews](references/reviews.md), [messaging](references/messaging.md) and [disputes](references/disputes.md).
5. Build the admin area at `/admin` (moderation queue, disputes, payouts, settings for the payment and email keys).
6. Make the app start with one command on a clean computer, with seed data (sellers, listings with open times, one buyer) and a health route, so the harness can start it and run the checks.

## Rules for every module
- **One write = one transaction**: the change, its ledger lines and its audit entry commit together or not at all.
- **No double-booking, ever.** Capacity is enforced in the database (an exclusion constraint, a unique slot row, or a row lock), never only by a check before the insert.
- **Money is a ledger.** Integer cents with a currency code; every money change is balanced ledger lines. Totals are computed from lines, never stored alone.
- **Both sides are checked on the server.** A buyer can't act as the seller of an order, and the other way round. Another party's record answers 404.
- **State machines are enforced on the server.** A move not in the module's table is refused with a plain message.
- **Idempotency**: checkout, booking and payout writes accept an `Idempotency-Key`; payment webhooks are de-duplicated by event id.
- **Time**: stored in UTC; every slot belongs to the seller's time zone and shows in the viewer's, with the zone named.
- **Personal details stay private**: phone numbers and emails are hidden from the other side until the config says (usually after a confirmed order), and masked in messages before that.
- **Email and texts** go through an adapter that writes to a local outbox until keys are set.
- **No hard deletes** of orders, ledger lines, reviews or disputes. Cancel, refund or hide instead.

## Acceptance tests
Each reference file lists tests named `T-<module>-<n>`. Write them first, as real tests in the app's test runner, and keep the names in the test titles. Every module that is on needs all of its tests passing, plus:
- `T-core-1` 20 buyers booking the last open slot at the same moment: exactly one booking is made, the rest get a plain "just taken" answer.
- `T-core-2` for every order, the ledger lines sum to zero, and buyer paid = seller payout + platform fee + refunds.
- `T-core-3` a failed write leaves no partial rows, no ledger lines and no audit entry.
- `T-core-4` the app starts with one command on a clean checkout, seeds demo data, and its health route answers 200.

## Use the code graph
Before you change a module, read the 4D context block: callers, blast radius and the tests that cover the files come from the code graph. The booking and ledger code is the most depended on: check its blast radius and run the tests it lists before each change. The owner watches the build on the dashboard (`node "${CLAUDE_PLUGIN_ROOT}/cli/lightsout-harness.js" dashboard`).
