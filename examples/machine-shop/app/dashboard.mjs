// The tiny dashboard: one page, no outside files. It reads /api/dashboard and draws it.
// Data is written with textContent only, so nothing in the data can run as code.
export function dashboardHtml(plantName) {
  const title = String(plantName).replace(/[<>&"]/g, '');
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${title} - ERP</title>
<style>
  :root { --ink:#14202b; --muted:#5b6b78; --line:#dde3e8; --bg:#f6f8fa; --card:#fff; --accent:#0b6bcb; --late:#b42318; --ok:#1a7f37; }
  * { box-sizing: border-box; }
  body { margin:0; font:15px/1.45 system-ui, -apple-system, "Segoe UI", Roboto, sans-serif; color:var(--ink); background:var(--bg); }
  header { display:flex; align-items:center; gap:12px; padding:12px 20px; background:var(--ink); color:#fff; position:sticky; top:0; z-index:2; }
  header h1 { font-size:17px; margin:0; flex:1; }
  nav { display:flex; gap:18px; }
  nav a { color:#cfe3ff; text-decoration:none; font-weight:600; }
  nav a:hover, nav a:focus { color:#fff; text-decoration:underline; }
  #menu { display:none; background:none; border:1px solid #6b7c8a; color:#fff; border-radius:6px; padding:6px 10px; font-size:18px; cursor:pointer; }
  main { max-width:1100px; margin:0 auto; padding:20px; display:grid; gap:20px; }
  .kpis { display:grid; grid-template-columns:repeat(auto-fit,minmax(150px,1fr)); gap:12px; }
  .kpi, section { background:var(--card); border:1px solid var(--line); border-radius:10px; padding:14px 16px; }
  .kpi b { display:block; font-size:26px; }
  .kpi span { color:var(--muted); font-size:13px; }
  h2 { font-size:16px; margin:0 0 10px; }
  table { width:100%; border-collapse:collapse; font-size:14px; }
  th, td { text-align:left; padding:7px 8px; border-bottom:1px solid var(--line); vertical-align:top; }
  th { color:var(--muted); font-weight:600; font-size:12px; text-transform:uppercase; letter-spacing:.03em; }
  .late { color:var(--late); font-weight:600; }
  .ok { color:var(--ok); }
  .empty { color:var(--muted); }
  #msg { padding:10px 14px; border-radius:8px; background:#fff4e5; border:1px solid #f5c77e; display:none; }
  @media (max-width: 720px) {
    #menu { display:block; }
    nav { display:none; position:absolute; top:100%; left:0; right:0; flex-direction:column; gap:0; background:var(--ink); }
    nav.open { display:flex; }
    nav a { padding:12px 20px; border-top:1px solid #2c3b48; }
    main { padding:12px; }
    th:nth-child(n+4), td:nth-child(n+4) { display:none; }
  }
</style>
</head>
<body>
<header>
  <h1>${title}</h1>
  <button id="menu" aria-label="Open menu" aria-expanded="false" aria-controls="nav">&#9776;</button>
  <nav id="nav" aria-label="Sections"></nav>
</header>
<main>
  <div id="msg" role="status"></div>
  <div class="kpis" id="kpis"></div>
  <section id="late"><h2>Late or due today</h2><table><thead><tr><th>What</th><th>Due</th><th>Who</th><th>Open</th><th>Status</th></tr></thead><tbody></tbody></table></section>
  <section id="stock"><h2>Stock</h2><table><thead><tr><th>SKU</th><th>On hand</th><th>On hold</th><th>Name</th></tr></thead><tbody></tbody></table></section>
  <section id="work"><h2>Work orders</h2><table><thead><tr><th>WO</th><th>Item</th><th>Status</th><th>Qty</th><th>Due</th></tr></thead><tbody></tbody></table></section>
  <section id="audit"><h2>Latest changes</h2><table><thead><tr><th>When</th><th>Who</th><th>What</th><th>Why</th></tr></thead><tbody></tbody></table></section>
</main>
<script>
  const nav = document.getElementById('nav');
  const menu = document.getElementById('menu');
  menu.addEventListener('click', () => { const open = nav.classList.toggle('open'); menu.setAttribute('aria-expanded', String(open)); });
  nav.addEventListener('click', () => { nav.classList.remove('open'); menu.setAttribute('aria-expanded', 'false'); });
  function cell(tr, value, cls) { const td = document.createElement('td'); td.textContent = value == null ? '' : String(value); if (cls) td.className = cls; tr.appendChild(td); }
  function rows(id, list, fn, empty) {
    const body = document.querySelector('#' + id + ' tbody');
    body.textContent = '';
    if (!list.length) { const tr = document.createElement('tr'); cell(tr, empty, 'empty'); body.appendChild(tr); return; }
    for (const x of list) { const tr = document.createElement('tr'); fn(tr, x); body.appendChild(tr); }
  }
  async function load() {
    const res = await fetch('/api/dashboard', { headers: { Accept: 'application/json' } });
    const msg = document.getElementById('msg');
    if (!res.ok) { msg.style.display = 'block'; msg.textContent = res.status === 401 ? 'This ERP needs a sign-in token. Sign-in comes with the owner portal.' : 'Could not load the dashboard (' + res.status + ').'; return; }
    msg.style.display = 'none';
    const d = await res.json();
    const sections = [['late', 'Late'], ['stock', 'Stock'], ['work', 'Work orders', 'production'], ['audit', 'Changes']];
    nav.textContent = '';
    for (const [id, label, mod] of sections) {
      const el = document.getElementById(id);
      const on = !mod || d.modules.includes(mod);
      el.hidden = !on;
      if (on) { const a = document.createElement('a'); a.href = '#' + id; a.textContent = label; nav.appendChild(a); }
    }
    const k = document.getElementById('kpis');
    k.textContent = '';
    for (const [label, v] of [['Late', d.late.filter((r) => r.late).length], ['Open purchase orders', d.counts.openPurchaseOrders], ['Open work orders', d.counts.openWorkOrders], ['Open sales orders', d.counts.openSalesOrders], ['Shipped today', d.counts.shipmentsToday]]) {
      const div = document.createElement('div'); div.className = 'kpi'; const b = document.createElement('b'); b.textContent = v; const s = document.createElement('span'); s.textContent = label; div.append(b, s); k.appendChild(div);
    }
    rows('late', d.late, (tr, r) => { cell(tr, r.id, r.late ? 'late' : ''); cell(tr, r.due + (r.late ? ' (' + r.daysLate + 'd late)' : ' (today)'), r.late ? 'late' : ''); cell(tr, r.who); cell(tr, r.open); cell(tr, r.status); }, 'Nothing late.');
    rows('stock', d.stock, (tr, s) => { cell(tr, s.sku); cell(tr, s.onHand + ' ' + s.uom); cell(tr, s.onHold ? s.onHold + ' ' + s.uom : '-', s.onHold ? 'late' : ''); cell(tr, s.name); }, 'No items yet.');
    rows('work', d.workOrders, (tr, w) => { cell(tr, w.wo); cell(tr, w.sku); cell(tr, w.status + (w.step ? ' @ ' + w.step : '')); cell(tr, w.qty); cell(tr, w.due); }, 'No open work orders.');
    rows('audit', d.audit, (tr, a) => { cell(tr, new Date(a.at).toLocaleString()); cell(tr, a.actor); cell(tr, a.summary); cell(tr, a.reason); }, 'No changes yet.');
  }
  load().catch(() => {});
  setInterval(() => load().catch(() => {}), 10000);
</script>
</body>
</html>
`;
}
