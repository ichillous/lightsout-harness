// The ERP tools Claude uses to run the plant (11). Each tool maps to one adapter method.
// Write tools need a `reason`; the adapter writes it to the audit log with the change.
// Read tools never write anything.

const REASON = { type: 'string', minLength: 3, maxLength: 500, description: 'Why this change is made. Saved in the audit log.' };
const ID = { type: 'string', minLength: 1, maxLength: 64 };
const QTY = { type: 'number', exclusiveMinimum: 0 };
const DATE = { type: 'string', format: 'date' };

const obj = (properties, required = []) => ({ type: 'object', properties, required, additionalProperties: false });
const writeSchema = (properties, required = []) => obj({ ...properties, reason: REASON }, [...required, 'reason']);

export const WO_STATES = ['planned', 'released', 'in_progress', 'done', 'cancelled'];

export const TOOLS = [
  {
    name: 'list_items',
    title: 'List items',
    description: 'Find items (parts, materials, finished goods) by SKU or name.',
    write: false,
    inputSchema: obj({ query: { type: 'string', maxLength: 100 }, limit: { type: 'integer', minimum: 1, maximum: 200 } }),
    method: 'listItems'
  },
  {
    name: 'get_stock',
    title: 'Get stock',
    description: 'On-hand quantity for one item, by location and lot.',
    write: false,
    inputSchema: obj({ sku: ID, location: ID }, ['sku']),
    method: 'getStock'
  },
  {
    name: 'receive_po',
    title: 'Receive a purchase order',
    description: 'Receive lines of a purchase order into a location. Received quantity may not pass ordered plus tolerance.',
    write: true,
    inputSchema: writeSchema(
      {
        po: ID,
        lines: {
          type: 'array',
          minItems: 1,
          maxItems: 100,
          items: obj({ sku: ID, qty: QTY, location: ID, lot: ID, serials: { type: 'array', maxItems: 1000, items: ID } }, ['sku', 'qty'])
        }
      },
      ['po', 'lines']
    ),
    method: 'receivePo'
  },
  {
    name: 'create_work_order',
    title: 'Create a work order',
    description: 'Plan production of an item. Starts in the "planned" state.',
    write: true,
    inputSchema: writeSchema({ sku: ID, qty: QTY, due: DATE, release: { type: 'boolean' } }, ['sku', 'qty']),
    method: 'createWorkOrder'
  },
  {
    name: 'move_work_order',
    title: 'Move a work order',
    description: `Move a work order to its next state (${WO_STATES.join(' -> ')}). "done" reports good and scrap quantity and backflushes the BOM.`,
    write: true,
    annotations: { destructiveHint: true },
    inputSchema: writeSchema({ wo: ID, to: { type: 'string', enum: WO_STATES }, step: { type: 'integer', minimum: 1 }, qtyGood: { type: 'number', minimum: 0 }, qtyScrap: { type: 'number', minimum: 0 }, location: ID }, ['wo', 'to']),
    method: 'moveWorkOrder'
  },
  {
    name: 'create_sales_order',
    title: 'Create a sales order',
    description: 'Record a customer order.',
    write: true,
    inputSchema: writeSchema(
      {
        customer: ID,
        due: DATE,
        lines: { type: 'array', minItems: 1, maxItems: 200, items: obj({ sku: ID, qty: QTY, price: { type: 'number', minimum: 0 } }, ['sku', 'qty']) }
      },
      ['customer', 'lines']
    ),
    method: 'createSalesOrder'
  },
  {
    name: 'ship_order',
    title: 'Ship a sales order',
    description: 'Pick, pack and ship a sales order (all open lines when no lines are given). Stock never goes below zero.',
    write: true,
    annotations: { destructiveHint: true },
    inputSchema: writeSchema(
      {
        so: ID,
        lines: { type: 'array', minItems: 1, maxItems: 200, items: obj({ sku: ID, qty: QTY, location: ID, lot: ID }, ['sku', 'qty']) },
        carrier: { type: 'string', maxLength: 50 },
        tracking: { type: 'string', maxLength: 100 }
      },
      ['so']
    ),
    method: 'shipOrder'
  },
  {
    name: 'print_labels',
    title: 'Print labels',
    description: 'Make labels (ZPL or PDF) for an item, lot, location, work order or shipment, and send them to a printer.',
    write: true,
    inputSchema: writeSchema(
      {
        kind: { type: 'string', enum: ['item', 'lot', 'location', 'work_order', 'shipment'] },
        ref: ID,
        copies: { type: 'integer', minimum: 1, maximum: 500 },
        format: { type: 'string', enum: ['zpl', 'pdf'] },
        printer: ID
      },
      ['kind', 'ref']
    ),
    method: 'printLabels'
  },
  {
    name: 'whats_late',
    title: "What's late",
    description: 'Purchase orders, work orders and sales orders past due (or due within the horizon).',
    write: false,
    inputSchema: obj({ asOf: DATE, horizonDays: { type: 'integer', minimum: 0, maximum: 90 } }),
    method: 'whatsLate'
  },
  {
    name: 'search_audit',
    title: 'Search the audit log',
    description: 'Who changed what, when and why. Newest first.',
    write: false,
    inputSchema: obj({ entity: { type: 'string', maxLength: 40 }, id: ID, tool: { type: 'string', maxLength: 40 }, actor: { type: 'string', maxLength: 80 }, text: { type: 'string', maxLength: 100 }, since: DATE, limit: { type: 'integer', minimum: 1, maximum: 500 } }),
    method: 'searchAudit'
  },
  {
    name: 'connection_status',
    title: 'Connection status',
    description: 'Which outside hookups the owner has finished in the owner portal (carriers, email, accounting, label printers, EDI partners). Yes or no only: never keys, addresses or settings. A hookup that is not done is the owner\'s to make in the portal.',
    write: false,
    inputSchema: obj({}),
    method: 'connectionStatus'
  }
];

/** What tools/list returns for a tool. */
export function describeTool(t) {
  const annotations = t.write
    ? { title: t.title, readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false, ...(t.annotations || {}) }
    : { title: t.title, readOnlyHint: true, openWorldHint: false };
  return { name: t.name, title: t.title, description: t.write ? `${t.description} Needs a reason.` : t.description, inputSchema: t.inputSchema, annotations };
}
