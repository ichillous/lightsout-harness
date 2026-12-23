# Inventory by location, lot and serial

## Entities
- `location`: code, name, type (`receiving`, `storage`, `wip`, `finished`, `shipping`, `hold`), pickable.
- `stock`: sku, location, lot (nullable), serial (nullable), qty. Unique on (sku, location, lot, serial).
- `stock_move`: id, at, sku, qty, from_location, to_location, lot, serial, reason_code (`receipt`, `issue`, `production`, `ship`, `transfer`, `adjust`, `count`), document ref, actor.

On-hand is the sum of `stock` rows. `stock` changes only through moves, so the move history rebuilds on-hand exactly.

## Invariants
- On-hand is never negative unless `allowNegative` is on; then only in non-hold locations, and it shows on whats_late as a problem.
- A serial-tracked item has qty 1 per serial, and a serial is in one location at a time.
- Lot- and serial-tracked moves always name the lot or serial.
- Nothing ships or is consumed from a `hold` location.
- Adjustments and counts need a reason and are audited.

## Tests
- `T-inv-1` a move that would make on-hand negative is rejected (allowNegative off).
- `T-inv-2` summing all moves equals current stock for every row.
- `T-inv-3` the same serial can't be received twice or be in two places.
- `T-inv-4` stock in QA-HOLD can't be picked.
- `T-inv-5` a transfer moves qty, lot and serial together and keeps the total.
- `T-inv-6` two concurrent issues of the last unit: one wins, one is rejected (row lock or check constraint).
