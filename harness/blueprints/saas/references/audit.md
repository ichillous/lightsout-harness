# Audit log

Build this first. Every other module writes to it.

## Entity
`audit_entry`: id, at (UTC), org_id (null for platform actions), actor (user id, `api-key:<id>`, `system` or `admin:<id>`), impersonated_by (nullable), action, entity, entity_id, before (JSON), after (JSON), reason, request_id, ip, user_agent.

## Rules
- Append-only. No update or delete path, not even for platform admins. Corrections are new entries.
- Written in the same transaction as the change it records.
- `reason` is required for admin actions, impersonation, role changes, plan overrides and deletes.
- Never store passwords, tokens, API keys or card data in before/after. Mask them.
- Org owners and admins see their own org's entries (filter by actor, action, entity, date), newest first, paged. Platform admins see all.
- Purging an org keeps its audit entries for the retention the config sets, with personal fields masked.

## Tests
- `T-audit-1` each write route adds exactly one entry with actor, org, action and before/after.
- `T-audit-2` reads add no entries.
- `T-audit-3` there is no way to edit or delete an entry (API 405, DB role has no UPDATE or DELETE).
- `T-audit-4` a write that fails rolls back its entry too.
- `T-audit-5` a password, token or API key sent in a request never appears in an entry.
- `T-audit-6` an org admin can't read another org's entries.
