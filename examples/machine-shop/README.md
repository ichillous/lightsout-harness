# Example Machine Shop: the reference ERP

What the `erp` blueprint aims for. A 20-person machine shop, described in one paragraph
([plant.md](plant.md)), becomes a working ERP that Claude runs over MCP.

## Try it

```bash
npm run demo     # start the ERP and its MCP ops server, run a scripted day in the plant, stop
npm start        # the ERP alone at http://127.0.0.1:3000 (dashboard at /, API at /api, owner portal at /portal)
npm run owner-password   # set the owner portal password (asked twice, never shown)
npm test         # every blueprint acceptance test (T-core-1 ... T-bill-5) plus the scripted day
```

No dependencies. Node 18.17+.

## What is here

| Path | What it is |
| --- | --- |
| `plant.md` | The owner's words: one paragraph. |
| `erp.config.json` | What the plant-to-config guide makes of it (below). |
| `app/` | The ERP: REST API for all 9 blueprint modules, rules enforced on the server, an audit entry on every write, a JSON-file store with atomic writes, and a small dashboard (hamburger menu on phones). |
| `app/portal*.mjs`, `app/vault.mjs`, `app/importer.mjs`, `app/carriers.mjs` | The owner portal at `/portal`: sign-in, API keys (encrypted), printers and scanners, network and MCP check, EDI partners, CSV and screenshot import, activity log. |
| `ops/mcp/` | The blueprint's MCP ops server, unchanged. Its http adapter calls `app/`. |
| `.mcp.json` | Registers that server in Claude Code as `lightsout-ops`. |
| `demo/` | The scripted day and the code that starts and stops everything. |

## From plant.md to erp.config.json

| The owner said | The config says |
| --- | --- |
| "CNC mill, manual lathe, saw, deburr, inspection" | `production.workCenters`: SAW, MILL, LATHE, DEBURR, INSPECT |
| "12-foot bars, cut by the inch", "box of 100" | base units `in` and `ea`; `bar` = 144 in, `ft` = 12 in, `box` = 100 ea (screws) |
| "every bar has a heat lot", "trace back to the bar" | lot tracking for `AL*`, `STL*` and `AERO-*` |
| "QA hold shelf until the mill cert is checked" | `QA-HOLD` location; `receiving.inspect` for `AL*` and `STL*` |
| "customer POs", "work orders", "invoices" | every module on |
| "Net 30, no sales tax" | `NET30`, `taxRatePct: 0` |
| "UPS", "4x6 labels on Zebra printers at receiving and shipping" | carrier UPS; ZPL, 4x6, two printers |
| "the office", "two people receive and ship", "machinists" | roles office, receiver, operator, plus quality and the ops agent |

Not said, so the safe default: 0 % over-receipt tolerance, no negative stock, 203 dpi, average costing.

## Limits, honestly

- The REST API has no user sign-in: anyone who can reach it acts as the owner, so it listens on 127.0.0.1
  only. Set `ERP_API_TOKEN` to require a token. The owner portal (`/portal`) has its own sign-in.
- UPS: with keys saved in the portal, shipping says a real carrier is configured, but live calls stay off
  unless `ERP_CARRIER_LIVE=1`, and the UPS adapter has **not been verified against the live UPS API**.
  Labels are still saved as ZPL or PDF to download. FedEx keys can be saved; there is no FedEx adapter yet.
- Printers: the portal sends test labels to a printer's IP (port 9100); sending real print jobs to them is
  not wired yet. Email and accounting keys are saved for later use; nothing sends email or posts to
  accounting yet. EDI partners are recorded; EDI documents are not exchanged yet.
- Screenshots are queued for Claude to read on the owner's computer; the app itself does not read them.
- One JSON file is fine for a demo plant, not for years of data. A real build uses a database.
