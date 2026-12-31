# Reviews

## Entities
- `review`: id, order_id (unique), author side (`buyer` or `seller`), author_id, subject_id, rating (1 to 5), text, status, created_at, seller_reply, hidden_reason.

## Review states
| from | to |
| --- | --- |
| pending (window open, the other side hasn't written) | published (both wrote, or window closed) |
| published | hidden (moderator, with reason) |
| hidden | published (moderator) |

## Invariants
- Only a completed order can be reviewed, once per side, within the review window (14 days by default).
- Reviews publish together, or when the window closes, so neither side can answer the other's review.
- A seller can reply once, publicly; they can't edit or delete the review.
- Hiding needs a reason and keeps the review in the audit log. The listing's average counts published reviews only, with a minimum count before it shows.

## Tests
- `T-rev-1` a canceled or unpaid order can't be reviewed.
- `T-rev-2` a second review on the same order by the same side is refused.
- `T-rev-3` a review stays hidden from the other side until both wrote or the window closed.
- `T-rev-4` a hidden review leaves the average; unhiding brings it back.
