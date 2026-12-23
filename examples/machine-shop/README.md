# Example Machine Shop: the reference ERP

What the `erp` blueprint aims for. A 20-person machine shop, described in one paragraph
([plant.md](plant.md)), becomes a working ERP that Claude runs over MCP.

## Try it

```bash
npm run demo     # start the ERP and its MCP ops server, run a scripted day in the plant, stop
npm start        # the ERP alone at http://127.0.0.1:3000 (dashboard at /, API at /api)
npm test         # every blueprint acceptance test (T-core-1 ... T-bill-5) plus the scripted day
```

No dependencies. Node 18.17+.

## What is here

| Path | What it is |
| --- | --- |
| `plant.md` | The owner's words: one paragraph. |
| `erp.config.json` | What the plant-to-config guide makes of it (below). |
| `app/` | The ERP: REST API for all 9 blueprint modules, rules enforced on the server, an audit entry on every write, a JSON-file store with atomic writes, and a small dashboard (hamburger menu on phones). |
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

- No sign-in yet. Anyone who can reach the app acts as the owner, so it listens on 127.0.0.1 only.
  Set `ERP_API_TOKEN` to require a token. Sign-in comes with the owner portal.
- Printers and UPS are not hooked up: labels are saved as ZPL or PDF to download, and shipments have
  no UPS tracking number. Those hookups are the owner portal's job.
- One JSON file is fine for a demo plant, not for years of data. A real build uses a database.
