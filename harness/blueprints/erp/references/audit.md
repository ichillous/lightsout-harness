# Audit log

Build this first. Every other module writes to it.

## Entity
`audit_entry`: id, at (UTC), actor (user id or `mcp:ops`), role, tool or endpoint, entity, entity_id, action, before (JSON), after (JSON), reason, request_id (idempotency key), ip/session (UI only).

## Rules
- Append-only. No update or delete path, not even for the owner. Corrections are new entries.
- Written in the same transaction as the change it records.
- `reason` is required when the actor is the ops agent, and for every adjustment, cancel, reversal and override by anyone.
- Never store secrets, tokens or full card/bank numbers in before/after. Mask them.
- Search by entity, id, actor, tool, date range and text, newest first, paged.

## Tests
- `T-audit-1` each write endpoint adds exactly one entry with actor, reason and before/after.
- `T-audit-2` reads add no entries.
- `T-audit-3` there is no way to edit or delete an entry (API returns 405, DB role has no UPDATE/DELETE).
- `T-audit-4` a write that fails rolls back its entry too.
- `T-audit-5` a token placed in a request never appears in an entry.
