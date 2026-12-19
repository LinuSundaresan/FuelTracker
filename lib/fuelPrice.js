'use strict';

const { readCities, saveCities } = require('./store');
const { todayS } = require('./calc');

const PRICE_URL = 'https://raw.githubusercontent.com/SHN2004/OpenFuel/main/prices.json';

function findCity(list, name) {
  const n = (name || '').trim().toLowerCase();
  if (!n) return null;
  return (
    list.find(c => c.city.toLowerCase() === n) ||
    list.find(c => c.city.toLowerCase().includes(n) || n.includes(c.city.toLowerCase())) ||
    null
  );
}

async function fetchFuelPrice(cityName) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 10000);
  let list = await readCities();
  let asOf = null;

  try {
    const res = await fetch(PRICE_URL, {
      cache: 'no-store',
      signal: controller.signal,
    });
    if (!res.ok) throw new Error(`Upstream status ${res.status}`);
    const json = await res.json();
    const fetched = (json.petrol || []).filter(c => c && c.city && Number(c.price) > 0);
    if (fetched.length) {
      list = fetched.map(c => ({ city: String(c.city), price: Number(c.price) }));
      await saveCities(list);
    }
    asOf = json.last_updated_ist || null;
  } finally {
    clearTimeout(timer);
  }

  const trimmed = String(cityName || '').trim();
  if (!trimmed) {
    return { ok: false, error: 'Enter your city first', cities: list };
  }
  const match = findCity(list, trimmed);
  if (!match) {
    return { ok: false, error: 'City not found — pick from the suggestions', cities: list };
  }

  return {
    ok: true,
    price: {
      value: match.price,
      date: todayS(),
      city: match.city,
      asOf,
    },
    cities: list,
  };
}

module.exports = { fetchFuelPrice };
