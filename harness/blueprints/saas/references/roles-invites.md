# Roles, permissions and invites

## Entities
- `role`: from `app.config.json` (`owner`, `admin`, `member`, `viewer` and any custom ones). Each is a list of permission strings `resource.action` with `*` wildcards.
- `invite`: id, org_id, email, role, token_hash, invited_by, expires_at (7 days), status, accepted_by.

## Invite states
| from | to |
| --- | --- |
| pending | accepted, revoked, expired (time) |
| accepted / revoked / expired | none |

## Invariants
- One permission check function, used by every route, the API and background jobs. Owners pass every check in their org only.
- Nobody can give a role with more permissions than their own, or change their own role.
- An invite is single-use, bound to its email: accepting while signed in as another email is refused with a plain message.
- Accepting an invite and creating the membership happen in one transaction, and count against the plan's seat limit; over the limit the invite can't be sent.
- Re-inviting the same email while one is pending replaces the old token.
- Removing a member revokes their sessions' access to that org at once and reassigns nothing silently.

## Tests
- `T-role-1` a member calling an admin route gets 403 and changes nothing.
- `T-role-2` an admin can't make someone owner or raise their own role.
- `T-role-3` an invite accepted twice adds one membership.
- `T-role-4` an invite for a@x.com can't be accepted by b@x.com.
- `T-role-5` with 3 seats used of 3, sending an invite is refused with the plan limit named.
- `T-role-6` a removed member's next request to that org answers 404.
