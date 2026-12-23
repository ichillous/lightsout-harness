# Items, units and BOMs

## Entities
- `item`: sku (unique, upper-case), name, type (`raw`, `part`, `finished`, `service`), base_uom, tracking (`none`, `lot`, `serial`), active, reorder_point, lead_days, default_location, cost.
- `uom_conversion`: from_uom, to_uom, factor, optional sku (item-specific, like box of 100).
- `bom`: parent sku, revision, status, lines (component sku, qty per 1 parent, uom, scrap_pct).

## BOM states
`draft -> active -> obsolete`. One active revision per parent. Work orders copy the active revision when released.

## Invariants
- A SKU never changes once used on a document. Rename the name, not the SKU.
- Tracking can't change while stock exists.
- No BOM cycles (A uses B uses A), checked on every save.
- Quantities convert through the base unit; conversion factors are > 0.
- An item on an open document can be deactivated, not deleted.

## Tests
- `T-items-1` duplicate SKU (any case) is rejected.
- `T-items-2` changing tracking with stock on hand is rejected.
- `T-items-3` a BOM cycle of any depth is rejected.
- `T-items-4` activating a BOM revision makes the old one obsolete.
- `T-items-5` 3 boxes of 100 convert to 300 ea and back.
