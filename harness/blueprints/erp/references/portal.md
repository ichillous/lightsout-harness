# Owner portal

The plant owner's one touch point. Claude builds and runs everything else; the owner only hooks the ERP up
to the outside world here, once. Reference: `examples/machine-shop/app/portal.mjs`.

## Sign-in
- One owner account. The password is set from a terminal on the plant's computer (`npm run owner-password`),
  never from the web. Hash with scrypt (node:crypto, random salt, constant-time compare), 12+ characters.
- Session: random 256-bit id, cookie `HttpOnly; SameSite=Strict; Path=/portal`, plus `Secure` over https.
  Idle timeout and a hard limit. A new password ends every session.
- CSRF token on every form, plus a same-origin check. Sign-in rate limit: 5 wrong passwords in 15 minutes
  pauses sign-in for that address. Strict CSP with a nonce, `frame-ancestors 'none'`.

## Sections
| Section | What the owner does |
| --- | --- |
| Connections | API keys for carriers (UPS, FedEx), email (SMTP) and accounting. Encrypted at rest (AES-256-GCM; key from `ERP_PORTAL_KEY` or a generated key file, 0600). Shown back only as the last 4. |
| Devices | Label printers by IP and port (9100). "Print a test label": if no printer answers, write the label to a file and say where. Scanner test: a keyboard-wedge input that shows what was read and what it matches. Reads only. |
| Network | The app's address and port, the machine's LAN addresses, and a check that starts the MCP ops server against the app and calls `connection_status`. |
| EDI partners | Partner ID, qualifier, transport. "Needs certification" until the owner marks a test the partner confirmed. |
| Import | CSV upload, preview, column mapping to items, stock (sets counts) or customers, a dry run against a copy (changes nothing), then apply. Screenshots are saved and queued for Claude to read on the owner's machine. |
| Activity | The portal's audit log, read only. |

## Rules
- Every portal change gets an audit entry with no secret values. Imported rows also get ERP audit entries.
- Imports never stop the app: one transaction per row, yield to the server between batches.
- The REST API and the MCP server never see portal settings. `GET /connections/status` (MCP `connection_status`)
  returns yes/no per hookup and counts only.
- Carrier calls sit behind an adapter that is off unless the keys are saved AND live mode is on
  (`ERP_CARRIER_LIVE=1`). Mark it not verified until it has run against the carrier's test service.
  Without it, shipping keeps saving label files and the ship result says the carrier is configured.
- Keep `data/` (portal.json, the key file, uploads) out of git.

## Acceptance tests
- `T-portal-1` wrong password is refused; the 6th try in 15 minutes is refused even with the right one.
- `T-portal-2` a form post without the CSRF token, or from another origin, changes nothing (403).
- `T-portal-3` a saved key never appears in a page, a file, a log, either audit log or MCP output.
- `T-portal-4` a test print with no printer writes a label file; with a printer, the printer gets the ZPL.
- `T-portal-5` an import dry run changes nothing; apply imports while the app keeps answering requests.
- `T-portal-6` `connection_status` shows yes/no per hookup and no settings.
- `T-portal-7` the phone view has a menu button; every field has a label; keyboard focus is visible.
