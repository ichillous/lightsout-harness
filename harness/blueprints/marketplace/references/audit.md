# Audit log

Build this first. Every other module writes to it.

## Entity
`audit_entry`: id, at (UTC), actor (user id, `system`, `webhook:<provider>`, `admin:<id>`), role, action, entity, entity_id, before (JSON), after (JSON), reason, request_id, ip.

## Rules
- Append-only. No update or delete path. Corrections are new entries.
- Written in the same transaction as the change it records.
- `reason` is required for moderation, refunds, dispute decisions, payout holds and admin overrides.
- Never store card data, tokens, keys or a hidden phone number or email in before/after. Mask them.
- Admins search by entity, id, actor, action and date, newest first, paged. Sellers and buyers see the history of their own orders only.

## Tests
- `T-audit-1` each write route adds exactly one entry with actor, action and before/after.
- `T-audit-2` reads add no entries.
- `T-audit-3` there is no way to edit or delete an entry (API 405, DB role has no UPDATE or DELETE).
- `T-audit-4` a write that fails rolls back its entry too.
- `T-audit-5` a card number, token or hidden contact detail sent in a request never appears in an entry.
