# Approvals

## Entities
- `approval_request`: id, record type, record id, rule id, requested_by, snapshot (the fields the rule looks at, frozen at request time), status, current_step, due_at.
- `approval_step`: request_id, step number, role, decided_by, decision (`approve`, `reject`, `return`), note, decided_at.

## Request states
| from | to |
| --- | --- |
| draft | pending (submitted) |
| pending | approved (last step approves), rejected (any step rejects, note required), returned (a step sends it back, note required), canceled (requester) |
| returned | pending (resubmitted, new snapshot, steps start over) |
| approved / rejected / canceled | none |

## Invariants
- The rule is chosen from the config at submit time from the snapshot; editing the record after submit doesn't change the request. A material edit to the record cancels the open request and needs a new one.
- Nobody approves their own request, and one person can't decide two steps of the same request.
- Steps run in order; a step is decided by a user holding its role, in scope for the record.
- An approved record's approved fields are locked; changing them needs a reason and a new approval.
- Overdue requests (past `slaHours`) show on the dashboard and notify the step's role once a day.
- Deciding is idempotent: the same decision sent twice records one step.

## Tests
- `T-appr-1` a requester can't approve their own request, even as a manager.
- `T-appr-2` a $600 claim with a rule "over $500: lead then manager" needs both, in order.
- `T-appr-3` raising the amount after submit cancels the open request.
- `T-appr-4` reject without a note is refused.
- `T-appr-5` an approved record's amount can't be changed without a reason and a new approval.
- `T-appr-6` a request past its SLA shows as overdue.
