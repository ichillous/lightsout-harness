# Work orders and routing

## Entities
- `routing`: sku, steps (step no, work center, description, setup min, run min per unit).
- `work_order`: wo number, sku, qty, due date, status, bom revision (copied on release), current step, qty good, qty scrap, location for output.
- `wo_step_log`: wo, step, at, operator, qty good, qty scrap, minutes, note.

## WO states
| from | to |
| --- | --- |
| planned | released, cancelled |
| released | in_progress, planned, cancelled |
| in_progress | in_progress (next step), released (pause), done |
| done / cancelled | none |

## Invariants
- Release copies the active BOM and routing; later BOM edits don't change a released WO.
- Steps move forward one at a time; a step can't be skipped unless the routing marks it optional.
- On done: components are issued (backflush: BOM qty x (good + scrap)) and good qty is added to the output location, in one transaction.
- Backflush never drives stock negative (unless allowed); the move is rejected and the WO stays in_progress.
- Good + scrap on done must be > 0; scrap needs a reason.

## Tests
- `T-wo-1` the full path planned -> released -> in_progress -> done adds finished stock and issues components.
- `T-wo-2` done -> anything is rejected; cancelled -> anything is rejected.
- `T-wo-3` backflush short of a component rejects the move and changes nothing.
- `T-wo-4` editing the BOM after release does not change that WO's components.
- `T-wo-5` a WO past due and not done shows on whats_late.
