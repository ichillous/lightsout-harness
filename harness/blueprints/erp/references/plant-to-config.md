# Plant description to config

The owner describes the plant in plain words. You write `erp.config.json` at the repo root. The app reads it at start; nothing about the plant is hard-coded.

## Read the description for
| They say | You set |
| --- | --- |
| what they make, buy, sell | `modules` on/off, item types |
| "we cut bar stock", "sheets", "by the pound" | `units` and conversions |
| "heat lots", "traceability", "recalls", "serial numbers" | `inventory.tracking` |
| shelves, racks, bays, "the cage", QC area | `inventory.locations` |
| "we ship UPS", "Zebra printer", "4x6 labels", "GS1", "customer labels" | `labels` |
| "Net 30", sales tax, invoicing | `invoices` |
| who does what (office, receiving, floor, shipping) | `roles` |

Unknown? Pick the safe default below and write the assumption in the plan. Never stop to ask.

## Example
```json
{
  "plant": { "name": "Demo Machine Shop", "timezone": "America/New_York", "currency": "USD" },
  "modules": { "purchasing": true, "receiving": true, "production": true, "sales": true, "shipping": true, "labels": true, "invoices": true },
  "units": { "base": ["ea", "kg", "m", "l"], "conversions": [{ "from": "box", "to": "ea", "factor": 100, "sku": "SCREW-M5" }] },
  "inventory": {
    "allowNegative": false,
    "tracking": { "lot": ["AL*", "SS*"], "serial": ["PUMP-*"] },
    "locations": ["RECV", "RM-A1", "WIP", "FG-01", "SHIP", "QA-HOLD"],
    "costing": "average"
  },
  "receiving": { "overReceiptTolerancePct": 5, "inspect": ["SS*"] },
  "production": { "backflush": true, "routing": true },
  "labels": { "format": "zpl", "dpi": 203, "size": "4x6", "barcode": "code128", "gs1": false, "printers": ["receiving", "shipping"] },
  "invoices": { "terms": "NET30", "taxRatePct": 0, "numbering": "INV-{yyyy}-{seq}" },
  "roles": {
    "owner": ["*"],
    "office": ["items.*", "purchasing.*", "sales.*", "invoices.*"],
    "receiver": ["receiving.*", "labels.print"],
    "operator": ["production.move", "labels.print"],
    "shipper": ["shipping.*", "labels.print"],
    "ops-agent": ["*.read", "receiving.receive", "production.*", "sales.create", "shipping.ship", "labels.print"]
  }
}
```

## Safe defaults
Modules: items, inventory and audit are always on. `allowNegative: false`. Tolerance 0 %. Tracking none. Locations `RECV`, `STOCK`, `SHIP`. Labels ZPL 203 dpi 4x6 Code 128. Costing average. Terms NET30. The `ops-agent` role never gets invoices, item deletes or role changes.

## Tests
- `T-config-1` the app refuses to start on an invalid config and names the bad key.
- `T-config-2` a module that is off has no routes, menu entries or MCP writes.
- `T-config-3` unit conversions round-trip (box -> ea -> box) with no drift.
