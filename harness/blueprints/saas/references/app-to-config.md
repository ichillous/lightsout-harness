# Description to config

The owner describes the product in plain words. You write `app.config.json` at the repo root. The app reads it at start; plans, roles and limits are never hard-coded.

## Read the description for
| They say | You set |
| --- | --- |
| "companies", "teams", "workspaces", "clinics", "schools" sign up | `tenancy.noun` (shown in the UI), `tenancy.signup` |
| "free plan", "Pro", "per seat", "$29 a month", "trial" | `plans`, `billing.trialDays` |
| "up to 5 projects", "10 users", "1,000 messages a month" | `plans[].limits` |
| "admins", "managers", "read-only", "clients can see" | `roles` |
| "sign in with Google", "SSO", "two-factor" | `auth.providers`, `auth.mfa` |
| the thing they sell (projects, tickets, patients, courses) | `product.entities` |
| "we approve every signup", "invite only" | `tenancy.signup` = `approval` or `invite` |

Unknown? Pick the safe default below and write the assumption in the spec. Never stop to ask.

## Example
```json
{
  "product": { "name": "Acme Desk", "entities": ["ticket", "customer", "macro"], "timezone": "UTC", "currency": "USD" },
  "tenancy": { "noun": "workspace", "signup": "open", "slugs": true, "deleteGraceDays": 30 },
  "modules": { "billing": true, "admin": true, "apiKeys": true, "sso": false },
  "auth": { "providers": ["password", "magic-link"], "mfa": "optional", "sessionHours": 336, "idleHours": 72 },
  "roles": {
    "owner": ["*"],
    "admin": ["members.*", "settings.*", "billing.read", "ticket.*", "customer.*"],
    "member": ["ticket.*", "customer.read", "customer.write"],
    "viewer": ["*.read"]
  },
  "plans": [
    { "code": "free", "name": "Free", "priceCents": 0, "interval": "month", "limits": { "seats": 3, "ticket": 500 } },
    { "code": "pro", "name": "Pro", "priceCents": 2900, "interval": "month", "perSeat": true, "limits": { "seats": 50, "ticket": null }, "features": ["sso", "apiKeys"] }
  ],
  "billing": { "provider": "stripe", "trialDays": 14, "live": false }
}
```

## Safe defaults
Signup open, password plus magic link, MFA optional (required for owners and platform admins), roles owner/admin/member/viewer, one free plan with 3 seats, billing provider off (`live: false`), delete grace 30 days. A limit of `null` means unlimited.

## Tests
- `T-config-1` the app refuses to start on an invalid config and names the bad key.
- `T-config-2` a module that is off has no routes, menu entries or API writes.
- `T-config-3` a role in the config with an unknown permission string is rejected at start.
