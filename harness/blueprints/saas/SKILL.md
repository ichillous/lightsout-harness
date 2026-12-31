---
name: lightsout-blueprint-saas
description: Blueprint for building a multi-tenant SaaS app (organizations, users, sign-in, roles and permissions, invites, billing-ready plans and limits, audit log, admin console). Read before planning or building any product that many companies or teams sign up for and use apart from each other.
---

# SaaS blueprint (multi-tenant)

You build a product that many organizations use at once, each seeing only its own data, from a
plain-words description. The tenant wall, sign-in, roles and plans come first; the product's own
features sit on top of them. Read this file, then only the reference files for the modules that are on.

## Order of work
1. Turn the description into `app.config.json` with [app-to-config](references/app-to-config.md). Unknowns get safe defaults; write each assumption in the spec.
2. Build the core first: [audit](references/audit.md), then [tenancy](references/tenancy.md), then [auth](references/auth.md), then [roles and invites](references/roles-invites.md).
3. Then [plans and billing](references/billing.md) and the [admin console](references/admin.md).
4. Then the product's own features. Every one of them is tenant data: it gets `org_id`, goes through the tenant-scoped data layer, declares its permissions, and counts against plan limits where the config says so.
5. Make the app start with one command on a clean computer, with seed data (a demo org, one user per role) and a health route, so the harness can start it and run the checks.

## Rules for every module
- **The tenant wall.** Every row of tenant data has `org_id`. Every read and write goes through one data layer that adds the caller's current org; no route builds its own tenant filter. Where the database supports row-level security (Postgres), turn it on as a second wall.
- **Not found, not forbidden.** Another org's record answers 404, never 403, so ids leak nothing.
- **Unguessable ids** (UUIDv7 or ULID) in every URL and API. No sequential ids across tenants.
- **Permissions on the server**, checked on every route from the role table. Hiding a button is not security.
- **One write = one transaction**: the change and its audit entry commit together or not at all.
- **Idempotency**: writes accept an `Idempotency-Key`; webhooks are de-duplicated by event id.
- **Secrets**: passwords hashed (argon2id or scrypt), tokens and API keys stored only as hashes and shown once. Never log a token, password, key or full email body.
- **Email** goes through an adapter. With no keys it writes to a local outbox the developer can open; it sends for real only when keys are set.
- **Money** in integer cents with a currency code. **Time** stored in UTC, shown in the user's time zone.
- **No hard deletes** of orgs or users: soft-delete with a grace period, then a purge job that is audited.

## Acceptance tests
Each reference file lists tests named `T-<module>-<n>`. Write them first, as real tests in the app's test runner, and keep the names in the test titles. Every module that is on needs all of its tests passing, plus:
- `T-core-1` for every route that takes an id, a user of org A asking for org B's record gets 404 and changes nothing (one test that walks the route table, so new routes are covered).
- `T-core-2` every route declares a permission; a test lists the routes and fails on any without one.
- `T-core-3` a failed write leaves no partial rows and no audit entry.
- `T-core-4` the app starts with one command on a clean checkout, seeds the demo org, and its health route answers 200.

## Use the code graph
A SaaS grows into thousands of files, and the tenant wall must hold in all of them. Before you change a module, read the 4D context block: callers, blast radius and the tests that cover the files come from the code graph. Before adding a query, check that it goes through the tenant data layer's callers, not around them. The owner watches the build on the dashboard (`node "${CLAUDE_PLUGIN_ROOT}/cli/lightsout-harness.js" dashboard`).

## The owner's touch point
The admin console (`/admin`) is where the person who runs the product works: orgs, plans, support, and the settings page where they paste the billing and email keys. Claude never sees those keys. See [admin](references/admin.md).
