# Sales orders and pick, pack, ship

## Entities
- `customer`: code, name, ship-to and bill-to addresses, terms, tax exempt.
- `sales_order`: so number, customer, po ref, due date, status, lines (line no, sku, qty, price, qty shipped).
- `pick_list`: so, lines (sku, qty, location, lot/serial suggested), status `open -> picked`.
- `shipment`: id, so, at, carrier, tracking, packages (weight, dims), lines (sku, qty, lot, serials), status `packed -> shipped`.

## SO states
| from | to |
| --- | --- |
| draft | open, cancelled |
| open | partial, shipped, cancelled (only if nothing shipped) |
| partial | shipped, closed (short-closed with a reason) |
| shipped | invoiced |

## Invariants
- Shipped qty per line <= ordered qty. No over-shipping.
- Pick suggests FIFO by lot (oldest first) from pickable locations; never from hold.
- Shipping issues stock (`ship` moves) and records lots and serials shipped, so a recall can find every customer.
- A shipment is immutable once shipped; mistakes are fixed with a return (RMA), not an edit.

## Tests
- `T-so-1` ship all open lines: stock goes down, status shipped, one shipment, one audit entry.
- `T-so-2` ship more than ordered is rejected.
- `T-so-3` ship with not enough stock is rejected and nothing changes.
- `T-so-4` partial ship leaves status partial and the rest open.
- `T-so-5` pick list suggests the oldest lot first.
- `T-so-6` a lot can be traced to every shipment and customer that got it.
