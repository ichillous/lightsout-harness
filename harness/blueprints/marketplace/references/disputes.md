# Disputes

## Entities
- `dispute`: id, order_id (one open at a time), opened_by, reason (`no_show`, `not_as_described`, `damaged`, `other`), requested_refund_cents, status, deadline_at, decided_by, decision, decision_note.
- `dispute_evidence`: dispute_id, side, text, files, at.

## Dispute states
| from | to |
| --- | --- |
| open | awaiting_seller (notice sent) |
| awaiting_seller | under_review (seller answered, or deadline passed), resolved (seller accepts the refund) |
| under_review | resolved (moderator decides, with reason) |
| resolved | none |

## Invariants
- A dispute can be opened only on a completed or no-show order, within the dispute window (7 days by default).
- Opening a dispute holds the seller's payout for that order.
- A decision is a refund amount from 0 to what was captured; it writes ledger lines and releases or reverses the payout in one transaction.
- Both sides see the same timeline: evidence, deadlines and the decision with its note.
- Deadlines move the dispute on by themselves; nothing waits forever.

## Tests
- `T-disp-1` a dispute outside the window, or on a canceled order, is refused.
- `T-disp-2` opening a dispute holds the payout; a full-refund decision reverses it and balances the ledger.
- `T-disp-3` a second open dispute on the same order is refused.
- `T-disp-4` the seller's deadline passing moves the dispute to under_review.
