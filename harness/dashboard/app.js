// lightsout dashboard: plain JS, no libraries, no network calls but its own server.
// All data is put on the page with textContent, never as HTML, so file names can't inject markup.
(() => {
  'use strict';
  const $ = (id) => document.getElementById(id);
  const SVG = 'http://www.w3.org/2000/svg';
  const el = (tag, cls, text) => {
    const e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text !== undefined && text !== null) e.textContent = String(text);
    return e;
  };
  const sv = (tag, attrs = {}) => {
    const e = document.createElementNS(SVG, tag);
    for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, String(v));
    return e;
  };
  const fmt = (n) => (typeof n === 'number' ? n.toLocaleString() : n == null ? '–' : String(n));
  const pct = (a, b) => (b > 0 ? Math.round((100 * a) / b) : null);
  const clear = (node) => {
    while (node.firstChild) node.removeChild(node.firstChild);
    return node;
  };
  const ago = (iso) => {
    if (!iso) return 'never';
    const s = Math.max(0, Math.round((Date.now() - Date.parse(iso)) / 1000));
    if (!Number.isFinite(s)) return String(iso);
    if (s < 10) return 'just now';
    if (s < 60) return `${s}s ago`;
    if (s < 3600) return `${Math.round(s / 60)} min ago`;
    if (s < 86400) return `${Math.round(s / 3600)} h ago`;
    return `${Math.round(s / 86400)} d ago`;
  };
  async function getJson(url) {
    const r = await fetch(url, { headers: { Accept: 'application/json' }, cache: 'no-store' });
    if (!r.ok) throw new Error(`${url}: HTTP ${r.status}`);
    return r.json();
  }

  // ---- Theme ---------------------------------------------------------------------------------
  const root = document.documentElement;
  const themeBtn = $('theme-btn');
  const systemDark = () => window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches;
  function applyTheme(t) {
    root.setAttribute('data-theme', t);
    themeBtn.setAttribute('aria-label', t === 'dark' ? 'Switch to light theme' : 'Switch to dark theme');
    clear(themeBtn).appendChild(themeIcon(t));
  }
  function themeIcon(t) {
    const s = sv('svg', { viewBox: '0 0 24 24', 'aria-hidden': 'true' });
    if (t === 'dark') s.appendChild(sv('path', { d: 'M12 4V2m0 20v-2m8-8h2M2 12h2m13.7-5.7 1.4-1.4M4.9 19.1l1.4-1.4m0-11.4L4.9 4.9m14.2 14.2-1.4-1.4M12 8a4 4 0 1 0 0 8 4 4 0 0 0 0-8z' }));
    else s.appendChild(sv('path', { d: 'M21 12.8A9 9 0 1 1 11.2 3a7 7 0 0 0 9.8 9.8z' }));
    return s;
  }
  let theme = null;
  try {
    theme = localStorage.getItem('lightsout-theme');
  } catch {
    theme = null;
  }
  applyTheme(theme || (systemDark() ? 'dark' : 'light'));
  themeBtn.addEventListener('click', () => {
    const t = root.getAttribute('data-theme') === 'dark' ? 'light' : 'dark';
    applyTheme(t);
    try {
      localStorage.setItem('lightsout-theme', t);
    } catch {
      // private mode
    }
  });

  // ---- Mobile menu (hamburger) -----------------------------------------------------------------
  const nav = $('nav');
  const menuBtn = $('menu-btn');
  const scrim = $('scrim');
  function setMenu(open) {
    nav.classList.toggle('open', open);
    menuBtn.setAttribute('aria-expanded', String(open));
    menuBtn.setAttribute('aria-label', open ? 'Close menu' : 'Open menu');
    scrim.hidden = !open;
    if (open) {
      const first = nav.querySelector('a');
      if (first) first.focus();
    }
  }
  menuBtn.addEventListener('click', () => setMenu(!nav.classList.contains('open')));
  scrim.addEventListener('click', () => setMenu(false));
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && nav.classList.contains('open')) {
      setMenu(false);
      menuBtn.focus();
    }
  });
  nav.addEventListener('click', (e) => {
    if (e.target.closest('a')) setMenu(false);
  });
  // Highlight the section in view.
  if ('IntersectionObserver' in window) {
    const links = [...nav.querySelectorAll('.nav-link')];
    const io = new IntersectionObserver(
      (entries) => {
        for (const en of entries) {
          if (!en.isIntersecting) continue;
          for (const l of links) {
            const on = l.getAttribute('href') === `#${en.target.id}`;
            l.classList.toggle('active', on);
            if (on) l.setAttribute('aria-current', 'true');
            else l.removeAttribute('aria-current');
          }
        }
      },
      { rootMargin: '-40% 0px -55% 0px' }
    );
    for (const l of links) {
      const t = document.querySelector(l.getAttribute('href'));
      if (t) io.observe(t);
    }
  }

  // ---- Overview ----------------------------------------------------------------------------------
  function renderOverview(d) {
    const s = d.summary || {};
    const k = clear($('overview'));
    const add = (label, value, small) => {
      const box = el('div', 'kpi');
      box.appendChild(el('div', 'k', label));
      box.appendChild(el('div', small ? 'v small' : 'v', value));
      k.appendChild(box);
    };
    add('Files', fmt(s.files));
    add('Symbols', fmt(s.symbols));
    add('Test files', fmt(s.tests));
    add('Modules', fmt(s.modules));
    add('Imports', fmt(s.imports));
    const sync = d.activity && d.activity.sync;
    add('Last sync', sync ? `${ago(sync.at)}${sync.partial ? ' · more coming' : ''}` : 'not yet', true);
    $('repo').textContent = d.repo || '';
    const b = $('backend');
    b.textContent = s.backend === 'neo4j' ? 'Neo4j' : 'graph.json';
    b.classList.toggle('neo', s.backend === 'neo4j');
    b.title = s.backend === 'neo4j' ? 'Data comes from Neo4j' : 'Neo4j is not up; data comes from .lightsout/graph.json';
    $('foot-backend').textContent = s.backend === 'neo4j' ? 'Neo4j' : '.lightsout/graph.json';
    const at = $('foot-at');
    at.dateTime = d.at;
    at.textContent = new Date(d.at).toLocaleTimeString();
  }

  // ---- Architecture map ---------------------------------------------------------------------------
  const svg = $('map-svg');
  const detail = $('detail');
  const state = { prefix: '', data: null, view: { x: 0, y: 0, k: 1 }, sel: null, pos: new Map() };
  const covClass = (n) => {
    const base = n.files - n.tests;
    const p = pct(n.covered, base);
    if (n.kind === 'more' || base <= 0) return 'cov-none';
    return p >= 80 ? 'cov-high' : p >= 40 ? 'cov-mid' : 'cov-low';
  };
  const covText = (n) => {
    const p = pct(n.covered, n.files - n.tests);
    return p === null ? 'no tests apply' : `${p}% covered`;
  };

  /** A small force layout: repulsion between all nodes, springs on edges, a pull to the middle. */
  function layout(nodes, edges, w, h) {
    const n = nodes.length;
    const P = nodes.map((nd, i) => {
      const prev = state.pos.get(nd.id);
      const a = (2 * Math.PI * i) / Math.max(1, n);
      return prev ? { ...prev } : { x: w / 2 + Math.cos(a) * w * 0.3, y: h / 2 + Math.sin(a) * h * 0.3 };
    });
    const idx = new Map(nodes.map((nd, i) => [nd.id, i]));
    const E = edges.map((e) => [idx.get(e.from), idx.get(e.to), Math.log2(1 + e.weight)]).filter((e) => e[0] !== undefined && e[1] !== undefined);
    const k = Math.sqrt((w * h) / Math.max(1, n)) * 0.75;
    const iters = n > 150 ? 160 : 260;
    for (let it = 0; it < iters; it++) {
      const t = 0.1 * (1 - it / iters) * w;
      const D = P.map(() => ({ x: 0, y: 0 }));
      for (let i = 0; i < n; i++)
        for (let j = i + 1; j < n; j++) {
          let dx = P[i].x - P[j].x;
          let dy = P[i].y - P[j].y;
          let d = Math.hypot(dx, dy) || 0.01;
          const f = (k * k) / d;
          dx /= d;
          dy /= d;
          D[i].x += dx * f;
          D[i].y += dy * f;
          D[j].x -= dx * f;
          D[j].y -= dy * f;
        }
      for (const [a, b, wt] of E) {
        let dx = P[a].x - P[b].x;
        let dy = P[a].y - P[b].y;
        const d = Math.hypot(dx, dy) || 0.01;
        const f = ((d * d) / k) * (0.3 + 0.2 * wt);
        dx /= d;
        dy /= d;
        D[a].x -= dx * f;
        D[a].y -= dy * f;
        D[b].x += dx * f;
        D[b].y += dy * f;
      }
      for (let i = 0; i < n; i++) {
        D[i].x += (w / 2 - P[i].x) * 0.02 * k;
        D[i].y += (h / 2 - P[i].y) * 0.02 * k;
        const d = Math.hypot(D[i].x, D[i].y) || 1;
        P[i].x += (D[i].x / d) * Math.min(d, t);
        P[i].y += (D[i].y / d) * Math.min(d, t);
      }
    }
    nodes.forEach((nd, i) => state.pos.set(nd.id, P[i]));
    return P;
  }

  let vp = null;
  function applyView() {
    if (vp) vp.setAttribute('transform', `translate(${state.view.x} ${state.view.y}) scale(${state.view.k})`);
  }
  function fit() {
    const box = svg.getBoundingClientRect();
    if (!state.data || !state.data.nodes.length || !box.width) return;
    const xs = [];
    const ys = [];
    for (const n of state.data.nodes) {
      const p = state.pos.get(n.id);
      if (!p) continue;
      xs.push(p.x - n.r, p.x + n.r);
      ys.push(p.y - n.r, p.y + n.r + 16);
    }
    const minX = Math.min(...xs);
    const maxX = Math.max(...xs);
    const minY = Math.min(...ys);
    const maxY = Math.max(...ys);
    const k = Math.min(2.5, 0.92 * Math.min(box.width / Math.max(1, maxX - minX), box.height / Math.max(1, maxY - minY)));
    state.view = { k, x: (box.width - k * (minX + maxX)) / 2, y: (box.height - k * (minY + maxY)) / 2 };
    applyView();
  }
  function zoom(f, cx, cy) {
    const box = svg.getBoundingClientRect();
    const x = cx ?? box.width / 2;
    const y = cy ?? box.height / 2;
    const k = Math.max(0.1, Math.min(8, state.view.k * f));
    state.view.x = x - ((x - state.view.x) * k) / state.view.k;
    state.view.y = y - ((y - state.view.y) * k) / state.view.k;
    state.view.k = k;
    applyView();
  }
  function pan(dx, dy) {
    state.view.x += dx;
    state.view.y += dy;
    applyView();
  }

  function renderMap(data) {
    state.data = data;
    const box = svg.getBoundingClientRect();
    const w = box.width || 900;
    const h = box.height || 560;
    clear(svg);
    const defs = sv('defs');
    const marker = sv('marker', { id: 'arrow', viewBox: '0 0 10 10', refX: 9, refY: 5, markerWidth: 6, markerHeight: 6, orient: 'auto-start-reverse' });
    marker.appendChild(sv('path', { d: 'M0 0 10 5 0 10z', class: 'arrowhead', fill: 'currentColor' }));
    defs.appendChild(marker);
    svg.appendChild(defs);
    vp = sv('g', { class: 'viewport' });
    svg.appendChild(vp);
    if (!data.nodes.length) {
      const t = sv('text', { x: 24, y: 40, class: 'empty-map' });
      t.textContent = 'Nothing here yet. The graph fills in as files are indexed.';
      t.setAttribute('fill', 'currentColor');
      vp.appendChild(t);
      renderCrumbs();
      renderTable(data);
      renderDetail(null);
      return;
    }
    const maxFiles = Math.max(...data.nodes.map((n) => n.files), 1);
    const maxChurn = Math.max(...data.nodes.map((n) => n.churn), 0);
    for (const n of data.nodes) n.r = 9 + 34 * Math.sqrt(n.files / maxFiles);
    const P = layout(data.nodes, data.edges, w, h);
    const maxW = Math.max(...data.edges.map((e) => e.weight), 1);
    const edgeLayer = sv('g', { class: 'edges' });
    const byId = new Map(data.nodes.map((n, i) => [n.id, { n, p: P[i] }]));
    for (const e of data.edges) {
      const a = byId.get(e.from);
      const b = byId.get(e.to);
      if (!a || !b) continue;
      const dx = b.p.x - a.p.x;
      const dy = b.p.y - a.p.y;
      const d = Math.hypot(dx, dy) || 1;
      const line = sv('line', {
        x1: a.p.x + (dx / d) * a.n.r,
        y1: a.p.y + (dy / d) * a.n.r,
        x2: b.p.x - (dx / d) * (b.n.r + 3),
        y2: b.p.y - (dy / d) * (b.n.r + 3),
        class: 'edge',
        'stroke-width': (1 + 3 * Math.log2(1 + e.weight) / Math.log2(1 + maxW)).toFixed(2),
        'marker-end': 'url(#arrow)',
        'data-from': e.from,
        'data-to': e.to
      });
      const title = sv('title');
      title.textContent = `${e.from} imports ${e.to} (${e.weight})`;
      line.appendChild(title);
      edgeLayer.appendChild(line);
    }
    vp.appendChild(edgeLayer);
    const nodeLayer = sv('g', { class: 'nodes' });
    data.nodes.forEach((n, i) => {
      const g = sv('g', { class: `node ${n.kind}`, transform: `translate(${P[i].x.toFixed(1)} ${P[i].y.toFixed(1)})`, 'data-id': n.id });
      if (n.kind !== 'more') {
        g.setAttribute('tabindex', '0');
        g.setAttribute('role', 'button');
        g.setAttribute('aria-label', `${n.label}: ${n.files} files, ${covText(n)}, changed ${n.churn} times, ${n.fanIn} imports point here${n.kind === 'dir' ? '. Press Enter to open.' : ''}`);
      }
      if (maxChurn > 0 && n.churn >= Math.max(2, maxChurn * 0.5)) g.appendChild(sv('circle', { r: (n.r + 5).toFixed(1), class: 'hot' }));
      g.appendChild(sv('circle', { r: n.r.toFixed(1), class: `body ${covClass(n)}` }));
      const label = sv('text', { y: (n.r + 15).toFixed(1), 'text-anchor': 'middle' });
      label.textContent = n.label.length > 22 ? `${n.label.slice(0, 21)}…` : n.label;
      g.appendChild(label);
      nodeLayer.appendChild(g);
    });
    vp.appendChild(nodeLayer);
    // Edge color follows the theme's edge ink.
    svg.style.color = getComputedStyle(root).getPropertyValue('--edge');
    fit();
    renderCrumbs();
    renderTable(data);
    const keep = state.sel && data.nodes.find((n) => n.id === state.sel);
    renderDetail(keep || null);
  }

  function select(id) {
    state.sel = id;
    const n = state.data && state.data.nodes.find((x) => x.id === id);
    svg.classList.toggle('dim', !!n);
    for (const g of svg.querySelectorAll('.node')) g.classList.toggle('sel', g.getAttribute('data-id') === id);
    for (const l of svg.querySelectorAll('.edge')) l.classList.toggle('lit', !!n && (l.getAttribute('data-from') === id || l.getAttribute('data-to') === id));
    renderDetail(n || null);
  }

  function renderDetail(n) {
    clear(detail);
    if (!n) {
      detail.appendChild(el('p', 'empty', 'Select a circle to see its numbers and what it imports. Hot spots have a dashed ring.'));
      if (state.data && state.data.truncated) detail.appendChild(el('p', 'empty', `${state.data.truncated} smaller items are grouped as "more". Open a folder to see them.`));
      return;
    }
    detail.appendChild(el('h4', null, n.id));
    const dl = el('dl');
    const out = state.data.edges.filter((e) => e.from === n.id);
    const inn = state.data.edges.filter((e) => e.to === n.id);
    const rows = [
      ['Kind', n.kind === 'dir' ? 'folder' : n.kind],
      ['Files', fmt(n.files)],
      ['Test files', fmt(n.tests)],
      ['Coverage', covText(n)],
      ['Changes (recent commits)', fmt(n.churn)],
      ['Imports pointing here', fmt(n.fanIn)],
      ['Depends on', `${out.length} here`],
      ['Used by', `${inn.length} here`]
    ];
    for (const [k, v] of rows) {
      dl.appendChild(el('dt', null, k));
      dl.appendChild(el('dd', null, v));
    }
    detail.appendChild(dl);
    if (out.length) {
      detail.appendChild(el('h3', null, 'Depends on'));
      const ul = el('ol', 'plain');
      for (const e of out.sort((a, b) => b.weight - a.weight).slice(0, 8)) {
        const li = el('li');
        li.appendChild(el('span', 'f', e.to.slice(state.prefix.length)));
        li.appendChild(el('span', 'meta', `${e.weight}`));
        ul.appendChild(li);
      }
      detail.appendChild(ul);
    }
    if (n.kind === 'dir') {
      const b = el('button', 'btn', `Open ${n.label}`);
      b.type = 'button';
      b.addEventListener('click', () => openPrefix(n.id));
      detail.appendChild(b);
    }
  }

  function renderCrumbs() {
    const c = clear($('crumbs'));
    const parts = state.prefix.split('/').filter(Boolean);
    const mk = (label, prefix, current) => {
      const b = el('button', null, label);
      b.type = 'button';
      if (current) b.setAttribute('aria-current', 'page');
      else b.addEventListener('click', () => openPrefix(prefix));
      c.appendChild(b);
    };
    mk('repo', '', parts.length === 0);
    parts.forEach((p, i) => {
      c.appendChild(el('span', 'sep', '/'));
      mk(p, `${parts.slice(0, i + 1).join('/')}/`, i === parts.length - 1);
    });
  }

  function renderTable(data) {
    const tb = clear($('map-table').querySelector('tbody'));
    for (const n of data.nodes) {
      const tr = el('tr');
      const name = el('td', 'name');
      if (n.kind === 'dir') {
        const b = el('button', 'linkish', n.label);
        b.type = 'button';
        b.addEventListener('click', () => openPrefix(n.id));
        name.appendChild(b);
      } else {
        const b = el('button', 'linkish', n.label);
        b.type = 'button';
        b.addEventListener('click', () => select(n.id));
        if (n.kind === 'more') name.textContent = n.label;
        else name.appendChild(b);
      }
      tr.appendChild(name);
      const p = pct(n.covered, n.files - n.tests);
      for (const v of [n.files, n.tests, p === null ? '–' : `${p}%`, n.churn, n.fanIn]) tr.appendChild(el('td', 'num', typeof v === 'number' ? fmt(v) : v));
      tb.appendChild(tr);
    }
    if (!data.nodes.length) {
      const tr = el('tr');
      const td = el('td', 'empty', 'No files indexed at this level yet.');
      td.colSpan = 6;
      tr.appendChild(td);
      tb.appendChild(tr);
    }
  }

  async function loadMap() {
    try {
      const data = await getJson(`/api/map?prefix=${encodeURIComponent(state.prefix)}`);
      renderMap(data);
    } catch (err) {
      clear(detail).appendChild(el('p', 'empty', `Could not load the map: ${err.message}`));
    }
  }
  function openPrefix(p) {
    state.prefix = p;
    state.sel = null;
    loadMap();
  }

  // Map interactions: click, keyboard, wheel zoom, drag to pan.
  svg.addEventListener('click', (e) => {
    const g = e.target.closest('.node');
    if (!g || g.classList.contains('more')) return select(null);
    const id = g.getAttribute('data-id');
    if (state.sel === id && g.classList.contains('dir')) openPrefix(id);
    else select(id);
  });
  svg.addEventListener('dblclick', (e) => {
    const g = e.target.closest('.node.dir');
    if (g) openPrefix(g.getAttribute('data-id'));
  });
  svg.addEventListener('keydown', (e) => {
    const g = e.target.closest && e.target.closest('.node');
    if (g && (e.key === 'Enter' || e.key === ' ')) {
      e.preventDefault();
      const id = g.getAttribute('data-id');
      if (g.classList.contains('dir') && e.key === 'Enter') openPrefix(id);
      else select(id);
      return;
    }
    const step = 60;
    const keys = { '+': () => zoom(1.25), '=': () => zoom(1.25), '-': () => zoom(0.8), _: () => zoom(0.8), 0: fit, ArrowLeft: () => pan(step, 0), ArrowRight: () => pan(-step, 0), ArrowUp: () => pan(0, step), ArrowDown: () => pan(0, -step) };
    if (keys[e.key] && (e.target === svg || !['Enter', ' '].includes(e.key))) {
      e.preventDefault();
      keys[e.key]();
    }
    if (e.key === 'Backspace' && state.prefix) {
      e.preventDefault();
      const parts = state.prefix.split('/').filter(Boolean);
      openPrefix(parts.length > 1 ? `${parts.slice(0, -1).join('/')}/` : '');
    }
  });
  svg.addEventListener(
    'wheel',
    (e) => {
      e.preventDefault();
      const b = svg.getBoundingClientRect();
      zoom(e.deltaY < 0 ? 1.12 : 0.89, e.clientX - b.left, e.clientY - b.top);
    },
    { passive: false }
  );
  let drag = null;
  svg.addEventListener('pointerdown', (e) => {
    if (e.target.closest('.node')) return;
    drag = { x: e.clientX, y: e.clientY };
    svg.setPointerCapture(e.pointerId);
    svg.classList.add('dragging');
  });
  svg.addEventListener('pointermove', (e) => {
    if (!drag) return;
    pan(e.clientX - drag.x, e.clientY - drag.y);
    drag = { x: e.clientX, y: e.clientY };
  });
  const endDrag = () => {
    drag = null;
    svg.classList.remove('dragging');
  };
  svg.addEventListener('pointerup', endDrag);
  svg.addEventListener('pointercancel', endDrag);
  $('zoom-in').addEventListener('click', () => zoom(1.25));
  $('zoom-out').addEventListener('click', () => zoom(0.8));
  $('zoom-fit').addEventListener('click', fit);
  let resizeT = null;
  window.addEventListener('resize', () => {
    clearTimeout(resizeT);
    resizeT = setTimeout(fit, 150);
  });

  // ---- Hot spots and coverage ----------------------------------------------------------------------
  function bars(list, rows, key, alt) {
    const ol = clear($(list));
    ol.classList.toggle('alt', !!alt);
    const max = Math.max(1, ...rows.map((r) => r[key]));
    if (!rows.length) ol.appendChild(el('li', 'empty', key === 'churn' ? 'No commit history yet.' : 'No imports between files yet.'));
    for (const r of rows) {
      const li = el('li');
      const f = el('span', 'f', r.file);
      f.title = r.file;
      li.appendChild(f);
      li.appendChild(el('span', 'n', `${fmt(r[key])} ${key === 'churn' ? 'changes' : 'importers'}`));
      const track = el('span', 'track');
      track.setAttribute('aria-hidden', 'true');
      const fill = el('span', 'fill');
      fill.style.display = 'block';
      fill.style.width = `${Math.max(3, (100 * r[key]) / max)}%`;
      track.appendChild(fill);
      li.appendChild(track);
      ol.appendChild(li);
    }
  }
  function renderCoverage(c) {
    const total = pct(c.covered, c.total);
    $('cov-total').textContent = total === null ? 'No source files yet' : `${total}% of ${fmt(c.total)} source files have a test that covers them`;
    const ul = clear($('cov-tiles'));
    for (const m of c.modules.slice(0, 60)) {
      const p = pct(m.covered, m.files);
      const li = el('li', `tile ${p === null ? 'cov-none' : p >= 80 ? 'cov-high' : p >= 40 ? 'cov-mid' : 'cov-low'}`);
      const name = el('span', 'm', m.module);
      name.title = m.module;
      li.appendChild(name);
      li.appendChild(el('span', 'p', p === null ? '–' : `${p}%`));
      li.appendChild(el('span', null, `${fmt(m.covered)} of ${fmt(m.files)} files`));
      ul.appendChild(li);
    }
    if (!c.modules.length) ul.appendChild(el('li', 'empty', 'No modules yet.'));
    const ol = clear($('cov-hot'));
    for (const u of c.uncoveredHot) {
      const li = el('li');
      li.appendChild(el('span', 'f', u.file));
      li.appendChild(el('span', 'meta', `${u.churn} changes · ${u.fanIn} importers`));
      ol.appendChild(li);
    }
    if (!c.uncoveredHot.length) ol.appendChild(el('li', 'empty', 'Every source file has a covering test.'));
  }

  // ---- Build progress -----------------------------------------------------------------------------
  function meter(label, value, max, unit) {
    const wrap = el('div', 'meter');
    const lbl = el('div', 'lbl');
    const id = `m-${label.replace(/\W+/g, '-').toLowerCase()}`;
    const l = el('span', null, label);
    l.id = id;
    lbl.appendChild(l);
    lbl.appendChild(el('span', null, `${unit === '$' ? `$${Number(value).toFixed(2)} of $${max}` : `${value} of ${max} ${unit}`}`));
    wrap.appendChild(lbl);
    const pr = el('progress');
    pr.max = Number(max) || 1;
    pr.value = Math.min(Number(value) || 0, pr.max);
    pr.setAttribute('aria-labelledby', id);
    wrap.appendChild(pr);
    if (max && value / max > 0.8) wrap.classList.add('warn');
    return wrap;
  }
  // cmd: how to run the CLI in this repo, from the server (the repo launcher, the plugin's copy, or GitHub).
  function renderRun(r, cmd) {
    const body = clear($('run-body'));
    const st = $('run-state');
    if (!r) {
      st.textContent = '';
      body.appendChild(el('p', 'empty', `No factory run yet. Start one with: ${cmd || 'node .lightsout/bin/lightsout.mjs'} build "describe what to build"`));
      return;
    }
    const running = r.status === 'running' || (!r.outcome && r.status !== 'done');
    st.textContent = '';
    const s = el('span', `state ${running ? 'run' : r.exit === 0 ? 'ok' : 'bad'}`, running ? 'Running now' : r.exit === 0 ? 'Green' : 'Stopped');
    st.appendChild(s);
    st.appendChild(document.createTextNode(` · run ${r.id || ''}${r.branch ? ` on ${r.branch}` : ''}${r.updatedAt ? ` · ${ago(r.updatedAt)}` : ''}`));
    body.appendChild(el('p', 'request', r.request || ''));
    if (r.outcome) body.appendChild(el('p', null, `Outcome: ${r.outcome}`));
    const caps = r.caps || {};
    const rounds = (r.rounds || []).filter((x) => x.stage !== 'plan' && x.stage !== 'ship').length;
    const m = el('div', 'meters');
    m.appendChild(meter('Money', r.spentUsd || 0, caps.usd || 0, '$'));
    m.appendChild(meter('Time', Number(r.minutes || 0).toFixed(1), caps.minutes || 0, 'min'));
    m.appendChild(meter('Build rounds', rounds, caps.rounds || 0, 'rounds'));
    body.appendChild(m);
    const wrap = el('div', 'table-wrap');
    const t = el('table', 'table');
    t.appendChild(el('caption', null, 'Every Claude call in this run, with the checks the harness ran after it'));
    const head = el('thead');
    const hr = el('tr');
    for (const [h, num] of [['#'], ['Stage'], ['Model'], ['Result'], ['Cost', true], ['Seconds', true], ['Checks']]) {
      const th = el('th', num ? 'num' : null, h);
      th.scope = 'col';
      hr.appendChild(th);
    }
    head.appendChild(hr);
    t.appendChild(head);
    const tb = el('tbody');
    (r.rounds || []).forEach((x, i) => {
      const tr = el('tr');
      tr.appendChild(el('td', null, i + 1));
      tr.appendChild(el('td', null, x.stage));
      tr.appendChild(el('td', null, x.model));
      tr.appendChild(el('td', null, x.ok ? 'ok' : x.killed ? 'time cap' : `exit ${x.exitCode}`));
      tr.appendChild(el('td', 'num', `$${Number(x.costUsd || 0).toFixed(2)}`));
      tr.appendChild(el('td', 'num', x.seconds));
      const td = el('td');
      for (const c of x.checks || []) td.appendChild(el('span', `pill ${c.skipped ? 'skip' : c.ok ? 'pass' : 'fail'}`, `${c.skipped ? '–' : c.ok ? '✓' : '✗'} ${c.name} ${c.skipped ? 'skipped' : c.ok ? 'pass' : 'fail'}`));
      tr.appendChild(td);
      tb.appendChild(tr);
    });
    t.appendChild(tb);
    wrap.appendChild(t);
    body.appendChild(wrap);
  }

  // ---- Lessons and activity -----------------------------------------------------------------------
  function renderLessons(list) {
    const ol = clear($('lesson-list'));
    if (!list.length) ol.appendChild(el('li', 'empty', 'No lessons yet. When something breaks and gets fixed, the verified lesson shows up here.'));
    for (const l of list) {
      const li = el('li');
      const head = el('div', 'head');
      head.appendChild(el('span', 'id', l.id));
      head.appendChild(el('span', null, l.date));
      head.appendChild(el('span', 'mono', (l.tags || []).join(', ')));
      if (l.status !== 'verified') head.appendChild(el('span', null, l.status));
      li.appendChild(head);
      li.appendChild(el('p', 'rule', l.rule));
      if (l.broke) li.appendChild(el('p', 'broke', `Broke: ${l.broke}`));
      ol.appendChild(li);
    }
  }
  function renderActivity(a) {
    const ol = clear($('feed'));
    const items = [];
    for (const e of a.events || []) {
      const what = e.kind === 'sync' ? `Graph synced (${e.reason}): ${e.changed || 0} changed, ${e.removed || 0} removed${e.backend === 'neo4j' ? ', in Neo4j' : ''}${e.partial ? ', more to come' : ''}` : e.kind === 'run' ? `Factory ${e.stage || ''}: ${e.text || ''}` : e.text || e.kind;
      items.push({ at: e.at, what });
    }
    for (const c of a.commits || []) items.push({ at: c.date, what: `Commit ${c.short}: ${c.subject} (${c.files} files)` });
    items.sort((x, y) => String(y.at).localeCompare(String(x.at)));
    if (!items.length) ol.appendChild(el('li', 'empty', 'Nothing yet.'));
    for (const it of items.slice(0, 30)) {
      const li = el('li');
      const t = el('time', null, ago(it.at));
      t.dateTime = it.at || '';
      t.title = it.at || '';
      li.appendChild(t);
      li.appendChild(el('span', 'what', it.what));
      ol.appendChild(li);
    }
  }

  // ---- Load and live updates ----------------------------------------------------------------------
  let loading = false;
  let again = false;
  async function refresh() {
    if (loading) {
      again = true;
      return;
    }
    loading = true;
    try {
      const d = await getJson('/api/all');
      renderOverview(d);
      bars('hot-churn', d.hotspots.byChurn, 'churn', false);
      bars('hot-fanin', d.hotspots.byFanIn, 'fanIn', true);
      renderCoverage(d.coverage);
      renderRun(d.run, d.cmd);
      renderLessons(d.lessons || []);
      renderActivity(d.activity || {});
      await loadMap();
    } catch (err) {
      $('live-text').textContent = `Error: ${err.message}`;
    } finally {
      loading = false;
      if (again) {
        again = false;
        refresh();
      }
    }
  }
  const dot = $('live-dot');
  function live(on, text) {
    dot.classList.toggle('on', on);
    $('live-text').textContent = text;
  }
  if ('EventSource' in window) {
    const es = new EventSource('/events');
    es.addEventListener('hello', () => live(true, 'Live'));
    es.addEventListener('update', () => {
      live(true, 'Updated just now');
      dot.classList.remove('pulse');
      void dot.offsetWidth;
      dot.classList.add('pulse');
      refresh();
    });
    es.onerror = () => live(false, 'Reconnecting');
  } else {
    live(false, 'Refreshing every 10 s');
    setInterval(refresh, 10000);
  }
  refresh();
})();
