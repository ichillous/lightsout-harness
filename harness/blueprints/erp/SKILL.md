---
name: lightsout-blueprint-erp
description: Blueprint for building a small-plant ERP (items and units, BOMs, purchasing, receiving, inventory with lots and serials, work orders and routing, sales, pick/pack/ship, labels, invoices, audit log) and the MCP ops server Claude uses to run it. Read before planning or building any ERP, MES or inventory app.
---

# ERP blueprint (small plant)

You build a working ERP for one plant from a plain-words description, then Claude operates it over MCP.
Read this file, then only the reference files for the modules that are on.

## Order of work
1. Turn the plant description into `erp.config.json` with [plant-to-config](references/plant-to-config.md). Unknowns get safe defaults; write each assumption in the plan.
2. Build the core first: [audit](references/audit.md), then [items, units and BOMs](references/items-units-boms.md), then [inventory](references/inventory.md).
3. Then the flows that are on: [purchasing and receiving](references/purchasing-receiving.md), [production](references/production.md), [sales and shipping](references/sales-shipping.md), [labels](references/labels.md), [invoices](references/invoices.md).
4. Expose a REST API, then point `ops/mcp/adapter.mjs` (the http adapter) at it. Keep the MCP tool names and schemas.
5. Build the [owner portal](references/portal.md) at `/portal`: the owner's only touch point (keys, printers, scanners, network, EDI partners, data import). Its tests are `T-portal-1` to `T-portal-7`.

## Rules for every module
- **One write = one transaction**: the change, its stock moves and its audit entry commit together or not at all.
- **Audit every write** with who, when, what (before/after), and a required reason for anything not done in the UI's normal flow. Reads never write.
- **State machines are enforced on the server.** A move not listed in the module's table is rejected with a plain message.
- **Quantities** are decimals stored in the item's base unit (no floats for money: integer cents or decimal type). Round only for display.
- **Idempotency**: writes accept an `Idempotency-Key`; a repeat returns the first result and writes nothing.
- **Dates** are stored in UTC; due dates are plant-local calendar dates.
- **No hard deletes** of posted documents. Cancel or reverse instead.
- Roles from the config decide who may call each write. The MCP actor is its own role (`ops-agent`).

## Acceptance tests
Each reference file lists tests named `T-<module>-<n>`. Write them first, as real tests in the app's test runner, and keep the names in the test titles. Every module that is on needs all of its tests passing, plus:
- `T-core-1` every write endpoint rejects a call with no reason when the caller is the ops agent.
- `T-core-2` a failed write leaves no partial rows and no audit entry.
- `T-core-3` the MCP smoke check passes (`node ops/mcp/smoke.mjs ops/mcp/server.mjs`).

## Use the code graph
An ERP grows into thousands of files. Before you change a module, read the 4D context block: callers, blast radius and the tests that cover the files come from the code graph (Neo4j when it is up, else `.lightsout/graph.json`). If the session note says "Neo4j: off", follow the `lightsout-neo4j` skill first. The owner watches the build on the dashboard (`node "${CLAUDE_PLUGIN_ROOT}/cli/lightsout-harness.js" dashboard`).

## The ops server (Claude runs it)
`ops/mcp/` holds a zero-dependency MCP server with 11 tools: `list_items`, `get_stock`, `receive_po`, `create_work_order`, `move_work_order`, `create_sales_order`, `ship_order`, `print_labels`, `whats_late`, `search_audit`, `connection_status` (yes/no per owner-portal hookup, never keys or settings). Write tools need `reason`. Its `README.md` lists the REST routes the http adapter calls. If the app's routes differ, change the adapter, not the tools.
