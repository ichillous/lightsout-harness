# Invoices

## Entities
- `invoice`: number (from config pattern, no gaps), customer, so and shipment refs, date, due date (from terms), lines (sku, qty, price, tax), subtotal, tax, total, status, balance.
- `payment`: invoice, date, amount, method, ref. Card and bank numbers are never stored, only the last 4.

## States
`draft -> posted -> partially_paid -> paid`, and `posted -> void` (with a reason, only if no payment). A posted invoice is never edited; fix it with a credit note.

## Invariants
- Invoice only what shipped: invoiced qty per SO line <= shipped qty.
- Money is integer cents (or a fixed decimal type). Line totals round per line, then sum.
- total = subtotal + tax; balance = total - payments, never below 0.
- Invoice numbers are sequential with no gaps, even when a transaction rolls back (allocate on post).
- The `ops-agent` role can read invoices but not post, void or record payments.
- An accountant approves the chart of accounts and tax setup once; until then invoices export (CSV) instead of posting to a ledger.

## Tests
- `T-bill-1` invoicing a shipment copies its lines and prices; totals add up to the cent.
- `T-bill-2` invoicing more than shipped is rejected.
- `T-bill-3` a posted invoice can't be edited; void needs a reason and no payments.
- `T-bill-4` payments reduce balance; overpaying is rejected.
- `T-bill-5` the ops agent gets 403 on post, void and payment.
