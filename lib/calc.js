'use strict';

const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const DAY = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

const pad = n => String(n).padStart(2, '0');
const fmtD = d => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const parseD = s => {
  const [y, m, d] = String(s).split('-').map(Number);
  return new Date(y, m - 1, d);
};
const todayS = () => fmtD(new Date());
const addDays = (s, n) => {
  const d = parseD(s);
  d.setDate(d.getDate() + n);
  return fmtD(d);
};
const longD = s => {
  const d = parseD(s);
  return `${DAY[d.getDay()]}, ${d.getDate()} ${MON[d.getMonth()]} ${d.getFullYear()}`;
};
const shortD = s => {
  const d = parseD(s);
  return `${d.getDate()} ${MON[d.getMonth()]}`;
};

function weekStart(s) {
  const d = parseD(s);
  d.setDate(d.getDate() - ((d.getDay() + 6) % 7));
  return fmtD(d);
}

function keyOf(date, g) {
  if (g === 'day') return date;
  if (g === 'week') return weekStart(date);
  if (g === 'month') return date.slice(0, 7);
  return date.slice(0, 4);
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
    return `${MON[Number(m) - 1]} ${y}`;
  }
  return k;
}

function odos(entries) {
  return entries
    .filter(e => e.kind === 'odo')
    .sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : a.ts - b.ts));
}

function odoInfo(list) {
  const m = {};
  for (let i = 1; i < list.length; i++) {
    const e = list[i];
    const p = list[i - 1];
    m[e.id] = {
      dist: e.reading - p.reading,
      prev: p,
      days: Math.round((parseD(e.date) - parseD(p.date)) / 864e5),
    };
  }
  return m;
}

function rebuildOdo(entries) {
  const baseEntries = entries.filter(e => !(e.kind === 'ride' && e.odoId));
  const list = odos(baseEntries);
  const info = odoInfo(list);
  for (const e of list) {
    const i = info[e.id];
    if (e.baseline || !i || !(i.dist > 0)) continue;
    const per = Math.min(e.personal || 0, i.dist);
    const del = Math.round((i.dist - per) * 100) / 100;
    const base = { ts: e.ts, kind: 'ride', date: e.date, note: 'from odometer', odoId: e.id };
    if (del > 0) baseEntries.push({ ...base, id: `${e.id}-d`, type: 'delivery', km: del });
    if (per > 0) baseEntries.push({ ...base, id: `${e.id}-p`, type: 'personal', km: Math.round(per * 100) / 100 });
  }
  return baseEntries;
}

function grouped(entries, from, to, g) {
  const m = new Map();
  for (const e of entries) {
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

function summ(entries, from, to) {
  const r = {
    del: 0,
    per: 0,
    km: 0,
    spent: 0,
    litres: 0,
    earn: 0,
    days: new Set(),
    earnDays: new Set(),
    rides: 0,
    fills: 0,
    earns: 0,
  };
  for (const e of entries) {
    if (e.date < from || e.date > to) continue;
    if (e.kind === 'ride') {
      r[e.type === 'delivery' ? 'del' : 'per'] += e.km;
      r.km += e.km;
      r.days.add(e.date);
      r.rides++;
    } else if (e.kind === 'fuel') {
      r.spent += e.amount;
      r.litres += e.litres;
      r.fills++;
    } else if (e.kind === 'earning') {
      r.earn += e.amount;
      r.earnDays.add(e.date);
      r.earns++;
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
      // No delivery km in this period: estimate using all-time petrol-to-earning share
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

function csvCell(v) {
  const s = String(v ?? '');
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

function entriesToCsv(entries) {
  const rows = [['date', 'kind', 'type', 'km', 'amount_inr', 'price_per_l', 'litres', 'odometer', 'full_tank', 'note']];
  [...entries]
    .sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : a.ts - b.ts))
    .forEach(e => {
      if (e.kind === 'odo') {
        rows.push([e.date, 'odometer', '', '', '', '', '', e.reading, '', e.baseline ? 'starting point' : e.note]);
      } else if (e.kind === 'ride') {
        rows.push([e.date, 'ride', e.type, e.km, '', '', '', '', '', e.note]);
      } else if (e.kind === 'earning') {
        rows.push([e.date, 'earning', '', '', e.amount, '', '', '', '', e.note]);
      } else {
        rows.push([e.date, 'petrol', '', '', e.amount, e.price, e.litres, e.odo ?? '', e.full ? 'yes' : 'no', e.note]);
      }
    });
  return rows.map(r => r.map(csvCell).join(',')).join('\n');
}

function reportToCsv(entries, from, to, g) {
  const rows = [['period', 'delivery_km', 'personal_km', 'total_km', 'earnings_inr', 'petrol_inr', 'litres', 'est_delivery_petrol_inr', 'est_profit_inr', 'earn_petrol_ratio', 'inr_per_km', 'km_per_l']];
  const list = grouped(entries, from, to, g);
  const all = summ(entries, '0000-01-01', '9999-12-31');
  list.forEach(r => {
    const pm = profitMetrics(r, all);
    rows.push([
      labelOf(r.key, g),
      r.del,
      r.per,
      r.km,
      r.earn,
      r.spent,
      Math.round(r.litres * 100) / 100,
      pm.estPetrol != null ? pm.estPetrol.toFixed(2) : '',
      r.earn > 0 && pm.profit != null ? pm.profit.toFixed(2) : '',
      pm.ratio != null ? pm.ratio.toFixed(2) : '',
      r.km > 0 && r.spent > 0 ? (r.spent / r.km).toFixed(2) : '',
      r.litres > 0 && r.km > 0 ? (r.km / r.litres).toFixed(2) : '',
    ]);
  });
  return rows.map(r => r.map(csvCell).join(',')).join('\n');
}

module.exports = {
  MON,
  DAY,
  todayS,
  shortD,
  longD,
  odos,
  odoInfo,
  rebuildOdo,
  grouped,
  summ,
  profitMetrics,
  labelOf,
  entriesToCsv,
  reportToCsv,
};
