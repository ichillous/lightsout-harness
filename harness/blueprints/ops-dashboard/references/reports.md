# Reports and the dashboard

## Entities
- `report`: from the config: name, record type, filters, group by, measures (`count`, `sum(field)`, `avg(field)`), buckets, chart type.
- `report_run`: report, as_of, filters, requested_by, result (rows), duration_ms.
- `schedule` (optional): report, cron in the team's time zone, recipients (users of the app only), format.

## Schedule states
| from | to |
| --- | --- |
| active | paused (owner), failing (3 runs in a row failed) |
| paused / failing | active |

## Rules
- The dashboard's tiles are reports: each tile names its filters and as-of time, and clicking it opens the table with the same filters.
- Every report runs through the same scoped query functions as the tables, so its numbers match the table footer for the same filters.
- Each result shows "as of" with the time and zone; a long report runs as a job and caches by (report, filters, scope, as_of).
- Aging buckets are computed from dates in the team's time zone; bucket edges are inclusive at the low end.
- Export a report as CSV with its filters and as-of in the header rows.
- Scheduled reports go only to users of the app, through the email adapter, which writes to a local outbox until keys are set.

## Invariants
- The same report with the same filters, scope and as-of gives the same numbers every time.
- A report never counts rows outside the viewer's scope.
- Money sums are exact (integer cents or decimal), never floating point.

## Tests
- `T-report-1` "open claims by region" totals equal the table footer for the same filters.
- `T-report-2` a north-scoped user's report counts north only.
- `T-report-3` a claim opened 7 days ago is in 0-7; 8 days ago is in 8-30.
- `T-report-4` summing 0.10 three times shows 0.30 exactly.
- `T-report-5` a tile click opens the table with the tile's filters and the same count.
