# Audit log

Build this first. Every other module writes to it.

## Entity
`audit_entry`: id, at (UTC), actor (user id, `import:<id>`, `system`), role, action, record type, record id, before (JSON), after (JSON), reason, request_id, batch_id (bulk actions and imports), ip.

## Rules
- Append-only. No update or delete path, not even for the owner. Corrections are new entries.
- Written in the same transaction as the change it records.
- `reason` is required for overrides, reversals, scope changes, role changes and any change to an approved record.
- Never store passwords, keys or connection strings in before/after. Mask them.
- Every record page shows its own history. Auditors search all entries by record, actor, action, batch and date, newest first, paged, and export them.

## Tests
- `T-audit-1` each write route adds exactly one entry with actor, action and before/after.
- `T-audit-2` reads add no entries.
- `T-audit-3` there is no way to edit or delete an entry (API 405, DB role has no UPDATE or DELETE).
- `T-audit-4` a write that fails rolls back its entry too.
- `T-audit-5` an imported batch of 1,000 rows can be found by its batch id, row by row.
