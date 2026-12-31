# Plant ops MCP server

Lets Claude run the ERP: "receive PO 1042", "print labels for order 88", "what's late this week?".
No dependencies. Node 18.17+. MCP protocol 2025-06-18 over stdio.

| File | What it is |
| --- | --- |
| `server.mjs` | The MCP server (initialize, ping, tools/list, tools/call). |
| `tools.mjs` | The 11 ERP tools and their JSON Schemas. |
| `adapter.mjs` | Connects tools to the app. `http` calls the app's REST API; `memory` is a demo plant for tests. |
| `schema.mjs` | Checks tool input against its schema at call time. |
| `smoke.mjs` | Starts the server, lists the tools, stops. The factory runs this as a check. |

## Run it

```bash
OPS_API_URL=http://localhost:3000/api node ops/mcp/server.mjs   # the real app
OPS_ADAPTER=memory node ops/mcp/server.mjs                       # demo plant
node ops/mcp/smoke.mjs ops/mcp/server.mjs                        # smoke check
```

`OPS_API_TOKEN` (optional) is sent as `Authorization: Bearer ...`. It is never logged or returned.

## Rules

- Reads (`list_items`, `get_stock`, `whats_late`, `search_audit`, `connection_status`) never write.
- `connection_status` returns yes/no per hookup from the owner portal. The server never sees keys, addresses or portal settings.
- Writes need a `reason`. The app saves it in the audit log in the same transaction as the change.
  The HTTP adapter sends it in the body and in `X-Audit-Reason`, plus `X-Audit-Actor` and an `Idempotency-Key`.
- Bad input, business-rule errors and app errors come back as tool errors (`isError: true`) so Claude can fix
  the input and try again. An unknown tool is a JSON-RPC error (-32602). The server never crashes on bad input.

## REST API the http adapter expects

| Tool | Call |
| --- | --- |
| `list_items` | `GET /items?query&limit` |
| `get_stock` | `GET /stock?sku&location` |
| `receive_po` | `POST /purchase-orders/{po}/receipts` |
| `create_work_order` | `POST /work-orders` |
| `move_work_order` | `POST /work-orders/{wo}/moves` |
| `create_sales_order` | `POST /sales-orders` |
| `ship_order` | `POST /sales-orders/{so}/shipments` |
| `print_labels` | `POST /labels/print` |
| `whats_late` | `GET /reports/late?asOf&horizonDays` |
| `search_audit` | `GET /audit?entity&id&tool&actor&text&since&limit` |
| `connection_status` | `GET /connections/status` (yes/no only) |

Errors: any non-2xx status with `{ "error": "plain words" }`. Change the routes in `adapter.mjs` if your app
uses others, but keep the tool names and schemas.

## Use it from Claude Code

`node .lightsout/bin/lightsout.mjs init` adds it to `.mcp.json` when this folder exists (in a repo that hasn't
been set up yet, run `npx -y github:ichillous/lightsout-harness init` instead):

```json
{ "mcpServers": { "lightsout-ops": { "type": "stdio", "command": "node", "args": ["ops/mcp/server.mjs"] } } }
```
