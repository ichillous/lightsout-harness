# Tenancy: organizations and memberships

## Entities
- `org`: id, name, slug (unique, lowercase), status, plan_code, created_at, deleted_at, purge_at.
- `membership`: org_id, user_id, role, status (`active`, `removed`), joined_at. Unique on (org_id, user_id).
- `session.current_org_id`: the org the user is working in. Every request resolves it before any data access.

## Org states
| from | to |
| --- | --- |
| active | past_due (billing), suspended (admin), deleted (owner, with reason) |
| past_due | active (paid), suspended (grace over) |
| suspended | active (admin, with reason) |
| deleted | active (restore within grace), purged (job after grace) |
| purged | none |

A suspended or past-due org can sign in and read; writes answer 402 or 423 with a plain message. A deleted org can't be opened except to restore it.

## Invariants
- Every org has at least one active owner. The last owner can't leave, be removed or be demoted.
- Every tenant table has `org_id NOT NULL`, indexed first in its keys, and every query is scoped through the tenant data layer.
- A user can switch only to orgs where their membership is active. Switching changes the session only.
- A slug is unique for all time among live orgs; a purged org's slug is free again only after purge.
- Creating an org makes the creator its owner in the same transaction.

## Tests
- `T-tenant-1` a user in two orgs sees only the current org's records on every list route.
- `T-tenant-2` removing the last owner is rejected and nothing changes.
- `T-tenant-3` a query helper called without an org context throws (no silent all-tenant reads).
- `T-tenant-4` a deleted org restores within grace with all data; after purge its data is gone and its audit entries are masked.
- `T-tenant-5` a suspended org can read but every write answers 423.
- `T-tenant-6` with row-level security on, a raw query run as the app role without the org setting returns no rows.
