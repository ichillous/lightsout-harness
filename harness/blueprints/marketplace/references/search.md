# Search and discovery

## Entities
- `search_index`: one row per live listing with the filterable fields, price, rating average, review count, location point, and next open times.
- `saved_search` (optional): user_id, query, filters, notify.

## Index states
| from | to |
| --- | --- |
| absent | indexed (listing goes live) |
| indexed | stale (listing, availability or rating changed), absent (listing leaves live) |
| stale | indexed (reindex job, within seconds) |

## Rules
- Filters from the config (category, price range, date and time, provider, rating, distance). Every filter runs on the server; results are paged with a stable order (keyset, not offset, past page 10).
- Date search shows only listings with an open slot or range in that window, computed from availability minus bookings and holds.
- Ranking is plain and explainable: text match, then rating with a minimum review count, then distance or soonest opening. No paid boosting unless the config says so, and then it is labeled.
- Empty results suggest the nearest wider search (fewer filters, nearby dates).

## Invariants
- Search never shows a listing that is not live or a seller that is not active.
- A listing booked full for a date doesn't show for that date.
- The index catches up within 10 seconds of a change; the order page always checks the real tables, never the index.

## Tests
- `T-search-1` a price filter of 20 to 40 returns only listings priced 2000 to 4000 cents.
- `T-search-2` a fully booked date hides the listing for that date only.
- `T-search-3` paging through results never repeats or skips a listing while new ones are added.
- `T-search-4` a paused listing leaves the results within 10 seconds.
- `T-search-5` a search with no results suggests a wider one.
