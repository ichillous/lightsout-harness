// The owner portal's pages: server-rendered HTML, no outside files, no outside requests.
// Same design tokens as the harness dashboard (harness/dashboard/app.css), so the two read as one product:
// one accent, two weights, tuned paper and ink, WCAG AA contrast in light and dark.
// Every value from data goes through esc(). The only script is the menu button, under a CSP nonce.

export const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

/** Kept in step with harness/dashboard/app.css (a test checks the shared values). */
export const TOKENS = {
  light: { bg: '#f4f5f7', surface: '#ffffff', 'surface-2': '#eef0f3', line: '#d5dae1', ink: '#141a21', muted: '#4a5563', accent: '#0a7262', 'accent-ink': '#ffffff', 'accent-soft': '#d9f0ec', ok: '#17704a', warn: '#8a5300', bad: '#b3261e', focus: '#0a7262' },
  dark: { bg: '#0d1015', surface: '#141920', 'surface-2': '#1b2129', line: '#2a3340', ink: '#e7ecf1', muted: '#a3afbc', accent: '#45d1b8', 'accent-ink': '#062a24', 'accent-soft': '#123a34', ok: '#5fd39b', warn: '#f2c04c', bad: '#ff8a80', focus: '#45d1b8' }
};
const vars = (t) => Object.entries(t).map(([k, v]) => `--${k}:${v};`).join('');

const CSS = `
:root{--font:ui-sans-serif,system-ui,-apple-system,"Segoe UI",Roboto,"Helvetica Neue",Arial,sans-serif;--mono:ui-monospace,"SF Mono","Cascadia Code",Menlo,Consolas,monospace;--w-regular:400;--w-strong:600;--s-1:4px;--s-2:8px;--s-3:12px;--s-4:16px;--s-5:24px;--s-6:32px;--radius:10px;--ease:cubic-bezier(.2,.7,.2,1);--t-fast:140ms;${vars(TOKENS.light)}--shadow:0 1px 2px rgba(16,24,32,.06),0 4px 16px rgba(16,24,32,.05);color-scheme:light}
@media (prefers-color-scheme:dark){:root{${vars(TOKENS.dark)}--shadow:0 1px 2px rgba(0,0,0,.4),0 8px 24px rgba(0,0,0,.25);color-scheme:dark}}
*{box-sizing:border-box}
html,body{margin:0}
body{font:var(--w-regular) 15px/1.5 var(--font);color:var(--ink);background:var(--bg);min-height:100vh}
a{color:var(--accent)}
:focus-visible{outline:3px solid var(--focus);outline-offset:2px;border-radius:4px}
.skip{position:absolute;left:-9999px;top:var(--s-2);background:var(--surface);padding:var(--s-2) var(--s-3);z-index:10}
.skip:focus{left:var(--s-2)}
.sr{position:absolute;width:1px;height:1px;overflow:hidden;clip:rect(0 0 0 0);clip-path:inset(50%);white-space:nowrap}
.eyebrow{color:var(--muted);margin:0 0 var(--s-1);font-size:13px;font-weight:var(--w-strong);text-transform:uppercase;letter-spacing:.06em}
.foot{margin-top:var(--s-4)}
.top{display:flex;align-items:center;gap:var(--s-3);padding:var(--s-3) var(--s-5);background:var(--surface);border-bottom:1px solid var(--line);position:sticky;top:0;z-index:5}
.brand{display:flex;flex-direction:column;flex:1;min-width:0}
.brand b{font-weight:var(--w-strong);font-size:16px;letter-spacing:-.01em;overflow-wrap:anywhere}
.brand span{color:var(--muted);font-size:13px}
.menu{display:none;align-items:center;gap:var(--s-2);background:var(--surface-2);color:var(--ink);border:1px solid var(--line);border-radius:8px;padding:var(--s-2) var(--s-3);font:inherit;cursor:pointer;min-height:44px}
.menu svg{width:20px;height:20px}
.shell{display:grid;grid-template-columns:260px minmax(0,1fr);min-height:calc(100vh - 64px)}
nav.side{border-right:1px solid var(--line);background:var(--surface);padding:var(--s-4) var(--s-3)}
nav.side ul{list-style:none;margin:0;padding:0;display:grid;gap:2px}
nav.side a{display:grid;grid-template-columns:22px 1fr;gap:var(--s-3);align-items:center;padding:var(--s-2) var(--s-3);border-radius:8px;color:var(--ink);text-decoration:none;min-height:44px}
nav.side a:hover{background:var(--surface-2)}
nav.side a[aria-current=page]{background:var(--accent-soft);color:var(--ink);font-weight:var(--w-strong)}
nav.side a small{display:block;color:var(--muted);font-weight:var(--w-regular);font-size:12px}
nav.side svg{width:20px;height:20px;color:var(--muted)}
nav.side a[aria-current=page] svg{color:var(--accent)}
nav.side form{margin-top:var(--s-5);padding:0 var(--s-3)}
main{padding:var(--s-6) var(--s-6) 64px;max-width:1040px;width:100%}
h1{font-size:28px;line-height:1.15;letter-spacing:-.02em;margin:0 0 var(--s-2);font-weight:var(--w-strong)}
.lead{color:var(--muted);margin:0 0 var(--s-5);max-width:62ch}
h2{font-size:17px;margin:0 0 var(--s-1);font-weight:var(--w-strong)}
h3{font-size:15px;margin:0 0 var(--s-2);font-weight:var(--w-strong)}
.panel{background:var(--surface);border:1px solid var(--line);border-radius:var(--radius);box-shadow:var(--shadow);padding:var(--s-5);margin-bottom:var(--s-5)}
.panel > p.help,.help{color:var(--muted);margin:0 0 var(--s-4);font-size:14px;max-width:70ch}
.grid2{display:grid;grid-template-columns:repeat(auto-fit,minmax(260px,1fr));gap:var(--s-4)}
.steps{list-style:none;margin:0;padding:0;display:grid;gap:var(--s-2);counter-reset:step}
.steps li{display:grid;grid-template-columns:32px 1fr auto;gap:var(--s-3);align-items:center;padding:var(--s-3) var(--s-4);border:1px solid var(--line);border-radius:var(--radius);background:var(--surface)}
.steps li::before{counter-increment:step;content:counter(step);display:grid;place-items:center;width:28px;height:28px;border-radius:50%;background:var(--surface-2);font-weight:var(--w-strong);font-size:13px}
.steps li.done::before{content:"✓";background:var(--accent);color:var(--accent-ink)}
.steps .what{min-width:0}
.steps .what span{display:block;color:var(--muted);font-size:13px}
.chip{display:inline-flex;align-items:center;gap:6px;font-size:12px;font-weight:var(--w-strong);padding:2px 10px;border-radius:999px;border:1px solid var(--line);white-space:nowrap}
.chip::before{content:"";width:8px;height:8px;border-radius:50%;background:currentColor}
.chip.ok{color:var(--ok)}.chip.warn{color:var(--warn)}.chip.bad{color:var(--bad)}.chip.off{color:var(--muted)}
label{display:block;font-weight:var(--w-strong);font-size:14px;margin:0 0 var(--s-1)}
.field{margin-bottom:var(--s-4)}
.field small{display:block;color:var(--muted);font-size:13px;margin-top:var(--s-1)}
input[type=text],input[type=password],input[type=number],input[type=file],select,textarea{width:100%;font:inherit;color:var(--ink);background:var(--bg);border:1px solid var(--line);border-radius:8px;padding:10px 12px;min-height:44px}
input:focus-visible,select:focus-visible,textarea:focus-visible{border-color:var(--focus)}
.check{display:flex;gap:var(--s-2);align-items:flex-start;font-weight:var(--w-regular)}
.check input{width:20px;height:20px;margin-top:2px}
.row{display:flex;flex-wrap:wrap;gap:var(--s-2);align-items:center}
button,.btn{font:inherit;font-weight:var(--w-strong);border-radius:8px;padding:10px 16px;min-height:44px;cursor:pointer;border:1px solid var(--line);background:var(--surface);color:var(--ink);text-decoration:none;display:inline-flex;align-items:center;gap:var(--s-2)}
button.primary,.btn.primary{background:var(--accent);border-color:var(--accent);color:var(--accent-ink)}
button.quiet{background:none;border-color:transparent;color:var(--bad);padding-left:var(--s-2);padding-right:var(--s-2)}
button:hover,.btn:hover{filter:brightness(1.05)}
.flash{border:1px solid var(--line);border-left:4px solid var(--ok);background:var(--surface);border-radius:8px;padding:var(--s-3) var(--s-4);margin-bottom:var(--s-5);overflow-wrap:anywhere}
.flash.warn{border-left-color:var(--warn)}.flash.bad{border-left-color:var(--bad)}
.flash b{margin-right:var(--s-1)}
.table-wrap{overflow-x:auto;border:1px solid var(--line);border-radius:8px}
table{border-collapse:collapse;width:100%;font-size:14px}
caption{text-align:left;color:var(--muted);font-size:13px;padding:var(--s-2) var(--s-3)}
th,td{text-align:left;padding:var(--s-2) var(--s-3);border-bottom:1px solid var(--line);vertical-align:top;overflow-wrap:anywhere}
th{font-size:12px;color:var(--muted);font-weight:var(--w-strong);text-transform:uppercase;letter-spacing:.04em;background:var(--surface-2)}
tr:last-child td{border-bottom:0}
code,.mono{font-family:var(--mono);font-size:13px}
.kv{display:grid;grid-template-columns:max-content 1fr;gap:var(--s-2) var(--s-4);margin:0}
.kv dt{color:var(--muted)}.kv dd{margin:0;overflow-wrap:anywhere}
.saved{font-family:var(--mono);color:var(--muted);font-size:13px}
.scan input{font-family:var(--mono);font-size:18px}
.center{display:grid;place-items:center;min-height:100vh;padding:var(--s-5)}
.card{width:min(440px,100%);background:var(--surface);border:1px solid var(--line);border-radius:14px;box-shadow:var(--shadow);padding:var(--s-6)}
.card h1{font-size:24px}
@media (max-width:860px){
  .menu{display:inline-flex}
  .shell{grid-template-columns:1fr}
  html.js nav.side{display:none;position:fixed;inset:64px 0 0 0;z-index:4;overflow:auto;border-right:0}
  html.js nav.side.open{display:block}
  main{padding:var(--s-5) var(--s-4) 64px}
  h1{font-size:24px}
  .steps li{grid-template-columns:32px 1fr}
  .steps li > :last-child{grid-column:2}
}
@media (prefers-reduced-motion:reduce){*{transition:none!important;animation:none!important}}
`;

const ICON = {
  overview: '<path d="M3 12l9-8 9 8M5 10v10h14V10"/>',
  connections: '<path d="M9 7V3m6 4V3M7 7h10v4a5 5 0 01-10 0zM12 16v5"/>',
  devices: '<path d="M6 9V3h12v6M6 18H4v-7h16v7h-2M8 14h8v7H8z"/>',
  network: '<circle cx="12" cy="12" r="9"/><path d="M3 12h18M12 3c3 3 3 15 0 18M12 3c-3 3-3 15 0 18"/>',
  edi: '<path d="M4 7h13l-3-3M20 17H7l3 3"/>',
  import: '<path d="M12 3v12m0 0l-4-4m4 4l4-4M4 17v3h16v-3"/>',
  activity: '<path d="M3 12h4l3-8 4 16 3-8h4"/>',
  menu: '<path d="M4 6h16M4 12h16M4 18h16"/>'
};
const icon = (name) => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false">${ICON[name]}</svg>`;
const chip = (done, yes = 'Hooked up', no = 'Not hooked up') => `<span class="chip ${done ? 'ok' : 'off'}">${done ? yes : no}</span>`;
const csrfField = (csrf) => `<input type="hidden" name="_csrf" value="${esc(csrf)}">`;
const flashBox = (flash) => (flash ? `<div class="flash ${esc(flash.kind)}" role="${flash.kind === 'bad' ? 'alert' : 'status'}"><b>${flash.kind === 'bad' ? 'Problem:' : flash.kind === 'warn' ? 'Note:' : 'Done:'}</b>${esc(flash.text)}</div>` : '');
const fmtTime = (iso) => (iso ? esc(String(iso).replace('T', ' ').slice(0, 16)) + ' UTC' : '');

const MENU_JS = `document.documentElement.classList.add('js');addEventListener('DOMContentLoaded',function(){var b=document.getElementById('menu-btn'),n=document.getElementById('portal-nav');if(!b||!n)return;b.addEventListener('click',function(){var o=n.classList.toggle('open');b.setAttribute('aria-expanded',o?'true':'false');if(o){var a=n.querySelector('a');a&&a.focus();}});document.addEventListener('keydown',function(e){if(e.key==='Escape'&&n.classList.contains('open')){n.classList.remove('open');b.setAttribute('aria-expanded','false');b.focus();}});});`;

function doc({ nonce, title, body }) {
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex">
<title>${esc(title)}</title>
<style nonce="${esc(nonce)}">${CSS}</style>
<script nonce="${esc(nonce)}">${MENU_JS}</script>
</head>
<body>
${body}
</body>
</html>`;
}

const NAV = [
  ['overview', '/portal', 'Overview', (v) => `${stepsDone(v)} of 5 hookups done`],
  ['connections', '/portal/connections', 'Connections', (v) => `${Object.values(v.connections).filter((c) => c.done).length} of 4 hooked up`],
  ['devices', '/portal/devices', 'Devices', (v) => `${v.printers.length} printer(s)`],
  ['network', '/portal/network', 'Network', (v) => (v.network.lastMcpCheck && v.network.lastMcpCheck.ok ? 'MCP server answers' : 'Check the MCP server')],
  ['edi', '/portal/edi', 'EDI partners', (v) => `${v.edi.length} partner(s)`],
  ['import', '/portal/import', 'Import old data', (v) => `${v.imports.length} import(s), ${v.screenshots.length} screenshot(s)`],
  ['activity', '/portal/activity', 'Activity', () => 'Audit log, read only']
];

function shell({ nonce, csrf, flash, v, active, title, lead, body }) {
  const nav = NAV.map(([key, href, label, sub]) => `<li><a href="${href}"${key === active ? ' aria-current="page"' : ''}>${icon(key)}<span>${label}<small>${esc(sub(v))}</small></span></a></li>`).join('');
  return doc({
    nonce,
    title: `${title} - Owner portal - ${v.plant}`,
    body: `<a class="skip" href="#main">Skip to content</a>
<header class="top">
  <div class="brand"><b>${esc(v.plant)}</b><span>Owner portal</span></div>
  <button class="menu" id="menu-btn" type="button" aria-expanded="false" aria-controls="portal-nav">${icon('menu')}<span>Menu</span></button>
</header>
<div class="shell">
  <nav class="side" id="portal-nav" aria-label="Owner portal">
    <ul>${nav}</ul>
    <form method="post" action="/portal/sign-out">${csrfField(csrf)}<button type="submit">Sign out</button></form>
  </nav>
  <main id="main" tabindex="-1">
    <h1>${esc(title)}</h1>
    <p class="lead">${esc(lead)}</p>
    ${flashBox(flash)}
    ${body}
  </main>
</div>`
  });
}

const stepsDone = (v) => [v.connections.ups.done || v.connections.fedex.done, v.printers.length > 0, !!(v.network.lastMcpCheck && v.network.lastMcpCheck.ok), v.connections.email.done, v.imports.length > 0].filter(Boolean).length;

// ------------------------------------------------------------ pages

export function overview(o) {
  const { v } = o;
  const steps = [
    [v.connections.ups.done || v.connections.fedex.done, 'Hook up your carrier', 'UPS or FedEx keys, so shipments get real labels and tracking.', '/portal/connections', 'Add carrier keys'],
    [v.printers.length > 0, 'Add your label printers', 'Zebra printers at receiving and shipping, by their network address.', '/portal/devices', 'Add a printer'],
    [!!(v.network.lastMcpCheck && v.network.lastMcpCheck.ok), 'Check Claude can reach the ERP', 'One click tests the MCP ops server Claude uses to run the plant.', '/portal/network', 'Run the check'],
    [v.connections.email.done, 'Hook up email', 'So invoices and purchase orders can be emailed.', '/portal/connections#email', 'Add email'],
    [v.imports.length > 0, 'Bring in your old data', 'Items, stock and customers from Excel (CSV), or screenshots for Claude to read.', '/portal/import', 'Import a file']
  ];
  const next = steps.find((s) => !s[0]);
  return shell({
    ...o,
    active: 'overview',
    title: 'Get the plant hooked up',
    lead: 'This is the one place you set things up. Claude builds and runs the ERP; you connect it to the outside world here, once.',
    body: `${next ? `<div class="panel"><h2>Next step</h2><p class="help">${esc(next[2])}</p><a class="btn primary" href="${next[3]}">${esc(next[4])}</a></div>` : '<div class="panel"><h2>All set</h2><p class="help">Every hookup is done. Changes and tests stay in Activity.</p></div>'}
<section class="panel" aria-labelledby="steps-h"><h2 id="steps-h">Setup checklist</h2><p class="help">${stepsDone(v)} of ${steps.length} done.</p>
<ol class="steps">${steps.map(([done, t, d, href, cta]) => `<li class="${done ? 'done' : ''}"><div class="what"><b>${esc(t)}</b><span>${esc(d)}</span></div><div class="row">${chip(done, 'Done', 'To do')}<a href="${href}">${esc(cta)}<span class="sr"> (${esc(t)})</span></a></div></li>`).join('')}</ol></section>`
  });
}

export function connections(o) {
  const { v, providers, csrf } = o;
  const cards = Object.entries(providers)
    .map(([id, def]) => {
      const c = v.connections[id];
      const fields = def.fields
        .map((f) => {
          const fid = `${id}-${f.key}`;
          const saved = f.secret ? (c.last4[f.key] !== undefined ? `<small class="saved" id="${fid}-saved">Saved: ${c.last4[f.key] ? `••••${esc(c.last4[f.key])}` : '•••• (short value)'}. Leave empty to keep it.</small>` : '') : '';
          if (f.options) return `<div class="field"><label for="${fid}">${esc(f.label)}${f.required ? '' : ' (optional)'}</label><select id="${fid}" name="${f.key}"><option value="">Choose</option>${f.options.map((x) => `<option${c.values[f.key] === x ? ' selected' : ''}>${esc(x)}</option>`).join('')}</select></div>`;
          return `<div class="field"><label for="${fid}">${esc(f.label)}${f.required ? '' : ' (optional)'}</label><input id="${fid}" name="${f.key}" type="${f.secret ? 'password' : 'text'}" autocomplete="off" spellcheck="false"${!f.secret && c.values[f.key] ? ` value="${esc(c.values[f.key])}"` : ''}${f.placeholder ? ` placeholder="${esc(f.placeholder)}"` : ''}${saved ? ` aria-describedby="${fid}-saved"` : ''}>${saved}</div>`;
        })
        .join('');
      return `<section class="panel" id="${id}" aria-labelledby="${id}-h"><div class="row"><h2 id="${id}-h">${esc(def.label)}</h2>${chip(c.done)}</div>
<p class="help">${esc(def.help)}${c.savedAt ? ` Last saved ${fmtTime(c.savedAt)}.` : ''}</p>
<form method="post" action="/portal/connections/save" autocomplete="off">${csrfField(csrf)}<input type="hidden" name="provider" value="${id}">${fields}<button class="primary" type="submit">Save ${esc(def.label)}</button></form>
${c.savedAt ? `<form method="post" action="/portal/connections/remove" class="row">${csrfField(csrf)}<input type="hidden" name="provider" value="${id}"><button class="quiet" type="submit">Remove ${esc(def.label)} and delete its keys</button></form>` : ''}
</section>`;
    })
    .join('');
  return shell({
    ...o,
    active: 'connections',
    title: 'Connections',
    lead: 'API keys for shipping, email and accounting. Keys are encrypted on this computer and only the last 4 characters are ever shown again. Claude never sees them.',
    body: `${v.connections.ups.done ? `<div class="flash ${v.liveCarrierCalls ? '' : 'warn'}" role="note"><b>UPS:</b>${v.liveCarrierCalls ? 'Live calls are on (ERP_CARRIER_LIVE=1). The UPS hookup has not been verified against the live UPS service yet.' : 'Keys saved. Shipping notes that UPS is configured, and still saves label files. Live calls stay off until the plant sets ERP_CARRIER_LIVE=1; the UPS hookup has not been verified against the live UPS service yet.'}</div>` : ''}${cards}`
  });
}

export function devices(o) {
  const { v, csrf, scan, printResult } = o;
  const names = [...new Set([...v.configPrinters, ...v.printers.map((p) => p.name)])];
  const rows = v.printers.length
    ? `<div class="table-wrap"><table><caption>Label printers on the shop network</caption><thead><tr><th scope="col">Name</th><th scope="col">Address</th><th scope="col">Format</th><th scope="col">Last test</th><th scope="col"><span class="sr">Actions</span></th></tr></thead><tbody>${v.printers
        .map(
          (p) => `<tr><td>${esc(p.name)}</td><td class="mono">${esc(p.host)}:${esc(p.port)}</td><td>${esc(String(p.format).toUpperCase())}</td><td>${p.lastTest ? `${chip(p.lastTest.ok, 'Printed', 'No answer')} ${fmtTime(p.lastTest.at)}` : '<span class="chip off">Not tested</span>'}</td><td><div class="row"><form method="post" action="/portal/devices/printer/test">${csrfField(csrf)}<input type="hidden" name="name" value="${esc(p.name)}"><button type="submit">Print a test label<span class="sr"> on ${esc(p.name)}</span></button></form><form method="post" action="/portal/devices/printer/remove">${csrfField(csrf)}<input type="hidden" name="name" value="${esc(p.name)}"><button class="quiet" type="submit">Remove<span class="sr"> ${esc(p.name)}</span></button></form></div></td></tr>`
        )
        .join('')}</tbody></table></div>`
    : '<p class="help">No printers yet.</p>';
  const scanBox = scan
    ? `<div class="panel" role="status" aria-live="polite"><h3>Scanner read ${esc(scan.length)} character(s)</h3><dl class="kv"><dt>Read</dt><dd class="mono">${esc(scan.raw)}</dd><dt>Matches</dt><dd>${scan.matches.length ? esc(scan.matches.join(', ')) : 'Nothing in the ERP has this code yet (that is fine for a test).'}</dd>${scan.gs1 ? `<dt>Format</dt><dd>${esc(scan.gs1)}</dd>` : ''}${scan.hidden ? '<dt>Note</dt><dd>The scan holds hidden control characters. Set the scanner to send only the code and Enter.</dd>' : ''}</dl></div>`
    : '';
  return shell({
    ...o,
    active: 'devices',
    title: 'Devices',
    lead: 'Label printers and barcode scanners on the shop floor.',
    body: `<section class="panel" aria-labelledby="pr-h"><h2 id="pr-h">Label printers</h2><p class="help">Zebra and most label printers listen on port 9100. Find the address on the printer's network settings label. If no printer answers a test, the label is saved to a file so you can see what it would print.</p>${rows}
${printResult && printResult.file ? `<p class="help">Test file: <code>${esc(printResult.file)}</code></p>` : ''}
<h3>Add or change a printer</h3>
<form method="post" action="/portal/devices/printer">${csrfField(csrf)}<div class="grid2">
<div class="field"><label for="pr-name">Name</label><input id="pr-name" name="name" type="text" list="pr-names" required maxlength="40" aria-describedby="pr-name-h"><datalist id="pr-names">${names.map((n) => `<option value="${esc(n)}">`).join('')}</datalist><small id="pr-name-h">The ERP prints to: ${esc(v.configPrinters.join(', ') || 'any name')}.</small></div>
<div class="field"><label for="pr-host">Network address (IP)</label><input id="pr-host" name="host" type="text" required inputmode="decimal" placeholder="192.168.1.50" spellcheck="false"></div>
<div class="field"><label for="pr-port">Port</label><input id="pr-port" name="port" type="number" min="1" max="65535" value="9100"></div>
<div class="field"><label for="pr-format">Format</label><select id="pr-format" name="format"><option value="zpl">ZPL (Zebra)</option><option value="pdf">PDF</option></select></div>
</div><button class="primary" type="submit">Save printer</button></form></section>
<section class="panel scan" id="scanner" aria-labelledby="sc-h"><h2 id="sc-h">Barcode scanner test</h2><p class="help">Most USB and Bluetooth scanners type like a keyboard and press Enter. Click in the box and scan any label. Nothing is saved.</p>
<form method="post" action="/portal/devices/scan">${csrfField(csrf)}<div class="field"><label for="scan">Scan here</label><input id="scan" name="scan" type="text" autocomplete="off" spellcheck="false" autofocus></div><button type="submit">Check the scan</button></form>${scanBox}</section>`
  });
}

export function network(o) {
  const { v, csrf } = o;
  const a = v.network.address || {};
  const local = !a.host || a.host === '127.0.0.1' || a.host === 'localhost' || a.host === '::1';
  const m = v.network.lastMcpCheck;
  return shell({
    ...o,
    active: 'network',
    title: 'Network',
    lead: 'Where the ERP listens, and whether Claude can reach it.',
    body: `<section class="panel" aria-labelledby="ad-h"><h2 id="ad-h">This app</h2><dl class="kv"><dt>Address</dt><dd class="mono">${esc(a.url || 'unknown')}</dd><dt>Listening on</dt><dd class="mono">${esc(a.host || 'unknown')} port ${esc(a.port || '')}</dd><dt>API token</dt><dd>${a.token ? 'Required (set by ERP_API_TOKEN)' : 'Not required'}</dd><dt>This computer's network addresses</dt><dd class="mono">${esc((v.network.lan || []).join(', ') || 'none found')}</dd></dl>
<p class="help">${local ? 'Only this computer can open the ERP right now. To let tablets and scanners on the shop network use it, start it with HOST=0.0.0.0 and set ERP_API_TOKEN, then use one of the addresses above.' : 'Other devices on the shop network can reach the ERP at the addresses above.'}</p></section>
<section class="panel" aria-labelledby="mcp-h"><div class="row"><h2 id="mcp-h">MCP ops server (how Claude runs the plant)</h2>${m ? chip(m.ok, 'Answers', 'Not answering') : '<span class="chip off">Not checked</span>'}</div>
<p class="help">The check starts the MCP server in <code>ops/mcp/</code>, lists its tools, and asks it for the hookup status through this app's API. It changes nothing.</p>
${m ? `<dl class="kv"><dt>Last check</dt><dd>${fmtTime(m.at)}</dd><dt>Tools</dt><dd>${esc(m.tools)}</dd><dt>Reaches the app</dt><dd>${m.appReachable ? 'Yes' : 'No'}</dd>${m.error ? `<dt>Problem</dt><dd>${esc(m.error)}</dd>` : ''}</dl>` : ''}
<form method="post" action="/portal/network/check-mcp">${csrfField(csrf)}<button class="primary" type="submit">Check the MCP server now</button></form></section>`
  });
}

export function edi(o) {
  const { v, csrf, qualifiers, transports } = o;
  const rows = v.edi.length
    ? `<div class="table-wrap"><table><caption>Trading partners</caption><thead><tr><th scope="col">Partner</th><th scope="col">ID</th><th scope="col">Transport</th><th scope="col">Status</th><th scope="col"><span class="sr">Actions</span></th></tr></thead><tbody>${v.edi
        .map(
          (p) => `<tr><td>${esc(p.name)}</td><td class="mono">${esc(p.qualifier)}:${esc(p.partnerId)}</td><td>${esc(p.transport)}</td><td>${p.status === 'certified' ? `${chip(true, 'Certified')} <small>${fmtTime(p.certifiedAt)}, confirmed by ${esc(p.certifiedBy)}</small>` : '<span class="chip warn">Needs certification</span>'}</td><td>${
            p.status === 'certified'
              ? ''
              : `<form method="post" action="/portal/edi/certify" class="row">${csrfField(csrf)}<input type="hidden" name="partnerId" value="${esc(p.partnerId)}"><label class="sr" for="by-${esc(p.partnerId)}">Who at ${esc(p.name)} confirmed the test</label><input id="by-${esc(p.partnerId)}" name="confirmedBy" type="text" placeholder="Who confirmed the test" required maxlength="80"><button type="submit">Mark certified</button></form>`
          }<form method="post" action="/portal/edi/remove">${csrfField(csrf)}<input type="hidden" name="partnerId" value="${esc(p.partnerId)}"><button class="quiet" type="submit">Remove<span class="sr"> ${esc(p.name)}</span></button></form></td></tr>`
        )
        .join('')}</tbody></table></div>`
    : '<p class="help">No partners yet.</p>';
  return shell({
    ...o,
    active: 'edi',
    title: 'EDI partners',
    lead: 'Customers and suppliers who trade orders and invoices by EDI. Each partner stays "needs certification" until you have run a test exchange with them and they confirmed it.',
    body: `<section class="panel" aria-labelledby="edi-h"><h2 id="edi-h">Partners</h2>${rows}</section>
<section class="panel" aria-labelledby="edi-add"><h2 id="edi-add">Add a partner</h2><p class="help">The partner's EDI team gives you their ISA ID and qualifier. The portal keeps these settings; sending EDI documents is not built yet.</p>
<form method="post" action="/portal/edi/save">${csrfField(csrf)}<div class="grid2">
<div class="field"><label for="edi-name">Partner name</label><input id="edi-name" name="name" type="text" required maxlength="80"></div>
<div class="field"><label for="edi-id">Partner ID (ISA ID)</label><input id="edi-id" name="partnerId" type="text" required maxlength="15" spellcheck="false"></div>
<div class="field"><label for="edi-q">ID qualifier</label><select id="edi-q" name="qualifier" required>${Object.entries(qualifiers).map(([k, d]) => `<option value="${k}">${k}: ${esc(d)}</option>`).join('')}</select></div>
<div class="field"><label for="edi-t">Transport</label><select id="edi-t" name="transport" required>${transports.map((t) => `<option>${esc(t)}</option>`).join('')}</select></div>
</div><button class="primary" type="submit">Save partner</button></form></section>`
  });
}

export function importPage(o) {
  const { v, csrf, targets } = o;
  return shell({
    ...o,
    active: 'import',
    title: 'Import old data',
    lead: 'Bring items, stock and customers over from your old system. Nothing is changed until you have seen a dry run. The ERP keeps running while an import goes in.',
    body: `<section class="panel" aria-labelledby="up-h"><h2 id="up-h">Upload a file</h2><p class="help">From Excel: File, Save As, CSV. A screenshot of an old screen or report works too (PNG, JPG or WebP): it is kept on this computer for Claude to read and turn into rows you can check.</p>
<form method="post" action="/portal/import/upload" enctype="multipart/form-data">${csrfField(csrf)}<div class="grid2">
<div class="field"><label for="up-target">What the file holds</label><select id="up-target" name="target">${Object.entries(targets).map(([k, t]) => `<option value="${k}">${esc(t.label)}</option>`).join('')}</select></div>
<div class="field"><label for="up-file">File (10 MB at most)</label><input id="up-file" name="file" type="file" accept=".csv,.txt,.tsv,image/png,image/jpeg,image/webp" required></div>
</div><div class="field"><label for="up-note">Note for Claude (screenshots only, optional)</label><input id="up-note" name="note" type="text" maxlength="300" placeholder="For example: this is the parts list from the old system"></div>
<button class="primary" type="submit">Upload and preview</button></form></section>
<section class="panel" aria-labelledby="hist-h"><h2 id="hist-h">Imports</h2>${v.imports.length ? `<div class="table-wrap"><table><thead><tr><th scope="col">When</th><th scope="col">File</th><th scope="col">Into</th><th scope="col">Imported</th><th scope="col">Skipped</th></tr></thead><tbody>${v.imports.map((i) => `<tr><td>${fmtTime(i.at)}</td><td>${esc(i.filename)}</td><td>${esc(i.target)}</td><td>${esc(i.ok)}</td><td>${esc(i.failed)}</td></tr>`).join('')}</tbody></table></div>` : '<p class="help">None yet.</p>'}</section>
<section class="panel" aria-labelledby="ss-h"><h2 id="ss-h">Screenshots waiting for Claude</h2>${v.screenshots.length ? `<div class="table-wrap"><table><thead><tr><th scope="col">When</th><th scope="col">File</th><th scope="col">Status</th></tr></thead><tbody>${v.screenshots.map((s) => `<tr><td>${fmtTime(s.at)}</td><td>${esc(s.filename)}${s.note ? `<br><small>${esc(s.note)}</small>` : ''}</td><td><span class="chip warn">${esc(s.status)}</span></td></tr>`).join('')}</tbody></table></div><p class="help">Ask Claude on this computer: "read the screenshots in the import queue". It reads them, makes a CSV, and you check it here with a dry run.</p>` : '<p class="help">None.</p>'}</section>`
  });
}
// The router calls pages by section name.
export { importPage as import };

export function importJob(o) {
  const { csrf, job, targets } = o;
  const t = targets[job.target];
  const colOptions = (sel) => `<option value="">(none)</option>${job.header.map((h, i) => `<option value="${i}"${sel === i ? ' selected' : ''}>${esc(h || `Column ${i + 1}`)}</option>`).join('')}`;
  const preview = `<div class="table-wrap"><table><caption>First ${job.preview.length} of ${job.rows} rows${job.truncated ? ' (the file was cut to the first 20,000 rows)' : ''}</caption><thead><tr><th scope="col">Row</th>${job.header.map((h) => `<th scope="col">${esc(h)}</th>`).join('')}</tr></thead><tbody>${job.preview.map((r, i) => `<tr><td>${i + 2}</td>${job.header.map((_, c) => `<td>${esc(r[c] ?? '')}</td>`).join('')}</tr>`).join('')}</tbody></table></div>`;
  const check = job.check;
  const problems = check ? check.results.filter((r) => !r.ok).slice(0, 50) : [];
  return shell({
    ...o,
    active: 'import',
    title: `Import ${job.filename}`,
    lead: `${t.label}: ${job.rows} rows. Match the columns, run the dry run, then import.`,
    body: `<section class="panel" aria-labelledby="pv-h"><h2 id="pv-h">1. Preview</h2>${preview}</section>
<section class="panel" aria-labelledby="map-h"><h2 id="map-h">2. Match the columns</h2><p class="help">Each field gets one column from your file. Required fields are marked.</p>
<form method="post" action="/portal/import/job/${esc(job.id)}/dry-run">${csrfField(csrf)}<div class="grid2">${t.fields.map((f) => `<div class="field"><label for="map-${f.key}">${esc(f.label)}${f.required ? ' (required)' : ''}</label><select id="map-${f.key}" name="map_${f.key}"${f.required ? ' required' : ''}>${colOptions(job.mapping[f.key])}</select></div>`).join('')}</div>
<button class="primary" type="submit">3. Dry run (changes nothing)</button></form></section>
${check ? `<section class="panel" aria-labelledby="dr-h"><div class="row"><h2 id="dr-h">Dry run</h2>${chip(!check.failed, 'No problems', `${check.failed} problem(s)`)}</div><p class="help">${check.ok} rows can import. ${check.failed} rows have problems and would be skipped.${job.checkedThisMapping ? '' : ' The columns changed since: run the dry run again.'}</p>
${problems.length ? `<div class="table-wrap"><table><caption>Rows with problems (first 50)</caption><thead><tr><th scope="col">Row</th><th scope="col">Problem</th></tr></thead><tbody>${problems.map((p) => `<tr><td>${esc(p.row)}</td><td>${esc(p.error)}</td></tr>`).join('')}</tbody></table></div>` : ''}
${job.applied ? `<p class="help"><b>Imported ${esc(job.applied.ok)} rows</b>${job.applied.failed ? `, skipped ${esc(job.applied.failed)}` : ''}, ${fmtTime(job.applied.at)}.</p>` : job.checkedThisMapping && check.ok ? `<form method="post" action="/portal/import/job/${esc(job.id)}/apply">${csrfField(csrf)}<label class="check field"><input type="checkbox" name="confirm" value="yes" required> Import ${esc(check.ok)} rows${check.failed ? ` and skip the ${esc(check.failed)} with problems` : ''}. Each row goes in the ERP audit log.</label><button class="primary" type="submit">4. Import now</button></form>` : ''}</section>` : ''}`
  });
}

export function activity(o) {
  const { v } = o;
  return shell({
    ...o,
    active: 'activity',
    title: 'Activity',
    lead: 'Every change made in this portal: who, when, what. Read only; secret values are never written here. Changes to orders and stock are in the ERP audit log.',
    body: `<section class="panel" aria-labelledby="au-h"><h2 id="au-h">Portal audit log</h2>${v.audit.length ? `<div class="table-wrap"><table><caption>Newest first, last ${v.audit.length}</caption><thead><tr><th scope="col">When</th><th scope="col">Who</th><th scope="col">What</th><th scope="col">Details</th></tr></thead><tbody>${v.audit.map((a) => `<tr><td>${fmtTime(a.at)}</td><td>${esc(a.actor)}</td><td class="mono">${esc(a.action)}</td><td>${esc(a.summary)}</td></tr>`).join('')}</tbody></table></div>` : '<p class="help">Nothing yet.</p>'}</section>`
  });
}

export function signIn({ nonce, pre, plant, error, lockedMinutes }) {
  return doc({
    nonce,
    title: `Sign in - Owner portal - ${plant}`,
    body: `<main class="center" id="main"><div class="card"><p class="eyebrow">${esc(plant)}</p><h1>Owner portal</h1><p class="help">Sign in with the owner password set on this computer.</p>
${error ? `<div class="flash bad" role="alert"><b>Problem:</b>${esc(error)}</div>` : ''}${lockedMinutes ? `<div class="flash warn" role="status"><b>Paused:</b>Too many wrong passwords. Try again in ${esc(lockedMinutes)} minute(s).</div>` : ''}
<form method="post" action="/portal/sign-in"><input type="hidden" name="_pre" value="${esc(pre)}"><div class="field"><label for="pw">Owner password</label><input id="pw" name="password" type="password" autocomplete="current-password" required autofocus></div><button class="primary" type="submit">Sign in</button></form>
<p class="help foot">Forgot it? In a terminal in the app folder: <code>npm run owner-password</code></p></div></main>`
  });
}

export function noOwner({ nonce, min }) {
  return doc({
    nonce,
    title: 'Set the owner password - Owner portal',
    body: `<main class="center" id="main"><div class="card"><h1>Set the owner password first</h1><p class="help">For safety the password is set on this computer, not in the browser. Open a terminal in the app folder and run:</p><p><code>npm run owner-password</code></p><p class="help">Pick at least ${esc(min)} characters. Then reload this page.</p></div></main>`
  });
}

export function message({ nonce, title, text, link, back }) {
  return doc({
    nonce,
    title,
    body: `<main class="center" id="main"><div class="card"><h1>${esc(title)}</h1><p class="help" role="alert">${esc(text)}</p>${link ? `<a class="btn primary" href="${esc(link)}">Continue</a>` : ''}${back ? '<p class="help">Use your browser\'s Back button to return to the form.</p>' : ''}</div></main>`
  });
}
