# Roles and row scopes

## Entities
- `user`: id, email (unique, case-insensitive), name, status, scope values (for example region `north`), sign-in through password or the company's SSO.
- `role`: from the config: permission strings `resource.action` with `*` wildcards.
- `scope_rule`: role -> `own-<field>`, `own-records` (owner = me) or `all`.

## User states
| from | to |
| --- | --- |
| invited | active (accepted) |
| active | disabled (owner or manager, with reason) |
| disabled | active (with reason) |

## Invariants
- One permission check and one scope filter, used by every route, export, report, import and background job.
- A row outside the caller's scope answers 404 and never counts in totals, facets or "showing 1-50 of N".
- Nobody can give a role or scope wider than their own, or change their own.
- Disabling a user ends their sessions at once and keeps everything they did.
- Sign-in: rate limits, hashed single-use tokens, sessions revoked on password change, CSRF on every form. SSO, when on, maps the company's groups to roles from the config only.

## Tests
- `T-scope-1` an agent in north asking for a south record by id gets 404.
- `T-scope-2` the north agent's table footer, facets and export count north rows only.
- `T-scope-3` a lead can't give anyone manager or widen their own scope.
- `T-scope-4` a disabled user's next request is refused.
- `T-scope-5` a route with no declared permission fails a test that walks the route table.
