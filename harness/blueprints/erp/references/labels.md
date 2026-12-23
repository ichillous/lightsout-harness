# Labels

## Entities
- `label_template`: name, kind (`item`, `lot`, `location`, `work_order`, `shipment`, `pallet`), format (`zpl` or `pdf`), size, dpi, fields.
- `printer`: name, kind (`zpl` over TCP 9100 or `pdf` to a print queue), address, location. Addresses come from config or env, never from a label request.
- `label_job`: id, kind, ref, copies, format, printer, status (`queued -> sent -> printed | failed`), at, actor.

## Output
- **ZPL**: one `^XA ... ^XZ` block per label. Use `^CI28` (UTF-8), `^PW`/`^LL` from size x dpi (4x6 at 203 dpi = 812 x 1218 dots), `^PQ` for copies. Strip `^` and `~` from data.
- **PDF**: one page per label at the label size, vector barcodes, embedded font.
- Barcodes: **Code 128** for SKUs, lots, locations and orders (default). **GS1-128** with AIs when the config says `gs1`: (01) GTIN, (10) lot, (21) serial, (17) expiry YYMMDD, (00) SSCC for pallets. **QR** or **DataMatrix** for long data or small parts.
- The human-readable text under a barcode matches its data exactly.

## Invariants
- A label is printed only for a record that exists (item, lot in stock, location, WO, shipment).
- Reprints are new jobs with a reason; the job log shows every copy.

## Tests
- `T-label-1` an item label's ZPL starts with ^XA, ends with ^XZ and contains the SKU in a ^BC barcode.
- `T-label-2` data with ^ or ~ can't inject ZPL commands.
- `T-label-3` GS1-128 output puts (01), (10) and (21) in order with the FNC1 separators.
- `T-label-4` printing for an unknown lot is rejected.
- `T-label-5` PDF output has one page per copy at the label size.
