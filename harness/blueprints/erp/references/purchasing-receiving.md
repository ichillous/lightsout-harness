# Suppliers, purchase orders and receiving

## Entities
- `supplier`: code, name, contact, terms, lead_days, active.
- `purchase_order`: po number, supplier, status, order_date, expected_date, lines (line no, sku, qty ordered, uom, price, qty received).
- `receipt`: id, po, at, receiver, lines (po line, qty, location, lot, serials), packing slip ref.

## PO states
| from | to |
| --- | --- |
| draft | sent, cancelled |
| sent | partial, received, cancelled (only if nothing received) |
| partial | received, closed (short-closed with a reason) |
| received / closed / cancelled | none |

Status after a receipt is computed: every line received >= ordered -> `received`, else `partial`.

## Invariants
- Received qty per line <= ordered x (1 + overReceiptTolerancePct / 100).
- A receipt line names a lot for lot-tracked items and exactly qty distinct serials for serial items.
- Items in the config's `receiving.inspect` list go to `QA-HOLD`, not stock, until released.
- Receiving creates stock moves (`receipt`) and the audit entry in one transaction.
- Prices are fixed once the PO is sent; changes need a revision with a reason.

## Tests
- `T-po-1` receive 40 of 50: status partial, stock +40, one audit entry with the reason.
- `T-po-2` receive past ordered + tolerance is rejected and nothing changes.
- `T-po-3` lot-tracked line without a lot is rejected.
- `T-po-4` receiving a cancelled or received PO is rejected.
- `T-po-5` an inspect item lands in QA-HOLD.
- `T-po-6` the same receipt sent twice with one Idempotency-Key adds stock once.
- `T-po-7` a PO past expected_date and not received shows on whats_late.
