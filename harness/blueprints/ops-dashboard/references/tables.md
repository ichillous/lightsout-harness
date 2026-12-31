# Tables, saved views and export

## Entities
- `view`: id, owner user_id, record type, name, filters, sort, columns, shared (`private`, `team`), default.
- `export_job`: id, view or filters, requested_by, format (`csv`), status, rows, file ref, expires_at.

## Export job states
| from | to |
| --- | --- |
| queued | running |
| running | ready, failed |
| ready | expired (after 24 hours) |

## Rules
- Filters per field type: text (contains, is), enum (any of), number and money (range), date (range, relative like "last 7 days"), user (me, anyone, none), plus a full-text search box.
- Sorting on any indexed column, with a stable tie-break on id. Keyset paging; page size up to 200.
- The URL holds the filters, so a link opens the same view; saved views hold them by name.
- Bulk actions (change status, assign, archive) on a selection or on all rows matching the filters, after showing the count; run as a job with a per-row result.
- Inline edit only on fields the role can write, with the same validation and audit as the form.
- Export streams every matching row in scope to a CSV file with the visible columns, as a job for big results; numbers and dates exported raw, with a header row.

## Invariants
- The count shown, the bulk action's count and the export's row count are the same for the same filters.
- No filter or sort scans the whole table: each filterable column has an index, checked by a test on the query plan or a timing test.
- A shared view never shows rows outside the viewer's scope; it applies their scope, not the author's.

## Tests
- `T-table-1` with 100,000 rows, filtering by status and date range returns page 1 in under 500 ms.
- `T-table-2` paging forward through all results visits each row exactly once while rows are being added.
- `T-table-3` "change status on all 1,240 matching rows" changes exactly 1,240 and audits each.
- `T-table-4` an export of a filtered view has the same row count as the footer.
- `T-table-5` opening a teammate's shared view applies my scope.
- `T-table-6` a URL with filters opens the same results for another user with the same scope.
