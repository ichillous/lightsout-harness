# Claude-native plan: "You don't need an ERP vendor. You need Claude."

Goal: a plant owner describes the plant in plain words. Claude builds the ERP,
runs it, and fixes it. No vendor, no human gates. The only human touch is a
one-time hookup in the owner portal (keys, scanners, printers, EDI partners).

## What changes from v0.1

| Today (v0.1) | Claude-native (v0.2) |
| --- | --- |
| `run` shells out to `claude -p` | `run` drives Claude through the **Claude Agent SDK**: real subagents, in-process hooks, live cost and session tracking |
| Generic "build X" factory | **App blueprints as skills**: an ERP skill pack (items, BOMs, receiving, inventory, work orders, shipping, labels, invoices) that Claude reads before it builds |
| Claude builds the app, then leaves | Every app ships its own **MCP server**, so Claude also *operates* it: "receive PO 1042", "print labels for order 88", "what's late this week?" |
| Owner edits config files | **Owner portal**: the one page where the owner adds API keys, printers, scanners, EDI partners, and drops old Excel files or screenshots to import |
| npx tool only | npx tool **and** Claude Code plugin with `/lightsout build`, `/lightsout run`, `/lightsout ops` |

## Honest limits (pushback)

- Hardware and outside partners still need one human hookup: label printers,
  scanners, EDI trading-partner certification, bank and tax accounts.
- A plant can't go down. So every build keeps backups, an audit log, and a
  one-command rollback. No live cutover without a parallel run.
- Accounting and tax rules differ by state. Claude drafts; an accountant signs off
  on the chart of accounts once.

## Build order (days, not weeks)

1. Day 1-2: Agent SDK engine for `run` (same caps, same tests, same safety). Done: `run --engine sdk`.
2. Day 3: ERP blueprint skill pack + MCP ops-server template. Done: `run --blueprint erp`, `ops/mcp/` server, `mcp-smoke` check.
3. Day 4-5: Demo plant end to end: a 20-person machine shop, described in one
   paragraph, becomes a working ERP with Claude running it over MCP. Done:
   `demo machine-shop` (reference ERP in `examples/machine-shop/`, scripted day over
   stdio MCP, all blueprint acceptance tests). Not yet verified: a real
   `demo machine-shop --build` run with Claude (needs a paid Claude call).
4. Day 5+: Code graph in Neo4j (installed by default, synced on every edit, read by the hooks) and a
   live dashboard for the owner (map, hot spots, tests, build progress, lessons). Done: `graph up`,
   `dashboard`, the `lightsout-neo4j` skill. Not yet verified against a real Neo4j server (tests use a
   fake Query API). See [neo4j.md](neo4j.md).
   Grounding for an AI-only workflow: the file's real map before every edit, a check for made-up
   imports and calls after it, the done gate failing on open flags, and `graph bench`. Done. Measured
   against a fake Neo4j and synthetic repos; real hallucination rates not measured yet.
5. Day 6: Owner portal (keys, devices, data import). Done: `/portal` in the reference ERP and the `erp`
   blueprint (sign-in, Connections, Devices, Network, EDI partners, Import, Activity) and the MCP
   `connection_status` tool. Not verified live: UPS calls (adapter off unless `ERP_CARRIER_LIVE=1`), real
   print jobs to printers (only test labels), email, accounting and EDI exchange (settings are saved only),
   and reading screenshots (queued for Claude on the owner's computer).
6. Day 7: Polish, public demo video, README story.
