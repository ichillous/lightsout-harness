# Description to config

The owner describes the team's work in plain words. You write `app.config.json` at the repo root. The app reads it at start; record types, approval rules and roles are never hard-coded.

## Read the description for
| They say | You set |
| --- | --- |
| the things they track (claims, shipments, tickets, invoices, patients) | `records` with their fields and types |
| "we keep it in Excel", "export from QuickBooks", "a CSV every Monday" | `import.sources`, `import.schedule` |
| "managers approve over $500", "two sign-offs", "finance has the last word" | `approvals.rules` |
| "by region", "each site sees its own", "only my team" | `scopes` |
| "weekly numbers", "aging", "by status", "send the boss a summary" | `reports` |
| who does what (agent, lead, manager, finance, auditor) | `roles` |

Unknown? Pick the safe default below and write the assumption in the spec. Never stop to ask.

## Example
```json
{
  "product": { "name": "Claims Desk", "timezone": "America/Chicago", "currency": "USD" },
  "modules": { "import": true, "approvals": true, "reports": true },
  "records": {
    "claim": {
      "key": "claim_no",
      "fields": { "claim_no": "text", "customer": "text", "region": "enum:north,south,west", "amount": "money", "status": "enum:new,in_review,approved,rejected,paid", "opened_on": "date", "owner": "user" },
      "states": { "new": ["in_review"], "in_review": ["approved", "rejected"], "approved": ["paid"] }
    }
  },
  "scopes": { "field": "region", "byRole": { "agent": "own-region", "lead": "own-region", "manager": "all", "auditor": "all" } },
  "import": { "sources": ["csv"], "maxRows": 200000, "dedupeOn": "claim_no" },
  "approvals": { "rules": [{ "record": "claim", "when": "amount > 50000", "steps": ["lead", "manager"] }, { "record": "claim", "when": "amount <= 50000", "steps": ["lead"] }], "slaHours": 48 },
  "reports": [{ "name": "Open claims by region", "group": ["region", "status"], "measure": "sum(amount)" }, { "name": "Aging", "buckets": "opened_on:0-7,8-30,31-90,90+" }],
  "roles": {
    "owner": ["*"],
    "manager": ["claim.*", "approvals.decide", "reports.*", "import.*"],
    "lead": ["claim.*", "approvals.decide", "reports.read"],
    "agent": ["claim.read", "claim.write", "approvals.request"],
    "auditor": ["*.read", "audit.read"]
  }
}
```

## Safe defaults
Import from CSV only, dedupe on the record's key, approvals off unless they named one, everyone sees everything in a team of one scope, reports: counts by status and a 0-7, 8-30, 31-90, 90+ aging table, roles owner/manager/member/viewer.

## Tests
- `T-config-1` the app refuses to start on an invalid config and names the bad key.
- `T-config-2` a module that is off has no routes, menu entries or API writes.
- `T-config-3` a record type in the config gets its table, filters, form and API without code changes.
