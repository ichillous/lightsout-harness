# Listings

## Entities
- `listing`: id, seller_id, title, description, category, price_cents, currency, duration_minutes or unit, capacity, location (optional), photos, status, published_at.
- `listing_revision`: listing_id, changed fields, at, actor. Price and terms changes keep history.
- `moderation_item`: listing_id, reason (`new`, `edited`, `reported`), status, decided_by, note.

## Listing states
| from | to |
| --- | --- |
| draft | pending_review (review on), live (review off) |
| pending_review | live, rejected (with reason) |
| live | paused (seller), pending_review (material edit, review on), removed (moderator, with reason) |
| paused | live |
| rejected | draft (seller edits) |
| removed | none |

## Invariants
- Only `live` listings appear in search or take orders.
- Editing price or terms never changes an existing order: orders keep the price and terms they were made at.
- Photos are resized, stripped of location data, and limited in size and type on upload.
- A listing's text is shown escaped: no HTML or script from sellers runs on the page.
- A removed listing keeps its orders, reviews and history.

## Tests
- `T-list-1` a draft or paused listing is not in search and can't be ordered.
- `T-list-2` changing the price after an order keeps the order's price.
- `T-list-3` with review on, a material edit sends a live listing back to pending_review.
- `T-list-4` a script tag in a description shows as text.
- `T-list-5` an uploaded photo has no GPS data.
