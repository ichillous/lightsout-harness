// A scripted day in the plant, done the way Claude does it: only through the MCP ops tools.
// Each step is one tool call and one plain-English line. A step that should be refused checks
// that it was refused and that nothing changed.

const addDays = (d, n) => new Date(Date.parse(`${d}T00:00:00Z`) + n * 86400000).toISOString().slice(0, 10);
const list = (xs) => (xs.length <= 1 ? xs.join('') : `${xs.slice(0, -1).join(', ')} and ${xs[xs.length - 1]}`);
const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;

/**
 * Run the day. call(tool, args) -> { ok, data, text } (an MCP tools/call).
 * log(line) prints. today is the plant's date (YYYY-MM-DD); by default the app's own.
 * Resolves { steps, changes }; rejects with a plain message when a step goes wrong.
 */
export async function runDay({ call, log = console.log, today: day } = {}) {
  let steps = 0;
  const say = (time, line) => log(`${time}  ${line}`);
  const must = async (tool, args, what) => {
    steps++;
    const r = await call(tool, args);
    if (!r.ok) throw new Error(`${what} failed: ${r.text}`);
    return r.data;
  };

  // 1. Morning: what's late?
  const late = await must('whats_late', {}, "Checking what's late");
  const today = day || late.asOf;
  const lateRows = late.rows.filter((r) => r.late);
  const dueToday = late.rows.filter((r) => !r.late);
  say('07:00', `What's late? ${lateRows.length ? `${plural(lateRows.length, 'thing')}: ${list(lateRows.map((r) => `${r.id} (${r.who}, ${plural(r.daysLate, 'day')})`))}.` : 'Nothing.'}${dueToday.length ? ` Due today: ${list(dueToday.map((r) => r.id))}.` : ''}`);

  // 2. The steel truck shows up: receive the late PO, with the heat lots off the mill certs.
  const rcv = await must('receive_po', { po: 'PO-1001', lines: [{ sku: 'AL6061-BAR-1.0', qty: 10, lot: 'H-25001' }, { sku: 'STL4140-BAR-1.5', qty: 6, lot: 'H-25002' }], reason: 'Truck from Example Metals arrived; counted 10 aluminum and 6 steel bars' }, 'Receiving PO-1001');
  say('07:30', `Received PO-1001: ${list(rcv.lines.map((l) => `${l.qty} ${l.uom} ${l.sku} (${l.stockQty} ${l.stockUom}, lot ${l.lot})`))}. ${rcv.lines.every((l) => l.hold) ? 'All of it went to QA-HOLD until the mill certs are checked. ' : ''}PO-1001 is now ${rcv.status}.`);

  for (const lot of ['H-25001', 'H-25002']) await must('print_labels', { kind: 'lot', ref: lot, copies: 2, reason: 'Tag the new bars on the hold shelf' }, `Printing lot labels for ${lot}`);
  say('07:35', 'Printed 2 lot labels each for H-25001 and H-25002 (ZPL, saved for the receiving printer).');

  // 3. A double receipt is refused, and nothing changes.
  steps++;
  const before = await call('get_stock', { sku: 'AL6061-BAR-1.0' });
  const again = await call('receive_po', { po: 'PO-1001', lines: [{ sku: 'AL6061-BAR-1.0', qty: 1, lot: 'H-25001' }], reason: 'Driver says one more bar was on the truck' });
  const after = await call('get_stock', { sku: 'AL6061-BAR-1.0' });
  if (again.ok || after.data.onHand !== before.data.onHand) throw new Error('Receiving a closed PO should be refused and change nothing.');
  say('07:40', `Tried to receive PO-1001 again: refused (${again.text.replace(/^The app said \d+: /, '').replace(/\.$/, '')}). Nothing changed.`);

  // 4. A customer PO comes in: take the order, then make the parts.
  const so = await must('create_sales_order', { customer: 'AEROCO', due: addDays(today, 14), lines: [{ sku: 'AERO-PIN-200', qty: 25, price: 18.75 }], reason: 'Customer PO AC-7781 from Example Aerospace' }, 'Taking the order');
  say('08:15', `New order ${so.so} from ${so.customerName}: 25 AERO-PIN-200 at $18.75, due ${so.due}.`);

  const wo = await must('create_work_order', { sku: 'AERO-PIN-200', qty: 25, due: addDays(today, 10), release: true, reason: `Make the pins for ${so.so}` }, 'Creating the work order');
  say('08:20', `Work order ${wo.wo} for 25 AERO-PIN-200 is ${wo.status}: BOM rev ${wo.bomRev}, steps ${wo.routing.map((s) => `${s.step} ${s.workCenter}`).join(', ')}.`);

  const t = { 10: '08:30', 20: '10:00', 30: '13:00' };
  for (const step of wo.routing.map((s) => s.step)) {
    const m = await must('move_work_order', { wo: wo.wo, to: 'in_progress', step, reason: `Operator started step ${step}` }, `Moving ${wo.wo} to step ${step}`);
    say(t[step] || '12:00', `${wo.wo} is at step ${m.step} (${m.routing.find((s) => s.step === m.step).workCenter}).`);
  }
  const done = await must('move_work_order', { wo: wo.wo, to: 'done', qtyGood: 25, qtyScrap: 0, reason: 'All 25 passed final inspection' }, `Finishing ${wo.wo}`);
  const used = done.consumed.map((c) => `${c.qty} ${c.uom} of ${c.sku} lot ${c.lot}`);
  say('14:00', `${wo.wo} done: 25 good, lot ${done.lot} in ${done.output}. Used ${list(used)} (the new bar on QA hold was not touched).`);

  // 5. Ship three orders by UPS and print the shipping labels.
  const shipped = [];
  for (const [id, why] of [['SO-5002', 'Late order: ship the 12 shafts in stock today'], ['SO-5001', 'Due today'], [so.so, 'Parts are done and inspected; customer takes early delivery']]) {
    const sh = await must('ship_order', { so: id, carrier: 'UPS', reason: why }, `Shipping ${id}`);
    await must('print_labels', { kind: 'shipment', ref: sh.shipment, reason: `Box label for ${sh.shipment}` }, `Printing the label for ${sh.shipment}`);
    shipped.push(sh);
    say(id === so.so ? '15:10' : id === 'SO-5001' ? '15:00' : '14:30', `Shipped ${id} to ${sh.customerName} on ${sh.shipment}: ${list(sh.lines.map((l) => `${l.qty} ${l.sku}${l.lot ? ` lot ${l.lot}` : ''}`))}. Label printed.`);
  }
  if (shipped[0].note) say('15:15', `Note: ${shipped[0].note}`);

  // 6. Start the late bracket job.
  const started = await must('move_work_order', { wo: 'WO-3001', to: 'in_progress', reason: 'Late job: start it on the saw now that the mill is free' }, 'Starting WO-3001');
  say('16:00', `Started the late job WO-3001 (50 AERO-BRKT-100) at step ${started.step}.`);

  // 7. End of day: what's still late, what's on hold, and what changed.
  const late2 = await must('whats_late', {}, "Checking what's late again");
  const still = late2.rows.filter((r) => r.late);
  say('16:30', `What's late now? ${still.length ? `${list(still.map((r) => `${r.id} (${r.status}, ${plural(r.daysLate, 'day')})`))}.` : 'Nothing.'}`);

  const al = await must('get_stock', { sku: 'AL6061-BAR-1.0' }, 'Checking aluminum stock');
  say('16:45', `Aluminum bar: ${al.available} ${al.uom} ready to use, ${al.onHold} ${al.uom} on QA hold.`);

  const audit = await must('search_audit', { actor: 'mcp:ops', limit: 500 }, 'Reading the audit log');
  say('17:00', `Claude made ${audit.count} changes today. Each one is in the audit log with its reason, for example: "${audit.entries[audit.entries.length - 1].reason}".`);
  return { steps, changes: audit.count, shipments: shipped.map((s) => s.shipment), workOrder: wo.wo, salesOrder: so.so };
}
