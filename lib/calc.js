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
    const r = m.get(k) || { key: k, del: 0, per: 0, km: 0, spent: 0, litres: 0 };
    if (e.kind === 'ride') {
      r[e.type === 'delivery' ? 'del' : 'per'] += e.km;
      r.km += e.km;
    } else if (e.kind === 'fuel') {
      r.spent += e.amount;
      r.litres += e.litres;
    }
    m.set(k, r);
  }
  return [...m.values()].sort((a, b) => (a.key < b.key ? 1 : -1));
}

function summ(entries, from, to) {
  const r = { del: 0, per: 0, km: 0, spent: 0, litres: 0, days: new Set(), rides: 0, fills: 0 };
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
    }
  }
  r.mileage = r.litres > 0 && r.km > 0 ? r.km / r.litres : null;
  r.cpk = r.km > 0 && r.spent > 0 ? r.spent / r.km : null;
  return r;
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
      } else {
        rows.push([e.date, 'petrol', '', '', e.amount, e.price, e.litres, e.odo ?? '', e.full ? 'yes' : 'no', e.note]);
      }
    });
  return rows.map(r => r.map(csvCell).join(',')).join('\n');
}

function reportToCsv(entries, from, to, g) {
  const rows = [['period', 'delivery_km', 'personal_km', 'total_km', 'petrol_inr', 'litres', 'inr_per_km', 'km_per_l']];
  const list = grouped(entries, from, to, g);
  list.forEach(r => {
    rows.push([
      labelOf(r.key, g),
      r.del,
      r.per,
      r.km,
      r.spent,
      Math.round(r.litres * 100) / 100,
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
  labelOf,
  entriesToCsv,
  reportToCsv,
};
