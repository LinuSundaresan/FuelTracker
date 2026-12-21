'use strict';

/* ================= helpers ================= */
const $ = s => document.querySelector(s);
const $$ = s => [...document.querySelectorAll(s)];
const pad = n => String(n).padStart(2, '0');
const fmtD = d => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const parseD = s => {
  const [y, m, d] = s.split('-').map(Number);
  return new Date(y, m - 1, d);
};
const todayS = () => fmtD(new Date());
const addDays = (s, n) => {
  const d = parseD(s);
  d.setDate(d.getDate() + n);
  return fmtD(d);
};
const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const DAY = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const nf = (n, d = 1) => Number(n).toLocaleString('en-IN', { maximumFractionDigits: d, minimumFractionDigits: 0 });
const inr = (n, d = 0) => {
  const v = Number(n);
  const sign = v < 0 ? '-' : '';
  return `${sign}₹${Math.abs(v).toLocaleString('en-IN', { maximumFractionDigits: d, minimumFractionDigits: d })}`;
};
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const shortD = s => {
  const d = parseD(s);
  return `${d.getDate()} ${MON[d.getMonth()]}`;
};
const longD = s => {
  const d = parseD(s);
  return `${DAY[d.getDay()]}, ${d.getDate()} ${MON[d.getMonth()]} ${d.getFullYear()}`;
};

let toastT;
function toast(m) {
  const t = $('#toast');
  t.textContent = m;
  t.classList.add('on');
  clearTimeout(toastT);
  toastT = setTimeout(() => t.classList.remove('on'), 2400);
}

function banner(msg, btn, fn) {
  const b = $('#banner');
  if (!msg) {
    b.classList.remove('on');
    return;
  }
  $('#bannerTxt').innerHTML = msg;
  const x = $('#bannerBtn');
  x.textContent = btn;
  x.onclick = fn;
  b.classList.add('on');
}

/* ================= state & API ================= */
const init = window.__INITIAL_STATE__ || {};
let db = init.db || { version: 1, settings: { city: '', price: null }, meta: { lastBackup: null, lastSaved: null }, entries: [] };
let cityList = Array.isArray(init.cities) ? init.cities : [];
let dataFile = init.dataFile || 'data/ride-log-data.json';
let editingId = null;

async function api(url, opts = {}) {
  const res = await fetch(url, {
    headers: { 'Content-Type': 'application/json', ...(opts.headers || {}) },
    ...opts,
  });
  let json = null;
  try {
    json = await res.json();
  } catch {
    // non-json response
  }
  if (!res.ok) {
    const err = new Error((json && json.error) || `Request failed (${res.status})`);
    err.data = json;
    err.status = res.status;
    throw err;
  }
  if (json && json.db) db = json.db;
  if (json && json.dataFile) dataFile = json.dataFile;
  if (json && Array.isArray(json.cities)) {
    cityList = json.cities;
    fillCityList();
  }
  return json;
}

function renderStore() {
  const s = $('#storeStatus');
  const n = db.entries.length;
  const label = dataFile.startsWith('MongoDB') ? 'Saved to MongoDB' : 'Saved to file';
  s.innerHTML = `<span class="dot"></span><b>${label}</b><br>${esc(dataFile)} · ${n} ${n === 1 ? 'entry' : 'entries'}`;
}

/* ================= fuel price API ================= */
async function fetchPrice(manual, cityOverride) {
  try {
    const body = cityOverride !== undefined ? { city: cityOverride } : {};
    const j = await api('/api/fuel-price/fetch', {
      method: 'POST',
      body: JSON.stringify(body),
    });
    renderPriceInfo();
    renderStore();
    if (manual && j.price) toast(`${j.price.city}: ${inr(j.price.value, 2)}/L`);
    return j.price ? j.price.value : null;
  } catch (err) {
    if (err.data && Array.isArray(err.data.cities)) {
      cityList = err.data.cities;
      fillCityList();
    }
    if (manual) toast(err.message || 'Could not reach price API — enter price manually');
    return null;
  }
}

function fillCityList() {
  $('#cityList').innerHTML = cityList.map(c => `<option value="${esc(c.city)}">`).join('');
}

function savedPumps() {
  const m = new Map();
  const list = fuels().sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : b.ts - a.ts));
  for (const f of list) {
    const name = (f.note || '').trim();
    if (!name) continue;
    const key = name.toLowerCase();
    const cur = m.get(key);
    if (cur) cur.count++;
    else m.set(key, { name, count: 1 });
  }
  return [...m.values()].map(x => x.name);
}

function highlightPumpChip() {
  const val = ($('#fNote').value || '').trim().toLowerCase();
  $$('#pumpChips .chip').forEach(b => b.classList.toggle('on', b.dataset.pump.toLowerCase() === val));
}

function fillPumpList() {
  const pumps = savedPumps();
  $('#pumpList').innerHTML = pumps.map(p => `<option value="${esc(p)}">`).join('');
  const box = $('#pumpChips');
  if (!pumps.length) {
    box.innerHTML = '';
    box.style.display = 'none';
    return;
  }
  box.style.display = '';
  box.innerHTML = pumps
    .slice(0, 12)
    .map(p => `<button type="button" class="chip" data-pump="${esc(p)}">${esc(p)}</button>`)
    .join('');
  highlightPumpChip();
}

function currentPrice() {
  const p = db.settings.price;
  return p && p.value > 0 ? p : null;
}

function renderPriceInfo() {
  const p = currentPrice();
  const t = p
    ? `${esc(p.city)} petrol ${inr(p.value, 2)}/L · fetched ${p.date === todayS() ? 'today' : shortD(p.date)}`
    : 'No price fetched yet — set your city in Settings, or type the price.';
  $('#priceInfo').innerHTML = t;
  $('#sPriceInfo').innerHTML = p ? `Latest: ${t}` : t;
}

/* ================= calculations ================= */
const rides = () => db.entries.filter(e => e.kind === 'ride');
const fuels = () => db.entries.filter(e => e.kind === 'fuel');
const earns = () => db.entries.filter(e => e.kind === 'earning');
const odos = () =>
  db.entries
    .filter(e => e.kind === 'odo')
    .sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : a.ts - b.ts));

function rangeFor(k) {
  const t = todayS();
  const d = parseD(t);
  if (k === 'today') return [t, t];
  if (k === '7d') return [addDays(t, -6), t];
  if (k === 'month') return [fmtD(new Date(d.getFullYear(), d.getMonth(), 1)), t];
  if (k === 'lastmonth') return [fmtD(new Date(d.getFullYear(), d.getMonth() - 1, 1)), fmtD(new Date(d.getFullYear(), d.getMonth(), 0))];
  if (k === 'year') return [`${d.getFullYear()}-01-01`, t];
  return ['0000-01-01', '9999-12-31'];
}

function summ(from, to) {
  const r = { del: 0, per: 0, km: 0, spent: 0, litres: 0, earn: 0, days: new Set(), earnDays: new Set(), rides: 0, fills: 0, earns: 0, dayKm: {}, dayEarn: {} };
  for (const e of db.entries) {
    if (e.date < from || e.date > to) continue;
    if (e.kind === 'ride') {
      r[e.type === 'delivery' ? 'del' : 'per'] += e.km;
      r.km += e.km;
      r.days.add(e.date);
      r.rides++;
      r.dayKm[e.date] = (r.dayKm[e.date] || 0) + e.km;
    } else if (e.kind === 'fuel') {
      r.spent += e.amount;
      r.litres += e.litres;
      r.fills++;
    } else if (e.kind === 'earning') {
      r.earn += e.amount;
      r.earnDays.add(e.date);
      r.earns++;
      r.dayEarn[e.date] = (r.dayEarn[e.date] || 0) + e.amount;
    }
  }
  r.mileage = r.litres > 0 && r.km > 0 ? r.km / r.litres : null;
  r.cpk = r.km > 0 && r.spent > 0 ? r.spent / r.km : null;
  r.earnPerKm = r.del > 0 && r.earn > 0 ? r.earn / r.del : null;
  return r;
}

function profitMetrics(s, all) {
  const avgCpk = all.cpk;
  let estPetrol = null;
  let basis = null;

  if (s.earn > 0 || s.del > 0) {
    if (avgCpk != null && s.del > 0) {
      estPetrol = s.del * avgCpk;
      basis = 'avg_cpk';
    } else if (s.spent > 0 && s.km === 0) {
      estPetrol = s.spent;
      basis = 'actual';
    } else if (s.earn > 0 && all.spent > 0 && all.earn > 0) {
      estPetrol = s.earn * (all.spent / all.earn);
      basis = 'all_ratio';
    } else if (s.spent > 0) {
      estPetrol = s.spent;
      basis = 'actual';
    }
  }

  const profit = estPetrol != null ? s.earn - estPetrol : null;
  const ratio = estPetrol != null && estPetrol > 0 && s.earn > 0 ? s.earn / estPetrol : null;
  const margin = estPetrol != null && s.earn > 0 ? (profit / s.earn) * 100 : null;
  const petrolPct = estPetrol != null && s.earn > 0 ? (estPetrol / s.earn) * 100 : null;
  const profitPerKm = s.del > 0 && profit != null ? profit / s.del : null;
  const earlyData = all.fills <= 1 || (all.days.size < 3 && all.earnDays.size < 3);

  let verdict = null;
  if (ratio != null && s.earn > 0) {
    if (ratio < 1) verdict = { key: 'loss', label: 'Loss', tone: 'bad', summary: 'Earnings are below your estimated petrol cost.' };
    else if (ratio < 2) verdict = { key: 'tight', label: 'Tight', tone: 'bad', summary: 'Petrol takes more than half your earnings — delivery margin looks weak.' };
    else if (ratio < 3) verdict = { key: 'okay', label: 'Okay', tone: 'mid', summary: 'Covers petrol reasonably, though higher earnings or fewer km would help.' };
    else if (ratio < 4.5) verdict = { key: 'good', label: 'Good', tone: 'good', summary: 'Healthy profit margin over petrol cost — delivery looks good.' };
    else verdict = { key: 'great', label: 'Great', tone: 'good', summary: 'Strong profit relative to petrol spend — very efficient delivery.' };
  }

  return { avgCpk, estPetrol, basis, profit, ratio, margin, petrolPct, profitPerKm, earlyData, verdict };
}

function basisLabel(basis, avgCpk) {
  if (basis === 'avg_cpk') return `avg ${inr(avgCpk, 2)}/km`;
  if (basis === 'all_ratio') return 'all-time earn:petrol ratio';
  if (basis === 'actual') return 'actual petrol spent';
  return '';
}

function weekStart(s) {
  const d = parseD(s);
  d.setDate(d.getDate() - ((d.getDay() + 6) % 7));
  return fmtD(d);
}

function keyOf(date, g) {
  return g === 'day' ? date : g === 'week' ? weekStart(date) : g === 'month' ? date.slice(0, 7) : date.slice(0, 4);
}

function labelOf(k, g) {
  if (g === 'day') return longD(k);
  if (g === 'week') {
    const a = parseD(k);
    const b = parseD(addDays(k, 6));
    return `${a.getDate()} ${MON[a.getMonth()]} – ${b.getDate()} ${MON[b.getMonth()]} ${b.getFullYear()}`;
  }
  if (g === 'month') {
    const [y, m] = k.split('-');
    return `${MON[m - 1]} ${y}`;
  }
  return k;
}

function grouped(from, to, g) {
  const m = new Map();
  for (const e of db.entries) {
    if (e.date < from || e.date > to) continue;
    const k = keyOf(e.date, g);
    const r = m.get(k) || { key: k, del: 0, per: 0, km: 0, spent: 0, litres: 0, earn: 0 };
    if (e.kind === 'ride') {
      r[e.type === 'delivery' ? 'del' : 'per'] += e.km;
      r.km += e.km;
    } else if (e.kind === 'fuel') {
      r.spent += e.amount;
      r.litres += e.litres;
    } else if (e.kind === 'earning') {
      r.earn += e.amount;
    }
    m.set(k, r);
  }
  return [...m.values()].sort((a, b) => (a.key < b.key ? 1 : -1));
}

function odoInfo(list) {
  const m = {};
  for (let i = 1; i < list.length; i++) {
    const e = list[i];
    const p = list[i - 1];
    m[e.id] = { dist: e.reading - p.reading, prev: p, days: Math.round((parseD(e.date) - parseD(p.date)) / 864e5) };
  }
  return m;
}

const manualRides = date => db.entries.filter(x => x.kind === 'ride' && !x.odoId && x.date === date);
function odoPrev(date) {
  return odos().filter(x => x.id !== editingId && x.date <= date).pop() || null;
}
function odoAutoBase() {
  const d = $('#oDate').value;
  $('#oBase').checked = !odoPrev(d) || manualRides(d).length > 0;
}
function odoLive() {
  const reading = parseFloat($('#oRead').value);
  const date = $('#oDate').value;
  const prev = odoPrev(date);
  const per = parseFloat($('#oPers').value) || 0;
  let t;
  if (!prev) t = 'No earlier reading — this will be saved as the starting point.';
  else if (!(reading >= 0)) t = `Previous reading: <b>${nf(prev.reading, 0)} km</b> on ${shortD(prev.date)}`;
  else if (reading < prev.reading) t = `⚠ Lower than the previous reading (${nf(prev.reading, 0)} km on ${shortD(prev.date)}).`;
  else {
    const dist = reading - prev.reading;
    const days = Math.round((parseD(date) - parseD(prev.date)) / 864e5);
    if ($('#oBase').checked) t = `Starting point only — no ride added. (${nf(dist)} km since ${shortD(prev.date)} is ignored.)`;
    else if (per > dist) t = `⚠ Personal km is more than the total (${nf(dist)} km).`;
    else t = `Distance since ${shortD(prev.date)}: <b>${nf(dist)} km</b> → delivery ${nf(dist - per)} · personal ${nf(per)}` + (days > 1 ? `<br>⚠ covers ${days} days — all counted on ${shortD(date)}` : '');
  }
  $('#oPreview').innerHTML = t;
}

function fillMileage() {
  const list = fuels().sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : (a.odo || 0) - (b.odo || 0) || a.ts - b.ts));
  const out = [];
  let lastOdo = null;
  let acc = 0;
  for (const f of list) {
    acc += f.litres;
    if (f.full) {
      if (f.odo != null) {
        if (lastOdo != null && f.odo > lastOdo && acc > 0) out.push({ date: f.date, dist: f.odo - lastOdo, litres: acc, mileage: (f.odo - lastOdo) / acc });
        lastOdo = f.odo;
      } else {
        lastOdo = null;
      }
      acc = 0;
    }
  }
  return out;
}

/* ================= charts (inline SVG, no libraries) ================= */
function niceMax(m) {
  if (m <= 0) return 1;
  const p = Math.pow(10, Math.floor(Math.log10(m)));
  const f = m / p;
  return (f <= 1 ? 1 : f <= 2 ? 2 : f <= 5 ? 5 : 10) * p;
}

function stacked(items, keys, colors) {
  const W = 360, H = 170, pl = 36, pb = 22, pt = 8, pr = 6;
  const max = niceMax(Math.max(0, ...items.map(i => keys.reduce((s, k) => s + (i.v[k] || 0), 0))));
  const bw = (W - pl - pr) / items.length;
  const ph = H - pt - pb;
  let s = `<svg class="chart" viewBox="0 0 ${W} ${H}" role="img">`;
  for (let t = 0; t <= 4; t++) {
    const y = pt + ph * (1 - t / 4);
    s += `<line class="g" x1="${pl}" x2="${W - pr}" y1="${y}" y2="${y}"/><text x="${pl - 4}" y="${y + 3}" text-anchor="end">${nf((max * t) / 4, 0)}</text>`;
  }
  const every = Math.ceil(items.length / 7);
  items.forEach((it, i) => {
    let y = H - pb;
    const x = pl + i * bw;
    keys.forEach(k => {
      const v = it.v[k] || 0;
      if (v > 0) {
        const h = (ph * v) / max;
        y -= h;
        s += `<rect x="${x + bw * 0.14}" y="${y}" width="${bw * 0.72}" height="${h}" rx="1.5" fill="${colors[k]}"/>`;
      }
    });
    if (i % every === 0 || i === items.length - 1) s += `<text x="${x + bw / 2}" y="${H - 7}" text-anchor="middle">${esc(it.l)}</text>`;
    s += `<rect data-tip="${esc(it.tip)}" x="${x}" y="${pt}" width="${bw}" height="${ph}" fill="transparent"><title>${esc(it.tip)}</title></rect>`;
  });
  return s + `</svg><div class="tip">Tap a bar for details</div>`;
}

function groupedBar(items, keys, colors) {
  const W = 360, H = 170, pl = 40, pb = 22, pt = 8, pr = 6;
  const max = niceMax(Math.max(0, ...items.map(i => Math.max(...keys.map(k => i.v[k] || 0)))));
  const gw = (W - pl - pr) / items.length;
  const bw = (gw * 0.78) / keys.length;
  const ph = H - pt - pb;
  let s = `<svg class="chart" viewBox="0 0 ${W} ${H}" role="img">`;
  for (let t = 0; t <= 4; t++) {
    const y = pt + ph * (1 - t / 4);
    s += `<line class="g" x1="${pl}" x2="${W - pr}" y1="${y}" y2="${y}"/><text x="${pl - 4}" y="${y + 3}" text-anchor="end">${nf((max * t) / 4, 0)}</text>`;
  }
  const every = Math.ceil(items.length / 7);
  items.forEach((it, i) => {
    const gx = pl + i * gw;
    keys.forEach((k, ki) => {
      const v = it.v[k] || 0;
      if (v > 0) {
        const h = (ph * v) / max;
        const x = gx + gw * 0.11 + ki * bw;
        s += `<rect x="${x}" y="${H - pb - h}" width="${bw}" height="${h}" rx="1" fill="${colors[k]}"/>`;
      }
    });
    if (i % every === 0 || i === items.length - 1) s += `<text x="${gx + gw / 2}" y="${H - 7}" text-anchor="middle">${esc(it.l)}</text>`;
    s += `<rect data-tip="${esc(it.tip)}" x="${gx}" y="${pt}" width="${gw}" height="${ph}" fill="transparent"><title>${esc(it.tip)}</title></rect>`;
  });
  return s + `</svg><div class="tip">Tap a bar for details</div>`;
}

function line(points, color) {
  const W = 360, H = 170, pl = 36, pb = 22, pt = 10, pr = 10, ph = H - pt - pb;
  const vals = points.map(p => p.y);
  const lo = Math.floor(Math.min(...vals) * 0.9);
  const hi = Math.ceil(Math.max(...vals) * 1.05) || 1;
  const sx = i => (points.length === 1 ? pl + (W - pl - pr) / 2 : pl + (i * (W - pl - pr)) / (points.length - 1));
  const sy = v => pt + ph * (1 - (v - lo) / (hi - lo || 1));
  let s = `<svg class="chart" viewBox="0 0 ${W} ${H}" role="img">`;
  for (let t = 0; t <= 4; t++) {
    const v = lo + ((hi - lo) * t) / 4;
    const y = sy(v);
    s += `<line class="g" x1="${pl}" x2="${W - pr}" y1="${y}" y2="${y}"/><text x="${pl - 4}" y="${y + 3}" text-anchor="end">${nf(v, 0)}</text>`;
  }
  s += `<polyline fill="none" stroke="${color}" stroke-width="2" points="${points.map((p, i) => sx(i) + ',' + sy(p.y)).join(' ')}"/>`;
  const every = Math.ceil(points.length / 6);
  points.forEach((p, i) => {
    s += `<circle cx="${sx(i)}" cy="${sy(p.y)}" r="3.5" fill="${color}"/><circle data-tip="${esc(p.tip)}" cx="${sx(i)}" cy="${sy(p.y)}" r="12" fill="transparent"><title>${esc(p.tip)}</title></circle>`;
    if (i % every === 0 || i === points.length - 1) s += `<text x="${sx(i)}" y="${H - 7}" text-anchor="middle">${esc(p.l)}</text>`;
  });
  return s + `</svg><div class="tip">Tap a point for details</div>`;
}

document.addEventListener('click', e => {
  const t = e.target.closest('[data-tip]');
  if (t) {
    const b = t.closest('.chartbox');
    if (b) b.querySelector('.tip').textContent = t.dataset.tip;
  }
});

/* ================= renderers ================= */
let homeRange = 'month';
let histKind = 'all';
let repG = 'day';
const CHIPS = [
  ['today', 'Today'],
  ['7d', '7 days'],
  ['month', 'This month'],
  ['lastmonth', 'Last month'],
  ['year', 'This year'],
  ['all', 'All time'],
];

function stat(l, v, sub) {
  return `<div class="stat"><small>${l}</small><strong>${v}</strong>${sub ? `<em>${sub}</em>` : ''}</div>`;
}

function renderHome() {
  $('#homeChips').innerHTML = CHIPS.map(([k, l]) => `<button class="chip ${k === homeRange ? 'on' : ''}" data-r="${k}">${l}</button>`).join('');
  const [f, t] = rangeFor(homeRange);
  const s = summ(f, t);
  const all = summ('0000-01-01', '9999-12-31');
  const pm = profitMetrics(s, all);
  const allPm = profitMetrics(all, all);

  $('#homeStats').innerHTML =
    stat('Total distance', `${nf(s.km)} km`, `${nf(s.del)} delivery · ${nf(s.per)} personal`) +
    stat('Petrol spent', inr(s.spent), `${nf(s.litres, 2)} L · ${s.fills} fill${s.fills === 1 ? '' : 's'}`) +
    stat('Mileage', s.mileage ? `${nf(s.mileage)} km/L` : '—', s.mileage ? 'km ÷ litres in range' : 'need rides + petrol') +
    stat('Cost per km', s.cpk ? inr(s.cpk, 2) : '—', `${s.days.size} riding day${s.days.size === 1 ? '' : 's'}`) +
    stat('Earnings', s.earn > 0 ? inr(s.earn) : '—', s.earnDays.size ? `${inr(s.earn / s.earnDays.size)} / day · ${s.earnDays.size} day${s.earnDays.size === 1 ? '' : 's'}` : 'no earnings yet') +
    stat(
      'Est. profit',
      s.earn > 0 && pm.profit != null ? `<span class="${pm.profit >= 0 ? 'pos' : 'neg'}">${inr(pm.profit)}</span>` : '—',
      s.earn > 0 && pm.estPetrol != null ? `${nf(pm.margin, 0)}% margin · est. petrol ${inr(pm.estPetrol)}` : 'need earning + petrol'
    ) +
    stat(
      'Earn : Petrol',
      pm.ratio != null ? `${nf(pm.ratio, 2)}×` : '—',
      pm.petrolPct != null ? `petrol is ${nf(pm.petrolPct, 0)}% (${basisLabel(pm.basis, pm.avgCpk)})` : 'avg ratio needs data'
    ) +
    stat(
      'Earn / del km',
      s.earnPerKm != null ? inr(s.earnPerKm, 2) : '—',
      pm.profitPerKm != null && s.earn > 0 ? `profit ${inr(pm.profitPerKm, 2)}/km` : 'need delivery km'
    );

  // Delivery verdict card
  const vc = $('#verdictCard');
  if (s.earn > 0 && pm.verdict) {
    vc.className = `card verdict ${pm.verdict.tone}`;
    const bTxt = basisLabel(pm.basis, pm.avgCpk);
    const notes = [];
    notes.push(`Est. delivery petrol: <b>${inr(pm.estPetrol)}</b> (${bTxt}${s.spent > 0 && pm.basis === 'avg_cpk' ? `, actual filled in range: ${inr(s.spent)}` : ''})`);
    if (s.earn > 0 && allPm.ratio != null && homeRange !== 'all' && all.earnDays.size >= 3) {
      const diff = pm.ratio - allPm.ratio;
      if (Math.abs(diff) >= 0.15) {
        notes.push(`${diff > 0 ? 'Better' : 'Lower'} than your all-time avg (${nf(allPm.ratio, 2)}×)`);
      }
    }
    if (pm.earlyData) {
      notes.push(`Early estimate — with ${all.fills} petrol fill${all.fills === 1 ? '' : 's'} logged, avg ₹/km will settle as you ride more days.`);
    }
    vc.innerHTML =
      `<div class="vhead"><div><h2 style="margin:0">Delivery profitability</h2></div><span class="vbadge ${pm.verdict.tone}">${pm.verdict.label}</span></div>` +
      `<p class="vsub"><b>${inr(pm.profit)} net profit</b> (${nf(pm.margin, 0)}% margin) · Earning <b>${inr(pm.ratio, 2)}</b> for every ₹1 of petrol.</p>` +
      `<p class="vmeta">${pm.verdict.summary}</p>` +
      `<p class="vmeta">${notes.join(' · ')}</p>`;
  } else if (s.earn > 0) {
    vc.className = 'card verdict';
    vc.innerHTML = `<div class="row" style="align-items:center"><div><b>${inr(s.earn)} earned</b> in this range. Add a petrol fill to calculate your ratio, profit, and delivery verdict.</div><div style="flex:0 0 auto"><button class="btn" id="earnGo">+ Earning</button></div></div>`;
  } else {
    vc.className = 'card verdict';
    vc.innerHTML = `<div class="row" style="align-items:center"><div>Log your daily earnings to track profit, your earning-to-petrol ratio (smoothed for days you don't fill petrol), and whether delivery looks good.</div><div style="flex:0 0 auto"><button class="btn" id="earnGo">+ Earning</button></div></div>`;
  }

  const ol = odos();
  const last = ol[ol.length - 1];
  $('#odoCard').innerHTML = last
    ? `<div class="row" style="align-items:center"><div>Last odometer reading<br><span class="big">${nf(last.reading, 0)} km</span> <span class="note">on ${longD(last.date)}</span>${last.date < todayS() ? `<br><span class="note" style="color:var(--del)">Today's reading not added yet</span>` : ''}</div><div style="flex:0 0 auto"><button class="btn" id="odoGo">+ Reading</button></div></div>`
    : `<div class="row" style="align-items:center"><div>Add an odometer reading at the end of each day and the daily distance is calculated for you.</div><div style="flex:0 0 auto"><button class="btn" id="odoGo">+ Reading</button></div></div>`;

  // daily 30d
  const today = todayS();
  const days = [];
  for (let i = 29; i >= 0; i--) days.push(addDays(today, -i));
  const dm = {};
  for (const e of rides()) {
    const o = dm[e.date] || (dm[e.date] = { delivery: 0, personal: 0 });
    o[e.type] += e.km;
  }
  const C = { delivery: 'var(--del)', personal: 'var(--per)' };
  $('#chDaily').innerHTML = stacked(
    days.map(d => {
      const o = dm[d] || { delivery: 0, personal: 0 };
      return {
        l: String(parseD(d).getDate()),
        v: o,
        tip: `${longD(d)}: ${nf(o.delivery + o.personal)} km (delivery ${nf(o.delivery)}, personal ${nf(o.personal)})`,
      };
    }),
    ['delivery', 'personal'],
    C
  );

  // daily earnings vs est petrol (30d)
  const de = {};
  for (const e of earns()) {
    de[e.date] = (de[e.date] || 0) + e.amount;
  }
  const avgCpk = all.cpk;
  const hasAnyEarn = earns().length > 0;
  $('#chDailyEarn').innerHTML = hasAnyEarn
    ? groupedBar(
        days.map(d => {
          const earn = de[d] || 0;
          const delKm = (dm[d] && dm[d].delivery) || 0;
          const est = avgCpk != null && delKm > 0 ? Math.round(delKm * avgCpk) : 0;
          const tip =
            `${longD(d)}: Earned ${inr(earn)}` +
            (est > 0 ? `, est. petrol ${inr(est)} (${nf(delKm)} km × ${inr(avgCpk, 2)}/km), profit ${inr(earn - est)}` : '');
          return { l: String(parseD(d).getDate()), v: { earn, est }, tip };
        }),
        ['earn', 'est'],
        { earn: 'var(--earn)', est: 'var(--bad)' }
      )
    : `<div class="empty">Add your daily <b>earnings</b> to compare them against average petrol cost per day.</div>`;

  // monthly 12
  const ms = [];
  const d0 = parseD(today);
  for (let i = 11; i >= 0; i--) {
    const d = new Date(d0.getFullYear(), d0.getMonth() - i, 1);
    ms.push(`${d.getFullYear()}-${pad(d.getMonth() + 1)}`);
  }
  const mm = {};
  for (const e of db.entries) {
    const k = e.date.slice(0, 7);
    const o = mm[k] || (mm[k] = { delivery: 0, personal: 0, spent: 0, litres: 0, earn: 0 });
    if (e.kind === 'ride') o[e.type] += e.km;
    else if (e.kind === 'fuel') {
      o.spent += e.amount;
      o.litres += e.litres;
    } else if (e.kind === 'earning') {
      o.earn += e.amount;
    }
  }
  const z = { delivery: 0, personal: 0, spent: 0, litres: 0, earn: 0 };
  $('#chMonthKm').innerHTML = stacked(
    ms.map(k => {
      const o = mm[k] || z;
      return {
        l: MON[+k.slice(5) - 1],
        v: o,
        tip: `${labelOf(k, 'month')}: ${nf(o.delivery + o.personal)} km (delivery ${nf(o.delivery)}, personal ${nf(o.personal)})`,
      };
    }),
    ['delivery', 'personal'],
    C
  );
  $('#chMonthSpend').innerHTML = groupedBar(
    ms.map(k => {
      const o = mm[k] || z;
      const ratioTxt = o.earn > 0 && o.spent > 0 ? ` · ${nf(o.earn / o.spent, 2)}×` : '';
      return {
        l: MON[+k.slice(5) - 1],
        v: { earn: o.earn, spent: o.spent },
        tip: `${labelOf(k, 'month')}: Earned ${inr(o.earn)} · Petrol ${inr(o.spent)} (${nf(o.litres, 2)} L)${ratioTxt}`,
      };
    }),
    ['earn', 'spent'],
    { earn: 'var(--earn)', spent: 'var(--fuel)' }
  );

  // mileage
  const fm = fillMileage();
  $('#chMileage').innerHTML = fm.length
    ? line(
        fm.map(x => ({
          y: x.mileage,
          l: shortD(x.date),
          tip: `${longD(x.date)}: ${nf(x.mileage)} km/L (${nf(x.dist)} km on ${nf(x.litres, 2)} L)`,
        })),
        'var(--fuel)'
      )
    : `<div class="empty">Add the <b>odometer reading</b> when you add petrol (full tank, at least twice) to see exact tank-to-tank mileage.</div>`;

  // insights
  const L = [];
  $('#insRange').textContent = '· ' + CHIPS.find(c => c[0] === homeRange)[1].toLowerCase();
  if (s.earn > 0 && pm.verdict) {
    L.push(`Delivery verdict: <b>${pm.verdict.label}</b> — est. profit <b>${inr(pm.profit)}</b> (${nf(pm.margin, 0)}% margin, <b>${nf(pm.ratio, 2)}×</b> earning-to-petrol ratio)`);
  }
  if (s.earnDays.size) {
    L.push(`Average earning: <b>${inr(s.earn / s.earnDays.size)}</b> per earning day` + (pm.profit != null ? ` (avg profit <b>${inr(pm.profit / s.earnDays.size)}/day</b>)` : ''));
    const bestE = Object.entries(s.dayEarn).sort((a, b) => b[1] - a[1])[0];
    L.push(`Best earning day: <b>${inr(bestE[1])}</b> on ${longD(bestE[0])}`);
  }
  if (s.earnPerKm != null && pm.avgCpk != null) {
    L.push(`Per delivery km: earn <b>${inr(s.earnPerKm, 2)}</b> − avg petrol <b>${inr(pm.avgCpk, 2)}</b> = <b>${inr(s.earnPerKm - pm.avgCpk, 2)}/km</b> profit`);
  }
  if (all.earn > 0 && all.spent > 0) {
    L.push(`All-time actual ratio: earned <b>${inr(all.earn)}</b> vs petrol <b>${inr(all.spent)}</b> → <b>${nf(all.earn / all.spent, 2)}×</b> (petrol is <b>${nf((all.spent / all.earn) * 100, 0)}%</b> of earnings)`);
  }
  if (s.days.size) {
    L.push(`Average <b>${nf(s.km / s.days.size)} km</b> per riding day`);
    const best = Object.entries(s.dayKm).sort((a, b) => b[1] - a[1])[0];
    L.push(`Longest day: <b>${nf(best[1])} km</b> on ${longD(best[0])}`);
  }
  if (s.km > 0) {
    const dp = Math.round((s.del / s.km) * 100);
    L.push(`Delivery is <b>${dp}%</b> of your distance, personal <b>${100 - dp}%</b>`);
  }
  if (s.km > 0 && s.spent > 0) {
    L.push(`Estimated petrol cost: delivery <b>${inr((s.spent * s.del) / s.km)}</b> · personal <b>${inr((s.spent * s.per) / s.km)}</b> (split by km)`);
  }
  if (s.litres > 0) L.push(`Average price paid: <b>${inr(s.spent / s.litres, 2)}/L</b>`);
  if (s.litres > 0 && s.km > 0) L.push(`Petrol used per 100 km: <b>${nf((100 * s.litres) / s.km, 2)} L</b>`);
  if (all.mileage) L.push(`All-time mileage: <b>${nf(all.mileage)} km/L</b> (${nf(all.km)} km on ${nf(all.litres, 2)} L)`);
  if (fm.length) {
    const mv = fm.map(x => x.mileage);
    L.push(`Tank-to-tank: avg <b>${nf(mv.reduce((a, b) => a + b, 0) / mv.length)}</b>, best <b>${nf(Math.max(...mv))}</b>, worst <b>${nf(Math.min(...mv))}</b> km/L`);
  }
  const p = currentPrice();
  if (p) L.push(`Today's petrol (${esc(p.city)}): <b>${inr(p.value, 2)}/L</b>`);
  $('#insights').innerHTML = L.length ? L.map(x => `<li>${x}</li>`).join('') : '<li class="empty">Add some rides, petrol, and earnings to see insights.</li>';
}

function entryRow(e, info) {
  const bar = e.kind === 'fuel' ? 'var(--fuel)' : e.kind === 'earning' ? 'var(--earn)' : e.kind === 'odo' ? 'var(--mute)' : e.type === 'delivery' ? 'var(--del)' : 'var(--per)';
  const title =
    e.kind === 'fuel'
      ? `⛽ ${inr(e.amount)} · ${nf(e.litres, 2)} L @ ${inr(e.price, 2)}`
      : e.kind === 'earning'
      ? `₹ Earning · ${inr(e.amount)}`
      : e.kind === 'odo'
      ? `🔢 Odometer ${nf(e.reading, 0)} km`
      : `${e.type === 'delivery' ? '📦 Delivery' : '🙂 Personal'} · ${nf(e.km)} km`;
  const sub = [longD(e.date)];
  if (e.kind === 'fuel' && e.odo != null) sub.push(`odo ${nf(e.odo, 0)}`);
  if (e.kind === 'fuel' && !e.full) sub.push('partial fill');
  if (e.kind === 'odo') {
    const i = info[e.id];
    sub.push(e.baseline ? 'starting point' : i && i.dist > 0 ? `+${nf(i.dist)} km` : 'no distance');
    if (e.personal > 0) sub.push(`personal ${nf(e.personal)} km`);
  }
  if (e.odoId) sub.push('from odometer');
  if (e.note && e.note !== 'from odometer') sub.push(esc(e.note));
  const btns = e.odoId
    ? `<button class="btn ghost sm" data-edit="${e.odoId}">Odometer ›</button>`
    : `<button class="btn ghost sm" data-edit="${e.id}">Edit</button><button class="btn danger sm" data-del="${e.id}">✕</button>`;
  return `<div class="it"><div class="bar" style="background:${bar}"></div><div class="t"><b>${title}</b><span>${sub.join(' · ')}</span></div>${btns}</div>`;
}

function renderHistory() {
  const K = [
    ['all', 'All'],
    ['delivery', 'Delivery'],
    ['personal', 'Personal'],
    ['fuel', 'Petrol'],
    ['earning', 'Earning'],
    ['odo', 'Odometer'],
  ];
  $('#histChips').innerHTML = K.map(([k, l]) => `<button class="chip ${k === histKind ? 'on' : ''}" data-h="${k}">${l}</button>`).join('');
  const f = $('#hFrom').value || '0000-01-01';
  const t = $('#hTo').value || '9999-12-31';
  const list = db.entries
    .filter(
      e =>
        e.date >= f &&
        e.date <= t &&
        (histKind === 'all' ||
          (histKind === 'fuel'
            ? e.kind === 'fuel'
            : histKind === 'earning'
            ? e.kind === 'earning'
            : histKind === 'odo'
            ? e.kind === 'odo'
            : e.kind === 'ride' && e.type === histKind))
    )
    .sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : b.ts - a.ts));
  const info = odoInfo(odos());
  $('#histList').innerHTML = list.length
    ? list.slice(0, 300).map(e => entryRow(e, info)).join('') +
      (list.length > 300 ? `<p class="note">Showing latest 300 of ${list.length}. Narrow the dates to see older ones.</p>` : '')
    : '<div class="empty">Nothing here yet.</div>';
}

function setDefaultRange() {
  const t = todayS();
  const d = parseD(t);
  let f;
  if (repG === 'day') f = fmtD(new Date(d.getFullYear(), d.getMonth(), 1));
  else if (repG === 'week') f = weekStart(addDays(t, -77));
  else if (repG === 'month') f = fmtD(new Date(d.getFullYear(), d.getMonth() - 11, 1));
  else {
    const ds = db.entries.map(e => e.date).sort();
    f = ds[0] || `${d.getFullYear()}-01-01`;
  }
  $('#pFrom').value = f;
  $('#pTo').value = t;
}

function renderReports() {
  const f = $('#pFrom').value || '0000-01-01';
  const t = $('#pTo').value || '9999-12-31';
  const rows = grouped(f, t, repG);
  if (!rows.length) {
    $('#repTbl').innerHTML = '<div class="empty">No entries in this range.</div>';
    return;
  }
  const tot = summ(f, t);
  const all = summ('0000-01-01', '9999-12-31');
  const tr = r => {
    const mil = r.litres > 0 && r.km > 0 ? nf(r.km / r.litres) : '—';
    const cpk = r.km > 0 && r.spent > 0 ? inr(r.spent / r.km, 2) : '—';
    const pm = profitMetrics(r, all);
    const profCell =
      r.earn > 0 && pm.profit != null ? `<span class="${pm.profit >= 0 ? 'pos' : 'neg'}">${inr(pm.profit)}</span>` : '—';
    const ratioCell = pm.ratio != null ? `${nf(pm.ratio, 2)}×` : '—';
    return `<td>${nf(r.del)}</td><td>${nf(r.per)}</td><td><b>${nf(r.km)}</b></td><td>${r.earn ? inr(r.earn) : '—'}</td><td>${r.spent ? inr(r.spent) : '—'}</td><td>${profCell}</td><td>${ratioCell}</td><td>${r.litres ? nf(r.litres, 2) : '—'}</td><td>${cpk}</td><td>${mil}</td>`;
  };
  $('#repTbl').innerHTML =
    `<table><thead><tr><th>${{ day: 'Day', week: 'Week', month: 'Month', year: 'Year' }[repG]}</th><th>Delivery km</th><th>Personal km</th><th>Total km</th><th>Earnings ₹</th><th>Petrol ₹</th><th>Est. Profit ₹</th><th>Ratio</th><th>Litres</th><th>₹/km</th><th>km/L</th></tr></thead><tbody>` +
    rows.map(r => `<tr><td>${esc(labelOf(r.key, repG))}</td>${tr(r)}</tr>`).join('') +
    `</tbody><tfoot><tr><td>Total</td>${tr({ del: tot.del, per: tot.per, km: tot.km, earn: tot.earn, spent: tot.spent, litres: tot.litres })}</tr></tfoot></table>`;
}

function renderSettings() {
  $('#sCity').value = db.settings.city || '';
  $('#fileInfo').innerHTML = `All changes are saved automatically to <b>${esc(dataFile)}</b>.`;
  const ls = db.meta && db.meta.lastSaved;
  $('#lastSavedInfo').textContent = ls ? `Last saved: ${new Date(ls).toLocaleString('en-IN')}` : '';
  const lb = db.meta && db.meta.lastBackup;
  $('#backupInfo').textContent = lb ? `Last backup: ${new Date(lb).toLocaleString('en-IN')}` : 'No backup downloaded yet.';
  renderPriceInfo();
}

function renderAll() {
  renderStore();
  renderHome();
  renderHistory();
  if (!$('#pFrom').value) setDefaultRange();
  renderReports();
  renderSettings();
  fillPumpList();
  fuelLive();
  earnLive();
}

/* ================= add / edit ================= */
let kind = 'ride';
let rtype = 'delivery';

function showKind(k) {
  kind = k;
  $$('#kindSeg button').forEach(b => b.classList.toggle('on', b.dataset.k === k));
  $('#rideForm').style.display = k === 'ride' ? '' : 'none';
  $('#fuelForm').style.display = k === 'fuel' ? '' : 'none';
  $('#earnForm').style.display = k === 'earning' ? '' : 'none';
  $('#odoForm').style.display = k === 'odo' ? '' : 'none';
  if (k === 'odo') odoLive();
  if (k === 'fuel') fillPumpList();
  if (k === 'earning') earnLive();
}

function setType(t) {
  rtype = t;
  $$('#typeSeg button').forEach(b => b.classList.toggle('on', b.dataset.v === t));
  $('#rHint').textContent = t === 'delivery' ? 'Delivery: add your day’s total (or per shift).' : 'Personal: add only when you know the distance.';
}

function resetForms() {
  editingId = null;
  $('#rideForm').reset();
  $('#fuelForm').reset();
  $('#earnForm').reset();
  $('#odoForm').reset();
  $('#rDate').value = $('#fDate').value = $('#eDate').value = $('#oDate').value = todayS();
  setType('delivery');
  $('#odoTitle').textContent = 'Odometer reading';
  $('#oSave').textContent = 'Save reading';
  $('#oCancel').style.display = 'none';
  odoAutoBase();
  odoLive();
  const p = currentPrice();
  $('#fPrice').value = p ? p.value : '';
  $('#rideTitle').textContent = 'Add ride';
  $('#fuelTitle').textContent = 'Add petrol';
  $('#earnTitle').textContent = 'Add earning';
  $('#rSave').textContent = 'Save ride';
  $('#fSave').textContent = 'Save petrol';
  $('#eSave').textContent = 'Save earning';
  $('#rCancel').style.display = $('#fCancel').style.display = $('#eCancel').style.display = 'none';
  $('#kindSeg').style.pointerEvents = '';
  highlightPumpChip();
  fuelLive();
  earnLive();
}

function fuelLive() {
  const a = parseFloat($('#fAmt').value);
  const p = parseFloat($('#fPrice').value);
  $('#fLit').textContent = a > 0 && p > 0 ? `${nf(a / p, 2)} L` : '—';
}

function earnLive() {
  const date = $('#eDate').value || todayS();
  const amt = parseFloat($('#eAmt').value) || 0;
  const day = summ(date, date);
  const all = summ('0000-01-01', '9999-12-31');
  const existingEdit = editingId ? db.entries.find(x => x.id === editingId && x.kind === 'earning') : null;
  const baseEarn = day.earn - (existingEdit && existingEdit.date === date ? existingEdit.amount : 0);
  const totalEarn = baseEarn + amt;
  const simDay = { ...day, earn: totalEarn };
  const pm = profitMetrics(simDay, all);
  if (!(amt > 0)) {
    $('#ePreview').innerHTML =
      baseEarn > 0
        ? `Already logged on ${shortD(date)}: <b>${inr(baseEarn)}</b>` + (day.del > 0 ? ` · ${nf(day.del)} delivery km` : '')
        : `Enter today's earnings to preview estimated profit` + (day.del > 0 ? ` (${nf(day.del)} delivery km logged)` : '.');
    return;
  }
  if (pm.estPetrol != null && pm.verdict) {
    $('#ePreview').innerHTML =
      `Day total: <b>${inr(totalEarn)}</b> · Est. petrol: <b>${inr(pm.estPetrol)}</b> (${basisLabel(pm.basis, pm.avgCpk)})` +
      `<br>Est. profit: <b class="${pm.profit >= 0 ? 'pos' : 'neg'}">${inr(pm.profit)}</b> · Ratio: <b>${nf(pm.ratio, 2)}×</b> · <b>${pm.verdict.label}</b>`;
  } else {
    $('#ePreview').innerHTML = `Day total: <b>${inr(totalEarn)}</b> · Add petrol entries to calculate profit & ratio.`;
  }
}

function startEdit(id) {
  const e = db.entries.find(x => x.id === id);
  if (!e) return;
  resetForms();
  editingId = id;
  showKind(e.kind);
  go('add');
  $('#kindSeg').style.pointerEvents = 'none';
  if (e.kind === 'odo') {
    $('#oDate').value = e.date;
    $('#oRead').value = e.reading;
    $('#oPers').value = e.personal || '';
    $('#oBase').checked = e.baseline;
    $('#oNote').value = e.note || '';
    $('#odoTitle').textContent = 'Edit odometer reading';
    $('#oSave').textContent = 'Update reading';
    $('#oCancel').style.display = 'block';
    odoLive();
  } else if (e.kind === 'ride') {
    $('#rDate').value = e.date;
    setType(e.type);
    $('#rKm').value = e.km;
    $('#rNote').value = e.note || '';
    $('#rideTitle').textContent = 'Edit ride';
    $('#rSave').textContent = 'Update ride';
    $('#rCancel').style.display = 'block';
  } else if (e.kind === 'earning') {
    $('#eDate').value = e.date;
    $('#eAmt').value = e.amount;
    $('#eNote').value = e.note || '';
    $('#earnTitle').textContent = 'Edit earning';
    $('#eSave').textContent = 'Update earning';
    $('#eCancel').style.display = 'block';
    earnLive();
  } else {
    $('#fDate').value = e.date;
    $('#fAmt').value = e.amount;
    $('#fPrice').value = e.price;
    $('#fOdo').value = e.odo ?? '';
    $('#fFull').checked = e.full;
    $('#fNote').value = e.note || '';
    $('#fuelTitle').textContent = 'Edit petrol';
    $('#fSave').textContent = 'Update petrol';
    $('#fCancel').style.display = 'block';
    highlightPumpChip();
    fuelLive();
  }
}

async function saveEntry(payload, msg) {
  const wasEdit = !!editingId;
  const k = kind;
  const dEl = k === 'ride' ? $('#rDate') : k === 'fuel' ? $('#fDate') : k === 'earning' ? $('#eDate') : $('#oDate');
  const d = dEl.value;
  try {
    if (wasEdit) {
      await api(`/api/entries/${encodeURIComponent(editingId)}`, {
        method: 'PUT',
        body: JSON.stringify(payload),
      });
    } else {
      await api('/api/entries', {
        method: 'POST',
        body: JSON.stringify(payload),
      });
    }
    resetForms();
    showKind(k);
    if (k !== 'odo') dEl.value = d;
    renderAll();
    toast(msg);
    if (wasEdit) go('history');
  } catch (err) {
    toast(err.message || 'Could not save entry');
  }
}

/* ================= navigation & events ================= */
function go(t) {
  $$('main section').forEach(s => s.classList.toggle('on', s.id === t));
  $$('#nav button').forEach(b => b.classList.toggle('on', b.dataset.t === t));
  window.scrollTo(0, 0);
  if (t === 'reports') renderReports();
  if (t === 'settings') renderSettings();
}

$('#nav').onclick = e => {
  const b = e.target.closest('button');
  if (b) go(b.dataset.t);
};
$('#kindSeg').onclick = e => {
  const b = e.target.closest('button');
  if (b) showKind(b.dataset.k);
};
$('#typeSeg').onclick = e => {
  const b = e.target.closest('button');
  if (b) setType(b.dataset.v);
};
$('#homeChips').onclick = e => {
  const b = e.target.closest('[data-r]');
  if (b) {
    homeRange = b.dataset.r;
    renderHome();
  }
};
$('#histChips').onclick = e => {
  const b = e.target.closest('[data-h]');
  if (b) {
    histKind = b.dataset.h;
    renderHistory();
  }
};
$('#hFrom').onchange = $('#hTo').onchange = renderHistory;
$('#grpSeg').onclick = e => {
  const b = e.target.closest('button');
  if (!b) return;
  repG = b.dataset.g;
  $$('#grpSeg button').forEach(x => x.classList.toggle('on', x === b));
  setDefaultRange();
  renderReports();
};
$('#pFrom').onchange = $('#pTo').onchange = renderReports;

$('#histList').onclick = async e => {
  const ed = e.target.closest('[data-edit]');
  const dl = e.target.closest('[data-del]');
  if (ed) startEdit(ed.dataset.edit);
  if (dl && confirm('Delete this entry?')) {
    try {
      await api(`/api/entries/${encodeURIComponent(dl.dataset.del)}`, { method: 'DELETE' });
      renderAll();
      toast('Deleted');
    } catch (err) {
      toast(err.message || 'Could not delete entry');
    }
  }
};

$('#rideForm').onsubmit = async e => {
  e.preventDefault();
  const km = parseFloat($('#rKm').value);
  if (!(km > 0)) return toast('Enter a distance');
  if (km > 1000 && !confirm(`${km} km looks very large. Save anyway?`)) return;
  await saveEntry(
    {
      kind: 'ride',
      date: $('#rDate').value,
      type: rtype,
      km: Math.round(km * 100) / 100,
      note: $('#rNote').value.trim(),
    },
    editingId ? 'Ride updated' : 'Ride saved'
  );
};

$('#fuelForm').onsubmit = async e => {
  e.preventDefault();
  const amount = parseFloat($('#fAmt').value);
  const price = parseFloat($('#fPrice').value);
  if (!(amount > 0)) return toast('Enter the amount spent');
  if (!(price > 0)) return toast('Enter the petrol price per litre');
  const o = $('#fOdo').value;
  await saveEntry(
    {
      kind: 'fuel',
      date: $('#fDate').value,
      amount,
      price,
      litres: Math.round((amount / price) * 1000) / 1000,
      odo: o === '' ? null : parseFloat(o),
      full: $('#fFull').checked,
      note: $('#fNote').value.trim(),
    },
    editingId ? 'Petrol updated' : 'Petrol saved'
  );
};

$('#earnForm').onsubmit = async e => {
  e.preventDefault();
  const amount = Math.round(parseFloat($('#eAmt').value) * 100) / 100;
  if (!(amount > 0)) return toast('Enter the amount earned');
  await saveEntry(
    {
      kind: 'earning',
      date: $('#eDate').value,
      amount,
      note: $('#eNote').value.trim(),
    },
    editingId ? 'Earning updated' : 'Earning saved'
  );
};

$('#odoForm').onsubmit = async e => {
  e.preventDefault();
  const reading = parseFloat($('#oRead').value);
  const date = $('#oDate').value;
  const per = parseFloat($('#oPers').value) || 0;
  if (!(reading >= 0)) return toast('Enter the odometer reading');
  const prev = odoPrev(date);
  const next = odos().find(x => x.id !== editingId && x.date > date);
  const baseline = $('#oBase').checked || !prev;
  if (prev && reading < prev.reading) return toast(`Lower than previous reading (${nf(prev.reading, 0)} km)`);
  if (next && reading > next.reading) return toast(`Higher than the later reading on ${shortD(next.date)} (${nf(next.reading, 0)} km)`);
  let replaceManual = false;
  if (!baseline) {
    if (per > reading - prev.reading) return toast('Personal km is more than the total distance');
    const man = manualRides(date);
    if (man.length) {
      if (
        !confirm(
          `You already logged ${nf(man.reduce((s, r) => s + r.km, 0))} km by hand on this date. Replace it with the odometer-based entries?\n\n(Tip: cancel, then tick “Starting point only” to keep your manual entries.)`
        )
      ) {
        return;
      }
      replaceManual = true;
    }
  }
  await saveEntry(
    {
      kind: 'odo',
      date,
      reading,
      personal: per,
      baseline,
      note: $('#oNote').value.trim(),
      replaceManual,
    },
    baseline ? 'Reading saved (starting point)' : 'Reading saved — distance added'
  );
};

$('#oDate').onchange = () => {
  if (!editingId) odoAutoBase();
  odoLive();
};
$('#oRead').oninput = $('#oPers').oninput = $('#oBase').onchange = odoLive;
$('#oCancel').onclick = () => {
  resetForms();
  go('history');
};
$('#home').addEventListener('click', e => {
  if (e.target.closest('#odoGo')) {
    showKind('odo');
    go('add');
  } else if (e.target.closest('#earnGo')) {
    showKind('earning');
    go('add');
  }
});
$('#rCancel').onclick = $('#fCancel').onclick = $('#eCancel').onclick = () => {
  resetForms();
  go('history');
};
$('#fAmt').oninput = $('#fPrice').oninput = fuelLive;
$('#fNote').oninput = highlightPumpChip;
$('#pumpChips').onclick = e => {
  const b = e.target.closest('[data-pump]');
  if (!b) return;
  $('#fNote').value = b.dataset.pump;
  highlightPumpChip();
};
$('#eDate').onchange = $('#eAmt').oninput = earnLive;

$('#fGet').onclick = async () => {
  const v = await fetchPrice(true);
  if (v) $('#fPrice').value = v;
  else if (currentPrice()) $('#fPrice').value = currentPrice().value;
  fuelLive();
};

$('#sCity').onchange = async () => {
  const city = $('#sCity').value.trim();
  try {
    await api('/api/settings', { method: 'POST', body: JSON.stringify({ city }) });
    await fetchPrice(true, city);
  } catch (err) {
    toast(err.message || 'Could not save city');
  }
};

$('#sFetch').onclick = async () => {
  const city = $('#sCity').value.trim();
  try {
    await api('/api/settings', { method: 'POST', body: JSON.stringify({ city }) });
    const v = await fetchPrice(true, city);
    if (v && !editingId && !$('#fPrice').value) $('#fPrice').value = v;
    fuelLive();
  } catch (err) {
    toast(err.message || 'Could not fetch price');
  }
};

$('#bBackup').onclick = async () => {
  const a = document.createElement('a');
  a.href = '/api/backup';
  a.download = `ride-log-backup-${todayS()}.json`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  // Refresh metadata (lastBackup) shortly after triggering download
  setTimeout(async () => {
    try {
      await api('/api/data');
      renderSettings();
    } catch {
      // ignore
    }
  }, 600);
};

$('#bRestore').onclick = () => $('#restoreFile').click();
$('#restoreFile').onchange = async e => {
  const f = e.target.files[0];
  if (!f) return;
  try {
    const parsed = JSON.parse(await f.text());
    const j = await api('/api/restore', {
      method: 'POST',
      body: JSON.stringify(parsed),
    });
    renderAll();
    const n = j.added || 0;
    toast(`Restored — ${n} new entr${n === 1 ? 'y' : 'ies'} added`);
  } catch (err) {
    toast(err.message || 'That file could not be read');
  }
  e.target.value = '';
};

$('#bCsv').onclick = () => {
  window.location.href = '/api/export/entries.csv';
};

$('#repCsv').onclick = () => {
  const f = encodeURIComponent($('#pFrom').value || '0000-01-01');
  const t = encodeURIComponent($('#pTo').value || '9999-12-31');
  window.location.href = `/api/export/report.csv?group=${encodeURIComponent(repG)}&from=${f}&to=${t}`;
};

$('#bWipe').onclick = async () => {
  if (!confirm('Delete ALL rides, petrol, odometer, and earning entries? This cannot be undone.')) return;
  if (!confirm('Really delete everything?')) return;
  try {
    await api('/api/data', { method: 'DELETE' });
    renderAll();
    toast('All data deleted');
  } catch (err) {
    toast(err.message || 'Could not delete data');
  }
};

/* ================= start ================= */
(async function start() {
  if ('serviceWorker' in navigator && /^https?:$/.test(location.protocol)) {
    navigator.serviceWorker.register('/sw.js').catch(() => {});
  }
  fillCityList();
  resetForms();
  renderAll();

  const p = currentPrice();
  if (db.settings.city && (!p || p.date !== todayS()) && navigator.onLine !== false) {
    await fetchPrice(false);
    if (!editingId && !$('#fPrice').value && currentPrice()) $('#fPrice').value = currentPrice().value;
    fuelLive();
  }
  if (db.entries.length > 5) {
    const lb = db.meta && db.meta.lastBackup;
    const old = !lb || Date.now() - new Date(lb) > 7 * 864e5;
    if (old) {
      banner('No recent backup of your ride data.', 'Backup now', () => {
        go('settings');
        banner();
      });
    }
  }
})();
