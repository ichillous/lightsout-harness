// Label output: ZPL for Zebra printers and PDF for any printer. No dependencies.
// Barcodes are Code 128 by default, GS1-128 when the config says gs1.

/** Remove ^ and ~ so data can never start a ZPL command; keep it on one line. */
export const zplSafe = (s, max = 60) => String(s ?? '').replace(/[\^~\r\n\t]/g, ' ').slice(0, max);

/** Dots for a label size like "4x6" at a dpi: 4x6 at 203 dpi is 812 x 1218. */
export function labelDots(size = '4x6', dpi = 203) {
  const [w, h] = String(size).split('x').map(Number);
  return { width: Math.round(w * dpi), height: Math.round(h * dpi), inchesW: w, inchesH: h };
}

/**
 * A GS1-128 field in ZPL: start in Code C with FNC1 (>;>8), then the AIs in order:
 * (01) GTIN, (17) expiry YYMMDD, (10) lot, (21) serial. A variable-length field (10) is ended by
 * FNC1 (>8) when another AI follows. Text fields switch to Code B (>6).
 */
export function gs1Zpl({ gtin, expiry, lot, serial }) {
  if (!/^\d{14}$/.test(String(gtin || ''))) throw new Error('GS1 labels need a 14-digit GTIN.');
  let data = `>;>801${gtin}`;
  const human = [`(01)${gtin}`];
  if (expiry) {
    data += `17${expiry}`;
    human.push(`(17)${expiry}`);
  }
  if (lot) {
    data += `>610${zplSafe(lot, 20)}`;
    human.push(`(10)${zplSafe(lot, 20)}`);
  }
  if (serial) {
    data += `${lot ? '>8' : '>6'}21${zplSafe(serial, 20)}`;
    human.push(`(21)${zplSafe(serial, 20)}`);
  }
  return { data, human: human.join('') };
}

/**
 * One label as ZPL. `lines` are text rows; `barcode` is the data for the barcode;
 * `gs1` (optional) replaces it with a GS1-128 field.
 */
export function zpl({ title, lines = [], barcode, gs1, copies = 1, size = '4x6', dpi = 203 }) {
  const { width, height } = labelDots(size, dpi);
  const s = dpi / 203;
  const at = (x, y) => `^FO${Math.round(x * s)},${Math.round(y * s)}`;
  const font = (h) => `^A0N,${Math.round(h * s)},${Math.round(h * s)}`;
  let out = `^XA^CI28^PW${width}^LL${height}`;
  out += `${at(40, 40)}${font(56)}^FD${zplSafe(title, 40)}^FS`;
  lines.slice(0, 12).forEach((l, i) => (out += `${at(40, 130 + i * 50)}${font(36)}^FD${zplSafe(l)}^FS`));
  const y = 130 + Math.min(lines.length, 12) * 50 + 40;
  if (gs1) {
    const g = gs1Zpl(gs1);
    out += `${at(40, y)}^BY2^BCN,${Math.round(160 * s)},N,N,N^FD${g.data}^FS${at(40, y + 180)}${font(30)}^FD${g.human}^FS`;
  } else if (barcode) out += `${at(40, y)}^BY3^BCN,${Math.round(160 * s)},Y,N,N^FD${zplSafe(barcode, 48)}^FS`;
  out += `^PQ${Math.max(1, Math.floor(copies))}^XZ`;
  return out;
}

// Code 128 bar and space widths for symbol values 0-106 (106 is the stop symbol).
export const CODE128 = (
  '212222 222122 222221 121223 121322 131222 122213 122312 132212 221213 221312 231212 112232 122132 122231 113222 ' +
  '123122 123221 223211 221132 221231 213212 223112 312131 311222 321122 321221 312212 322112 322211 212123 212321 ' +
  '232121 111323 131123 131321 112313 132113 132311 211313 231113 231311 112133 112331 132131 113123 113321 133121 ' +
  '313121 211331 231131 213113 213311 213131 311123 311321 331121 312113 312311 332111 314111 221411 431111 111224 ' +
  '111422 121124 121421 141122 141221 112214 112412 122114 122411 142112 142211 241211 221114 413111 241112 134111 ' +
  '111242 121142 121241 114212 124112 124211 411212 421112 421211 212141 214121 412121 111143 111341 131141 114113 ' +
  '114311 411113 411311 113141 114131 311141 411131 211412 211214 211232 2331112'
).split(' ');

/** Code 128 (set B) as a list of widths, bar first, for printable ASCII. */
export function code128Widths(text) {
  const vals = [...String(text)].map((ch) => {
    const v = ch.charCodeAt(0) - 32;
    if (v < 0 || v > 94) throw new Error('Code 128 B takes printable ASCII only.');
    return v;
  });
  const check = (104 + vals.reduce((a, v, i) => a + v * (i + 1), 0)) % 103;
  return [104, ...vals, check, 106].flatMap((v) => [...CODE128[v]].map(Number));
}

const pdfText = (s) => String(s ?? '').replace(/[^\x20-\x7e]/g, '?').replace(/([\\()])/g, '\\$1');

/** One PDF page per copy at the label size, with text and a vector Code 128 barcode. */
export function pdf({ title, lines = [], barcode, copies = 1, size = '4x6' }) {
  const { inchesW, inchesH } = labelDots(size, 72);
  const W = inchesW * 72;
  const H = inchesH * 72;
  let ops = `BT /F1 20 Tf 18 ${H - 36} Td (${pdfText(title)}) Tj ET\n`;
  lines.slice(0, 12).forEach((l, i) => (ops += `BT /F1 11 Tf 18 ${H - 64 - i * 16} Td (${pdfText(l)}) Tj ET\n`));
  if (barcode) {
    const widths = code128Widths(barcode);
    const modules = widths.reduce((a, b) => a + b, 0);
    const unit = Math.min(1.5, (W - 36) / modules);
    let x = 18;
    const y = 60;
    widths.forEach((w, i) => {
      if (i % 2 === 0) ops += `${x.toFixed(2)} ${y} ${(w * unit).toFixed(2)} 72 re f\n`;
      x += w * unit;
    });
    ops += `BT /F1 12 Tf 18 40 Td (${pdfText(barcode)}) Tj ET\n`;
  }
  const n = Math.max(1, Math.floor(copies));
  const objs = ['<< /Type /Catalog /Pages 2 0 R >>', null, '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>', `<< /Length ${Buffer.byteLength(ops)} >>\nstream\n${ops}endstream`];
  const kids = [];
  for (let i = 0; i < n; i++) {
    kids.push(`${objs.length + 1} 0 R`);
    objs.push(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${W} ${H}] /Resources << /Font << /F1 3 0 R >> >> /Contents 4 0 R >>`);
  }
  objs[1] = `<< /Type /Pages /Kids [${kids.join(' ')}] /Count ${n} >>`;
  let out = '%PDF-1.4\n';
  const offsets = [];
  objs.forEach((o, i) => {
    offsets.push(Buffer.byteLength(out));
    out += `${i + 1} 0 obj\n${o}\nendobj\n`;
  });
  const xref = Buffer.byteLength(out);
  out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n${offsets.map((o) => `${String(o).padStart(10, '0')} 00000 n \n`).join('')}`;
  out += `trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(out, 'latin1');
}
