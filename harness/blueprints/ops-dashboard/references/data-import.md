# Data import

People bring their data from spreadsheets and other systems. Import never loses a row without saying which and why, and never stops the app.

## Entities
- `import_job`: id, record type, source (`csv`), file ref, uploaded_by, mapping (column -> field), mode (`create`, `update`, `upsert`), status, counts (read, valid, created, updated, skipped, failed), started_at, finished_at.
- `import_row_error`: job_id, row number, column, value (masked if it looks secret), message.

## Import job states
| from | to |
| --- | --- |
| uploaded | mapped (columns matched) |
| mapped | dry_run_done (a full check that writes nothing) |
| dry_run_done | applying, mapped (change the mapping) |
| applying | done, done_with_errors, failed |
| done / done_with_errors / failed | reverted (owner or manager, with reason, only rows nothing else changed since) |

## Rules
- Column matching is suggested by header names and sample values; the user confirms it. Saved mappings are offered next time for the same headers.
- Parsing handles UTF-8 with or without a BOM, commas or semicolons, quoted fields with line breaks, and dates and money in the team's locale; a value that doesn't parse is a row error, never a guess.
- The dry run checks every row against the field types, required fields, states and the dedupe key, and shows the first 100 errors with row numbers.
- Apply runs in batches of 500, one transaction per row, in a background job that yields between batches; the app keeps answering.
- Every imported row gets an audit entry with the job's batch id.

## Invariants
- A dry run writes nothing.
- The same file applied twice with upsert on the dedupe key creates nothing the second time.
- counts.read = valid + failed, and created + updated + skipped = valid.
- A failed row never stops the other rows.

## Tests
- `T-import-1` a dry run of 10,000 rows writes no records and no audit entries.
- `T-import-2` a file with a bad date on row 7 imports every other row and reports row 7 with the column.
- `T-import-3` applying the same file twice with upsert creates the rows once.
- `T-import-4` during a 100,000-row apply, the health route keeps answering in under 1 second.
- `T-import-5` a CSV with a BOM, semicolons and a quoted line break parses right.
- `T-import-6` reverting a job undoes its rows except the ones changed since, and lists those.
