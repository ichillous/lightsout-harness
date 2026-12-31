# Messaging

## Entities
- `thread`: id, listing_id or order_id, buyer_id, seller_id, status, last_message_at.
- `message`: id, thread_id, sender_id, body, attachments, created_at, masked (bool), read_at.
- `report`: message_id or user_id, reporter_id, reason, status.

## Thread states
| from | to |
| --- | --- |
| open | closed (order done plus 30 days), blocked (either side blocks) |
| closed | open (new order between the same two) |
| blocked | open (the blocker unblocks) |

## Invariants
- Only the two sides of a thread (and moderators, with a reason, audited) can read it.
- Before an order is confirmed, phone numbers, emails and payment links in a message are masked and the message is marked masked.
- A blocked side can't send; reports go to the moderation queue.
- New-message notices go through the email or text adapter, at most one per thread per 10 minutes.
- Bodies are shown escaped; attachments are type and size checked.

## Tests
- `T-msg-1` a third user asking for a thread gets 404.
- `T-msg-2` "call me at 614-555-0100" before confirmation is delivered with the number masked.
- `T-msg-3` after blocking, the blocked side's send is refused.
- `T-msg-4` five messages in a minute send one notice.
