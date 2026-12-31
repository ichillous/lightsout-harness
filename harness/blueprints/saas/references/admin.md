# Admin console (the owner's touch point)

The person who runs the product works here, at `/admin`. Platform admins are separate from org roles: being owner of an org gives no admin rights.

## Entities
- `platform_admin`: user_id, granted_by, granted_at. Granted from a terminal command on the server, never from the web.
- `impersonation`: id, admin_id, user_id, org_id, reason, started_at, ends_at (30 min max), ended_at.
- `feature_flag`: key, default, overrides per org.
- `setting`: provider keys (billing, email, SSO), encrypted at rest (AES-256-GCM, key from the environment), shown back only as the last 4.

## Impersonation states
| from | to |
| --- | --- |
| active | ended (admin, or time) |
| ended | none |

## Sections
Orgs (search, detail, members, plan, status), users (search, sessions, disable), plans (comp or override with reason), impersonate, feature flags, settings (keys), health (jobs, queues, email outbox, webhook failures), audit search.

## Invariants
- Admin routes need a platform admin with MFA, on their own permission set, and are audited with a reason.
- While impersonating, a banner shows on every page; the session can't change passwords, MFA, email, API keys, billing owner, or delete anything.
- Impersonation ends by itself at `ends_at`; every action in it carries `impersonated_by` in the audit log.
- Saved keys never appear in a page, a log, an API response or an audit entry.

## Tests
- `T-admin-1` an org owner without platform admin gets 404 on every `/admin` route.
- `T-admin-2` impersonation without a reason is refused; with one, every action is audited with impersonated_by.
- `T-admin-3` while impersonating, changing the user's password is refused.
- `T-admin-4` impersonation ends by itself after 30 minutes.
- `T-admin-5` a saved key shows only its last 4 everywhere.
- `T-admin-6` suspending an org from admin needs a reason and blocks its writes at once.
