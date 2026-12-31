---
name: lightsout-blueprint-ops-dashboard
description: Blueprint for building an internal operations tool (data import from CSV with mapping and dry runs, big filtered and sorted tables with saved views and export, approvals with rules and no self-approval, reports with as-of numbers, roles with row scopes, audit log). Read before planning or building any back-office app, admin panel, internal dashboard or approvals tool a team uses every day.
---

# Ops dashboard blueprint (internal tool)

You build the tool a team runs its day in: they bring their data in, find and fix rows in big tables,
approve what needs approving, and read the reports, from a plain-words description. Read this file,
then only the reference files for the modules that are on.

## Order of work
1. Turn the description into `app.config.json` with [app-to-config](references/app-to-config.md). Unknowns get safe defaults; write each assumption in the spec.
2. Build the core first: [audit](references/audit.md), then [roles and scopes](references/roles-scopes.md), then the record types the config names.
3. Then [data import](references/data-import.md) and [tables](references/tables.md), then [approvals](references/approvals.md), then [reports](references/reports.md).
4. Make the app start with one command on a clean computer, with seed data (a few thousand rows per record type, users for each role, approvals in every state) and a health route, so the harness can start it and run the checks.

## Rules for every module
- **One write = one transaction**: the change and its audit entry commit together or not at all. A bulk action is one transaction per row, with a summary of what passed and what didn't.
- **Scopes on the server.** Every query adds the caller's row scope (team, region, site) in one data layer. A row outside it answers 404 and is never counted in a total.
- **Big by default.** Tables, exports and reports stream and page on the server with keyset paging and indexes on every filter column. Nothing loads all rows into the browser.
- **The same number everywhere.** A total on the dashboard, in a table footer, in an export and in a report comes from the same query function for the same filters.
- **State machines are enforced on the server.** A move not in the module's table is refused with a plain message.
- **Idempotency**: imports, bulk actions and approval decisions accept an `Idempotency-Key`.
- **Money** in integer cents or a decimal type; **quantities** as decimals; **time** stored in UTC, shown in the team's time zone with the zone named.
- **No hard deletes** of approved or imported records. Archive or reverse instead.
- **Keys and connections** (a database to pull from, email, chat notices) live in a settings page for the owner, encrypted, shown only as the last 4, never in code or logs.

## Acceptance tests
Each reference file lists tests named `T-<module>-<n>`. Write them first, as real tests in the app's test runner, and keep the names in the test titles. Every module that is on needs all of its tests passing, plus:
- `T-core-1` with 100,000 rows seeded, the main table's first page with two filters answers in under 500 ms on the test machine.
- `T-core-2` a user scoped to one region never sees, counts or exports another region's rows, on any route.
- `T-core-3` a failed write leaves no partial rows and no audit entry.
- `T-core-4` the app starts with one command on a clean checkout, seeds demo data, and its health route answers 200.

## Use the code graph
Before you change a module, read the 4D context block: callers, blast radius and the tests that cover the files come from the code graph. The scoped data layer and the shared query functions are the most depended on: check their blast radius and run the tests it lists before each change. The owner watches the build on the dashboard (`node "${CLAUDE_PLUGIN_ROOT}/cli/lightsout-harness.js" dashboard`).
