# Description to config

The owner describes the marketplace in plain words. You write `app.config.json` at the repo root. The app reads it at start; fees, policies and categories are never hard-coded.

## Read the description for
| They say | You set |
| --- | --- |
| "hosts", "tutors", "barbers", "vendors" and "guests", "students", "clients" | `sides.seller.noun`, `sides.buyer.noun` |
| one shop or clinic taking bookings for its staff | `sellers.mode: "single"`, staff as `providers` |
| "book a time", "rent for days", "buy and ship", "order and pick up" | `orders.kind`: `slot`, `range`, `item` or `pickup` |
| "we take 10%", "booking fee", "free for sellers" | `fees` |
| "free cancellation up to 24 hours" | `orders.cancellation` |
| "we check every listing", "verified sellers" | `listings.review`, `sellers.verification` |
| categories, "near me", price, dates, ratings | `search.filters`, `search.geo` |

Unknown? Pick the safe default below and write the assumption in the spec. Never stop to ask.

## Example
```json
{
  "product": { "name": "Fade Finder", "currency": "USD", "timezone": "America/New_York" },
  "sides": { "seller": { "noun": "barber" }, "buyer": { "noun": "client" } },
  "sellers": { "mode": "single", "verification": "none", "providers": ["Ali", "Sam", "Jo"] },
  "modules": { "search": true, "payments": true, "reviews": true, "messaging": true, "disputes": false },
  "listings": { "review": "none", "categories": ["haircut", "beard", "kids cut"] },
  "orders": { "kind": "slot", "slotMinutes": 30, "bufferMinutes": 5, "holdMinutes": 10, "cancellation": { "freeUntilHours": 24, "lateFeePct": 50 } },
  "fees": { "platformPct": 0, "buyerFeeCents": 0 },
  "payments": { "provider": "stripe", "capture": "at-booking", "payoutDelayDays": 2, "live": false },
  "search": { "filters": ["category", "provider", "date", "price"], "geo": false },
  "roles": {
    "owner": ["*"],
    "staff": ["orders.read", "orders.complete", "messages.*", "availability.write"],
    "seller": ["listings.*", "orders.read", "orders.accept", "orders.complete", "messages.*", "payouts.read"],
    "buyer": ["search.*", "orders.create", "orders.cancel", "reviews.write", "messages.*", "disputes.open"],
    "moderator": ["listings.review", "reviews.hide", "disputes.*", "*.read"]
  }
}
```

## Safe defaults
Multi-seller, `orders.kind: "slot"`, holds of 10 minutes, free cancellation until 24 hours before, platform fee 10 %, payments off (`live: false`, orders confirm as "pay at visit"), listings reviewed before going live, contact details hidden until an order is confirmed, disputes on for multi-seller and off for single.

## Tests
- `T-config-1` the app refuses to start on an invalid config and names the bad key.
- `T-config-2` a module that is off has no routes, menu entries or API writes.
- `T-config-3` single mode hides seller sign-up and lists the business's providers instead.
